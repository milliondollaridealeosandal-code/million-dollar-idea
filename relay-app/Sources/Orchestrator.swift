import Foundation

/// Plans a run, hands each step to a local agent, streams progress to the UI and saves the thread.
/// Everything here runs on the main thread; agent work happens in child processes or async tasks.
final class Orchestrator {
    private let store: Store
    private let registry: AgentRegistry
    private let emit: ([String: Any]) -> Void

    private var threads: [String: RelayThread] = [:]          // threads with live runs
    private var runThread: [String: String] = [:]             // runId → threadId
    private var runTasks: [String: Task<Void, Never>] = [:]   // runId → executing task
    private var adapters: [String: AgentAdapter] = [:]        // runId → adapter of the running step
    private var approvals: [String: CheckedContinuation<[PlanStep]?, Never>] = [:]
    private var stopping: Set<String> = []
    private var skipping: [String: Int] = [:]

    init(store: Store, registry: AgentRegistry, emit: @escaping ([String: Any]) -> Void) {
        self.store = store
        self.registry = registry
        self.emit = emit
    }

    static let liveStatuses: Set<String> = ["planning", "awaiting_approval", "running"]

    // MARK: Public API

    func start(_ p: StartRunParams) throws -> [String: Any] {
        let brief = p.brief.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !brief.isEmpty else { throw BridgeError("Describe the outcome first.") }
        guard !p.readyAgents.isEmpty else { throw BridgeError("No agents are ready. Open Connections to set one up.") }

        var thread: RelayThread
        if let id = p.threadId, let existing = threads[id] ?? store.loadThread(id) {
            thread = existing
            if let last = thread.runs.last, Orchestrator.liveStatuses.contains(last.status), runTasks[last.id] != nil {
                throw BridgeError("This thread is still running. Stop it or wait for it to finish.")
            }
        } else {
            let title = String(brief.split(separator: "\n").first?.prefix(70) ?? "New task")
            thread = RelayThread(id: newId("thr"), title: title, mode: p.mode, projectPath: p.projectPath, createdAt: now(), updatedAt: now(), runs: [])
        }
        if let path = p.projectPath { thread.projectPath = path }

        let folder = try workingFolder(for: thread, project: p.projectPath)
        let run = Run(id: newId("run"), brief: brief, mode: p.mode, status: "planning", permission: p.permission,
                      projectPath: p.projectPath, planSource: p.workflow == nil ? "planner" : "workflow", planNote: nil,
                      workflowTitle: p.workflow?.title, steps: [], startedAt: now(), finishedAt: nil, error: nil,
                      workingFolder: folder.path, config: p)
        thread.runs.append(run)
        thread.updatedAt = now()
        threads[thread.id] = thread
        runThread[run.id] = thread.id
        save(thread.id)

        let threadId = thread.id, runId = run.id
        runTasks[runId] = Task { @MainActor [weak self] in
            await self?.execute(threadId: threadId, runId: runId)
        }
        return ["threadId": threadId, "runId": runId]
    }

    func approvePlan(runId: String, steps: [PlanStep]) throws {
        guard let continuation = approvals.removeValue(forKey: runId) else { throw BridgeError("This plan is no longer waiting for approval.") }
        continuation.resume(returning: steps)
    }

    func stop(runId: String) {
        stopping.insert(runId)
        adapters[runId]?.cancel()
        if let continuation = approvals.removeValue(forKey: runId) { continuation.resume(returning: nil) }
        // A run left over from a previous launch has no task; just mark it stopped.
        if runTasks[runId] == nil, let threadId = runThread[runId] ?? findThread(forRun: runId) {
            mutate(threadId, runId) { run in
                if Orchestrator.liveStatuses.contains(run.status) { run.status = "cancelled"; run.finishedAt = now() }
            }
            stopping.remove(runId)
        }
    }

    func stopThread(_ threadId: String) {
        for (runId, tid) in runThread where tid == threadId { stop(runId: runId) }
        threads.removeValue(forKey: threadId)
    }

    func stopAll() { for runId in Array(runTasks.keys) { stop(runId: runId) } }

    func retry(threadId: String, runId: String, from index: Int) throws {
        guard runTasks[runId] == nil else { throw BridgeError("This run is still going.") }
        guard var thread = threads[threadId] ?? store.loadThread(threadId),
              let runIndex = thread.runs.firstIndex(where: { $0.id == runId }) else { throw BridgeError("That run no longer exists.") }
        guard index >= 0, index < thread.runs[runIndex].steps.count else { throw BridgeError("That step no longer exists.") }
        guard thread.runs[runIndex].config != nil else { throw BridgeError("This run was made by an older Relay and can't be retried. Start a new task instead.") }
        for i in index..<thread.runs[runIndex].steps.count {
            var step = Step(agent: thread.runs[runIndex].steps[i].agent, role: thread.runs[runIndex].steps[i].role, instruction: thread.runs[runIndex].steps[i].instruction)
            step.id = thread.runs[runIndex].steps[i].id
            thread.runs[runIndex].steps[i] = step
        }
        thread.runs[runIndex].status = "running"
        thread.runs[runIndex].error = nil
        thread.runs[runIndex].finishedAt = nil
        threads[threadId] = thread
        runThread[runId] = threadId
        save(threadId)
        runTasks[runId] = Task { @MainActor [weak self] in
            guard let self = self else { return }
            await self.runSteps(threadId: threadId, runId: runId, from: index)
            self.finish(threadId: threadId, runId: runId)
        }
    }

    func skip(runId: String, index: Int) throws {
        guard let threadId = runThread[runId] ?? findThread(forRun: runId), let run = currentRun(threadId, runId),
              index < run.steps.count else { throw BridgeError("That step no longer exists.") }
        let status = run.steps[index].status
        if status == "running" || status == "waiting" {
            skipping[runId] = index
            adapters[runId]?.cancel()
        } else if status == "pending" {
            mutate(threadId, runId) { $0.steps[index].status = "skipped" }
        } else {
            throw BridgeError("Only a step that hasn't finished can be skipped.")
        }
    }

    func completeHandoff(runId: String, index: Int, text: String) throws {
        guard let handoff = adapters[runId] as? HandoffAdapter else { throw BridgeError("That step isn't waiting for a handoff.") }
        let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
        handoff.complete(answer.isEmpty ? "(Completed in \(AgentRegistry.displayName(handoff.appId)) with no notes.)" : answer)
    }

    func renameThread(_ id: String, title: String) {
        let clean = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !clean.isEmpty, var thread = threads[id] ?? store.loadThread(id) else { return }
        thread.title = clean
        if threads[id] != nil { threads[id] = thread }
        store.saveThread(thread)
        emitThread(thread)
    }

    /// The freshest copy of a thread. Runs that were live when Relay quit are marked as interrupted.
    func liveThread(_ stored: RelayThread) -> RelayThread {
        if let live = threads[stored.id] { return live }
        var thread = stored
        var changed = false
        for i in thread.runs.indices where Orchestrator.liveStatuses.contains(thread.runs[i].status) && runTasks[thread.runs[i].id] == nil {
            thread.runs[i].status = "failed"
            thread.runs[i].error = "Relay was closed while this was running. Retry a step to continue."
            for j in thread.runs[i].steps.indices where ["running", "waiting"].contains(thread.runs[i].steps[j].status) {
                thread.runs[i].steps[j].status = "failed"
                thread.runs[i].steps[j].error = "Interrupted."
            }
            changed = true
        }
        if changed { store.saveThread(thread) }
        return thread
    }

    // MARK: Execution

    private func execute(threadId: String, runId: String) async {
        guard let run = currentRun(threadId, runId), let p = run.config else { return }

        var plan: [PlanStep]
        var note: String?
        var source = run.planSource
        if let workflow = p.workflow, !workflow.steps.isEmpty {
            plan = workflow.steps
        } else {
            (plan, note, source) = await makePlan(p, threadId: threadId, runId: runId)
        }
        if stopping.contains(runId) { return finish(threadId: threadId, runId: runId) }

        // Make sure every step uses an agent that's ready on this Mac.
        let runnable = p.readyAgents.filter { !$0.hasPrefix("handoff:") }
        var swapped: [String] = []
        plan = plan.map { step in
            if p.readyAgents.contains(step.agent) { return step }
            guard let substitute = runnable.first ?? p.readyAgents.first else { return step }
            swapped.append("\(AgentRegistry.displayName(step.agent)) → \(AgentRegistry.displayName(substitute))")
            return PlanStep(agent: substitute, role: step.role, instruction: step.instruction)
        }
        if !swapped.isEmpty {
            note = [note, "Swapped agents that aren't ready: \(swapped.joined(separator: ", "))."].compactMap { $0 }.joined(separator: " ")
        }
        guard !plan.isEmpty else {
            mutate(threadId, runId) { $0.status = "failed"; $0.error = "Relay couldn't make a plan."; $0.finishedAt = now() }
            return finish(threadId: threadId, runId: runId)
        }

        mutate(threadId, runId) { run in
            run.steps = plan.map { Step(agent: $0.agent, role: $0.role, instruction: $0.instruction) }
            run.planNote = note
            run.planSource = source
            run.status = p.reviewPlan ? "awaiting_approval" : "running"
        }

        if p.reviewPlan {
            let approved = await withCheckedContinuation { (c: CheckedContinuation<[PlanStep]?, Never>) in approvals[runId] = c }
            guard let steps = approved, !steps.isEmpty, !stopping.contains(runId) else {
                return finish(threadId: threadId, runId: runId)
            }
            mutate(threadId, runId) { run in
                run.steps = steps.map { Step(agent: $0.agent, role: $0.role, instruction: $0.instruction) }
                run.status = "running"
            }
        }

        await runSteps(threadId: threadId, runId: runId, from: 0)
        finish(threadId: threadId, runId: runId)
    }

    private func runSteps(threadId: String, runId: String, from start: Int) async {
        var index = start
        while let run = currentRun(threadId, runId), index < run.steps.count {
            if stopping.contains(runId) { return }
            if run.steps[index].status == "skipped" || run.steps[index].status == "done" { index += 1; continue }
            let ok = await runStep(threadId: threadId, runId: runId, index: index)
            if !ok { return }
            index += 1
        }
    }

    /// Returns false when the run should stop here.
    private func runStep(threadId: String, runId: String, index: Int) async -> Bool {
        guard let run = currentRun(threadId, runId), let p = run.config else { return false }
        let step = run.steps[index]
        let isHandoff = step.agent.hasPrefix("handoff:")
        mutate(threadId, runId) { run in
            run.steps[index].status = isHandoff ? "waiting" : "running"
            run.steps[index].startedAt = now()
            run.steps[index].output = ""
            run.steps[index].error = nil
            run.steps[index].tools = []
        }

        let adapter: AgentAdapter
        do { adapter = try registry.makeAdapter(step.agent) }
        catch {
            failStep(threadId, runId, index, error.localizedDescription)
            return false
        }
        adapters[runId] = adapter

        let profile = p.profiles.first { $0.id == step.agent }
        let folder = URL(fileURLWithPath: run.workingFolder ?? NSTemporaryDirectory())
        let request = AgentRequest(
            systemPrompt: systemPrompt(p, step: step, profile: profile),
            prompt: handoffPrompt(threadId: threadId, run: run, index: index),
            cwd: folder,
            permission: p.permission,
            model: profile?.model,
            timeoutSeconds: p.stepTimeoutSeconds ?? 1800)

        var live = ""
        do {
            let result = try await adapter.run(request) { [weak self] event in
                guard let self = self else { return }
                switch event {
                case .text(let delta):
                    live += delta
                    self.emit(["type": "delta", "threadId": threadId, "runId": runId, "index": index, "text": delta])
                case .replaceText(let text):
                    live = text
                    self.emit(["type": "replace", "threadId": threadId, "runId": runId, "index": index, "text": text])
                case .tool(let label):
                    self.mutate(threadId, runId, save: false) { $0.steps[index].tools.append(ToolEvent(kind: "tool", label: label, at: now())) }
                case .note(let label):
                    self.mutate(threadId, runId, save: false) { $0.steps[index].tools.append(ToolEvent(kind: "note", label: label, at: now())) }
                case .session(let id):
                    self.mutate(threadId, runId, save: false, notify: false) { $0.steps[index].sessionId = id }
                case .model(let name):
                    self.mutate(threadId, runId, save: false) { $0.steps[index].model = name }
                }
            }
            adapters.removeValue(forKey: runId)
            mutate(threadId, runId) { run in
                run.steps[index].output = result.text.isEmpty ? live.trimmingCharacters(in: .whitespacesAndNewlines) : result.text
                run.steps[index].status = "done"
                run.steps[index].finishedAt = now()
                run.steps[index].costUsd = result.costUsd
                if let model = result.model { run.steps[index].model = model }
                if let session = result.sessionId { run.steps[index].sessionId = session }
            }
            return true
        } catch {
            adapters.removeValue(forKey: runId)
            if skipping[runId] == index {
                skipping.removeValue(forKey: runId)
                mutate(threadId, runId) { run in
                    run.steps[index].status = "skipped"
                    run.steps[index].output = live
                    run.steps[index].finishedAt = now()
                }
                return true
            }
            if error is CancelledByUser || stopping.contains(runId) {
                mutate(threadId, runId) { run in
                    run.steps[index].status = "cancelled"
                    run.steps[index].output = live
                    run.steps[index].finishedAt = now()
                }
                return false
            }
            failStep(threadId, runId, index, error.localizedDescription, partial: live)
            return false
        }
    }

    private func failStep(_ threadId: String, _ runId: String, _ index: Int, _ message: String, partial: String = "") {
        mutate(threadId, runId) { run in
            run.steps[index].status = "failed"
            run.steps[index].error = message
            run.steps[index].output = partial
            run.steps[index].finishedAt = now()
            run.error = "Step \(index + 1) failed: \(message)"
        }
    }

    private func finish(threadId: String, runId: String) {
        mutate(threadId, runId) { run in
            if self.stopping.contains(runId) {
                run.status = "cancelled"
                for i in run.steps.indices where run.steps[i].status == "pending" { run.steps[i].status = "cancelled" }
            } else if run.steps.contains(where: { $0.status == "failed" }) || run.status == "failed" {
                run.status = "failed"
            } else if run.status == "running" {
                run.status = "done"
            } else if Orchestrator.liveStatuses.contains(run.status) {
                run.status = "cancelled"
            }
            run.finishedAt = now()
        }
        stopping.remove(runId)
        skipping.removeValue(forKey: runId)
        runTasks.removeValue(forKey: runId)
        adapters.removeValue(forKey: runId)
        if !runTasks.keys.contains(where: { runThread[$0] == threadId }) { threads.removeValue(forKey: threadId) }
    }

    // MARK: Planning

    static let strengths: [String: String] = [
        "claude": "strong at coding, reading and editing project files, web research and careful reasoning",
        "codex": "strong at coding and editing files in the project",
        "gemini": "good at research with Google Search and reading long documents",
        "apple": "Apple's small on-device model: fast, private, good for short summaries, rewriting and outlines; weak at long or complex work",
        "ollama": "a local open model: private, fine for drafting and summaries",
    ]

    private func makePlan(_ p: StartRunParams, threadId: String, runId: String) async -> ([PlanStep], String?, String) {
        let runnable = p.readyAgents.filter { !$0.hasPrefix("handoff:") }
        let plannerId: String? = {
            if let chosen = p.planner, chosen != "auto", chosen != "none", runnable.contains(chosen) { return chosen }
            if p.planner == "none" { return nil }
            return runnable.contains("claude") ? "claude" : runnable.first
        }()
        guard let planner = plannerId, let adapter = try? registry.makeAdapter(planner) else {
            return (p.fallbackPlan, "Used the default route for this mode.", "default")
        }
        mutate(threadId, runId) { $0.planNote = "Planning with \(AgentRegistry.displayName(planner))…" }
        adapters[runId] = adapter

        let agents = p.readyAgents.map { id -> String in
            let strength = Orchestrator.strengths[id] ?? "a desktop app; the user does this step by hand there"
            return "- \(id): \(AgentRegistry.displayName(id)), \(strength)"
        }.joined(separator: "\n")
        let system = "You are the planner inside Relay, an app that splits a task across AI agents. You only plan; you never do the task. Reply with JSON only."
        let prompt = """
        Plan this \(p.mode) task as 1 to 4 steps. Each step is done by one agent, in order, and each agent sees the earlier steps' results.
        Use as few steps as the task needs. Prefer agents that run directly over desktop-app handoffs. Put a reviewer step last only when the task is substantial.

        Agents available (use these exact ids):
        \(agents)

        Task:
        \(p.brief)

        Reply with only this JSON, no other text:
        {"steps":[{"agent":"<id>","role":"<short role, e.g. Researcher>","instruction":"<what this agent must do and hand back, 1-3 sentences>"}]}
        """
        let request = AgentRequest(systemPrompt: system, prompt: prompt, cwd: FileManager.default.temporaryDirectory, permission: "read", model: p.profiles.first { $0.id == planner }?.model, timeoutSeconds: 240)
        do {
            let result = try await adapter.run(request) { _ in }
            adapters.removeValue(forKey: runId)
            if let steps = Orchestrator.parsePlan(result.text, allowed: Set(p.readyAgents)), !steps.isEmpty {
                return (steps, "Planned by \(AgentRegistry.displayName(planner)).", "planner")
            }
            return (p.fallbackPlan, "The planner's answer couldn't be read, so Relay used the default route.", "default")
        } catch {
            adapters.removeValue(forKey: runId)
            if stopping.contains(runId) { return ([], nil, "default") }
            return (p.fallbackPlan, "Planning didn't work (\(error.localizedDescription)) so Relay used the default route.", "default")
        }
    }

    static func parsePlan(_ text: String, allowed: Set<String>) -> [PlanStep]? {
        guard let start = text.firstIndex(of: "{"), let end = text.lastIndex(of: "}"), start < end,
              let data = String(text[start...end]).data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let raw = obj["steps"] as? [[String: Any]] else { return nil }
        let steps = raw.prefix(6).compactMap { item -> PlanStep? in
            guard let agent = item["agent"] as? String, allowed.contains(agent),
                  let instruction = item["instruction"] as? String, !instruction.isEmpty else { return nil }
            let role = (item["role"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Agent"
            return PlanStep(agent: agent, role: String(role.prefix(40)), instruction: String(instruction.prefix(600)))
        }
        return steps.isEmpty ? nil : Array(steps)
    }

    // MARK: Prompts

    private func systemPrompt(_ p: StartRunParams, step: Step, profile: AgentProfile?) -> String {
        var parts = ["You are working inside Relay, a desktop app that coordinates several AI agents on one task. Your role in this run: \(step.role)."]
        if let custom = profile?.instructions?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty { parts.append(custom) }
        parts.append("Do only your step. The handoff below has the brief, the plan and the results of earlier steps. Finish with a clear, self-contained result in Markdown that the next agent or the user can use directly. If you create or change files, list them at the end.")
        switch p.permission {
        case "full": parts.append("You may read, create and edit files and run commands in the working folder. Don't touch anything outside it.")
        case "edit": parts.append("You may read, create and edit files in the working folder, but don't run shell commands.")
        default: parts.append("You may read files but must not create, change or delete any. Put your results in your reply.")
        }
        let skills = p.skillsPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !skills.isEmpty { parts.append("Follow these skills whenever they apply to your step:\n\(skills)") }
        return parts.joined(separator: "\n\n")
    }

    private func handoffPrompt(threadId: String, run: Run, index: Int) -> String {
        func trim(_ text: String, _ limit: Int) -> String {
            text.count <= limit ? text : String(text.prefix(limit / 2)) + "\n\n[…shortened by Relay…]\n\n" + String(text.suffix(limit / 2))
        }
        var out = "# Brief\n\(run.brief)\n"
        if let thread = threads[threadId], thread.runs.count > 1,
           let previous = thread.runs.dropLast().last(where: { $0.status == "done" }),
           let last = previous.steps.last(where: { $0.status == "done" }) {
            out += "\n# Earlier in this thread\nThe user previously asked: \(trim(previous.brief, 1500))\nThe final result was:\n\(trim(last.output, 6000))\n"
        }
        out += "\n# Plan\n"
        for (i, s) in run.steps.enumerated() {
            out += "\(i + 1). \(s.role) (\(AgentRegistry.displayName(s.agent))): \(s.instruction)\(i == index ? "  ← this is you" : "")\n"
        }
        let earlier = run.steps.prefix(index).enumerated().filter { $0.element.status == "done" && !$0.element.output.isEmpty }
        if !earlier.isEmpty {
            out += "\n# Results from earlier steps\n"
            let budget = max(4000, 24000 / earlier.count)
            for (i, s) in earlier {
                out += "\n## Step \(i + 1) · \(s.role) (\(AgentRegistry.displayName(s.agent)))\n\(trim(s.output, budget))\n"
            }
        }
        out += "\n# Your step\n\(run.steps[index].instruction)\n"
        if let project = run.projectPath { out += "\nThe user's project folder is the current working directory: \(project)\n" }
        return out
    }

    // MARK: State helpers

    private func workingFolder(for thread: RelayThread, project: String?) throws -> URL {
        if let project = project {
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: project, isDirectory: &isDir), isDir.boolValue else {
                throw BridgeError("The project folder can't be found. Choose it again.")
            }
            return URL(fileURLWithPath: project, isDirectory: true)
        }
        let folder = store.root.appendingPathComponent("workspace/\(thread.id)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    private func findThread(forRun runId: String) -> String? {
        store.listThreadSummaries().first { store.loadThread($0.id)?.runs.contains { $0.id == runId } == true }?.id
    }

    private func currentRun(_ threadId: String, _ runId: String) -> Run? {
        (threads[threadId] ?? store.loadThread(threadId))?.runs.first { $0.id == runId }
    }

    private func mutate(_ threadId: String, _ runId: String, save shouldSave: Bool = true, notify: Bool = true, _ change: (inout Run) -> Void) {
        guard var thread = threads[threadId] ?? store.loadThread(threadId),
              let i = thread.runs.firstIndex(where: { $0.id == runId }) else { return }
        change(&thread.runs[i])
        thread.updatedAt = now()
        if threads[threadId] != nil || runTasks[runId] != nil { threads[threadId] = thread }
        if shouldSave || threads[threadId] == nil { store.saveThread(thread) }
        if notify { emitThread(thread) }
    }

    private func save(_ threadId: String) {
        guard let thread = threads[threadId] else { return }
        store.saveThread(thread)
        emitThread(thread)
    }

    private func emitThread(_ thread: RelayThread) {
        guard let data = try? JSONEncoder().encode(thread), let obj = try? JSONSerialization.jsonObject(with: data) else { return }
        emit(["type": "thread", "thread": obj])
    }
}
