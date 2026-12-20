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
    private var adapters: [String: AgentAdapter] = [:]        // stepId (or "plan-<runId>") → running adapter
    private var approvals: [String: CheckedContinuation<[PlanStep]?, Never>] = [:]
    private var stopping: Set<String> = []
    private var skipping: Set<String> = []                    // stepIds being skipped
    private var helperBusy: Set<String> = []                  // runIds with a delegated helper running
    private(set) var unsaved: [String: String] = [:]          // threadId → why its latest state couldn't be saved
    private var partialText: [String: String] = [:]           // stepId → text streamed so far (running steps)
    private var partialSavedAt: [String: Double] = [:]
    private var delegateTokens: [String: (threadId: String, runId: String, stepId: String, count: Int)] = [:]

    /// Where attached files live; set by the bridge.
    var uploads: Uploads?

    /// Set by the bridge once the loopback server is listening; 0 turns delegation off.
    var delegationPort: UInt16 = 0
    static let delegatingAgents: Set<String> = ["claude", "codex"]   // agents Relay can give the delegate tool to

    /// Which agent can run each desktop app's steps on the same account, when the user leaves that on.
    static let viaChoices: [String: Set<String>] = [
        "handoff:chatgpt": ["codex"],             // ChatGPT account → Codex
        "handoff:claude": ["claude"],             // Claude account → Claude Code
        "handoff:manus": ["manus"],               // Manus account → Manus API
        "handoff:cardboard": ["claude", "codex"], // Cardboard app → its `cb mcp` tools, driven by Claude Code or Codex
    ]

    static func runAs(_ agent: String, _ p: StartRunParams) -> String {
        guard let via = p.handoffVia?[agent], viaChoices[agent]?.contains(via) == true else { return agent }
        return via
    }

    static func viaNote(_ app: String, _ via: String) -> String {
        switch app {
        case "handoff:chatgpt": return "Ran automatically with Codex on your ChatGPT account (the ChatGPT app itself can't be automated)"
        case "handoff:claude": return "Ran automatically with Claude Code on your Claude account (the Claude app itself can't be automated)"
        case "handoff:manus": return "Ran in Manus through its API on your Manus account"
        case "handoff:cardboard": return "Ran with \(AgentRegistry.displayName(via)) using Cardboard's own tools on your Cardboard app"
        default: return "Ran with \(AgentRegistry.displayName(via))"
        }
    }

    init(store: Store, registry: AgentRegistry, emit: @escaping ([String: Any]) -> Void) {
        self.store = store
        self.registry = registry
        self.emit = emit
    }

    static let liveStatuses: Set<String> = ["planning", "awaiting_approval", "running"]

    // MARK: Public API

    func start(_ p: StartRunParams, previewCommentIDs: [String] = []) throws -> [String: Any] {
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
        thread.projectPath = p.projectPath   // a follow-up without a folder goes to the task's private workspace

        let folder = try workingFolder(for: thread, project: p.projectPath)
        try checkFolderFree(folder.path, permission: p.permission, excluding: nil)
        var run = Run(id: newId("run"), brief: brief, mode: p.mode, status: "planning", permission: p.permission,
                      projectPath: p.projectPath, planSource: p.workflow == nil ? "planner" : "workflow", planNote: nil,
                      workflowTitle: p.workflow?.title, steps: [], startedAt: now(), finishedAt: nil, error: nil,
                      workingFolder: folder.path, config: p)
        let files = try (p.uploads ?? []).map { id -> Upload in
            guard let upload = uploads?.find(id), FileManager.default.fileExists(atPath: upload.path) else { throw BridgeError("An attached file is missing. Attach it again.") }
            return upload
        }
        guard files.count <= 20 else { throw BridgeError("Attach up to 20 files at a time.") }
        run.uploads = files.isEmpty ? nil : files
        if !previewCommentIDs.isEmpty {
            let ids = Set(previewCommentIDs)
            guard ids.count == previewCommentIDs.count, ids.count <= 50,
                  (thread.comments ?? []).filter({ ids.contains($0.id) && $0.status == "open" }).count == ids.count else { throw BridgeError("Those preview requests changed. Refresh the queue before applying.") }
            for i in (thread.comments ?? []).indices where ids.contains(thread.comments![i].id) {
                thread.comments![i].status = "applying"; thread.comments![i].sentInRun = run.id
            }
        }
        thread.runs.append(run)
        thread.updatedAt = now()
        // Nothing starts unless the task is safely on disk first.
        do { try store.saveThread(thread) }
        catch { throw BridgeError("\(error.localizedDescription) The task didn't start.") }
        threads[thread.id] = thread
        runThread[run.id] = thread.id
        emitThread(thread)

        let threadId = thread.id, runId = run.id
        runTasks[runId] = Task { @MainActor [weak self] in
            await self?.execute(threadId: threadId, runId: runId)
        }
        return ["threadId": threadId, "runId": runId]
    }

    /// The run settings of a plan waiting for approval, so an edited plan can be checked against them.
    func awaitingConfig(_ runId: String) throws -> StartRunParams {
        guard approvals[runId] != nil, let threadId = runThread[runId], let config = currentRun(threadId, runId)?.config else {
            throw BridgeError("This plan is no longer waiting for approval.")
        }
        return config
    }

    /// Runs an edited plan only if every step is well formed and uses an agent from this run's team.
    func approvePlan(runId: String, steps: [PlanStep]) throws {
        let config = try awaitingConfig(runId)
        guard !steps.isEmpty else { throw BridgeError("The plan needs at least one step.") }
        guard steps.count <= 8 else { throw BridgeError("A plan can have at most 8 steps.") }
        for (n, step) in steps.enumerated() {
            guard config.readyAgents.contains(step.agent) else {
                throw BridgeError("Step \(n + 1) uses \(AgentRegistry.displayName(step.agent)), which isn't in this task's team. Pick one of: \(config.readyAgents.map(AgentRegistry.displayName).joined(separator: ", ")).")
            }
            let instruction = step.instruction.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !instruction.isEmpty, instruction.count <= 4000 else { throw BridgeError("Step \(n + 1) needs an instruction (up to 4,000 characters).") }
            guard step.role.count <= 60 else { throw BridgeError("Step \(n + 1)'s role is too long.") }
            if let needs = step.needs, !Set(needs).isSubset(of: ["files", "web", "commands"]) { throw BridgeError("Step \(n + 1) has an unknown need.") }
        }
        guard let continuation = approvals.removeValue(forKey: runId) else { throw BridgeError("This plan is no longer waiting for approval.") }
        continuation.resume(returning: steps)
    }

    func stop(runId: String) {
        stopping.insert(runId)
        delegateTokens = delegateTokens.filter { $0.value.runId != runId }   // no new handoffs from this run
        cancelAdapters(runId)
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
        if let folder = thread.runs[runIndex].workingFolder {
            try checkFolderFree(folder, permission: thread.runs[runIndex].permission, excluding: runId)
            // A task's private folder is Relay's to recreate; a missing project folder is the user's to fix.
            if !FileManager.default.fileExists(atPath: folder) {
                let workspace = Orchestrator.canonical(store.root.appendingPathComponent("workspace").path)
                guard Orchestrator.canonical(folder).hasPrefix(workspace + "/") else {
                    throw BridgeError("The folder this task worked in is gone: \(folder). Restore it, or start a new task in another folder.")
                }
                try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
            }
        }
        guard thread.runs[runIndex].steps.indices.contains(index) else { throw BridgeError("That step no longer exists.") }
        guard thread.runs[runIndex].config != nil else { throw BridgeError("This run was made by an older Relay and can't be retried. Start a new task instead.") }
        guard thread.runs[runIndex].steps[index].delegatedBy == nil else { throw BridgeError("This step was handed off by another agent. Retry that agent's step instead.") }
        for i in (index..<thread.runs[runIndex].steps.count).reversed() where thread.runs[runIndex].steps[i].delegatedBy != nil {
            let helper = thread.runs[runIndex].steps.remove(at: i)
            if helper.usage != nil || helper.costUsd != nil {
                thread.runs[runIndex].extraUsage = (thread.runs[runIndex].extraUsage ?? []) + [UsageRecord(agent: helper.agent, kind: "retry", usage: helper.usage, costUsd: helper.costUsd, at: now())]
            }
        }
        for i in index..<thread.runs[runIndex].steps.count {
            let previous = thread.runs[runIndex].steps[i]
            if previous.usage != nil || previous.costUsd != nil {
                thread.runs[runIndex].extraUsage = (thread.runs[runIndex].extraUsage ?? []) + [UsageRecord(agent: previous.agent, kind: "retry", usage: previous.usage, costUsd: previous.costUsd, at: now())]
            }
            var step = Step(agent: previous.agent, role: previous.role, instruction: previous.instruction)
            step.id = previous.id
            step.needs = previous.needs
            // Keep what the earlier try produced. Its usage moved to extraUsage above, so it's counted once.
            var attempts = previous.attempts ?? []
            if previous.status != "pending" {
                attempts.append(StepAttempt(status: previous.status, output: previous.output, error: previous.error, model: previous.model,
                                            sessionId: previous.sessionId, startedAt: previous.startedAt, finishedAt: previous.finishedAt, files: previous.files))
            }
            step.attempts = attempts.isEmpty ? nil : Array(attempts.suffix(10))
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
              run.steps.indices.contains(index) else { throw BridgeError("That step no longer exists.") }
        let status = run.steps[index].status
        if status == "running" || status == "waiting" {
            let stepId = run.steps[index].id
            skipping.insert(stepId)
            adapters[stepId]?.cancel()
        } else if status == "pending" {
            mutate(threadId, runId) { $0.steps[index].status = "skipped" }
        } else {
            throw BridgeError("Only a step that hasn't finished can be skipped.")
        }
    }

    func completeHandoff(runId: String, index: Int, text: String) throws {
        guard let threadId = runThread[runId], let run = currentRun(threadId, runId), run.steps.indices.contains(index),
              let handoff = adapters[run.steps[index].id] as? HandoffAdapter else { throw BridgeError("That step isn't waiting for a handoff.") }
        let answer = text.trimmingCharacters(in: .whitespacesAndNewlines)
        handoff.complete(answer.isEmpty ? "(Completed in \(AgentRegistry.displayName(handoff.appId)) with no notes.)" : answer)
    }

    func renameThread(_ id: String, title: String) {
        let clean = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
        guard !clean.isEmpty, var thread = threads[id] ?? store.loadThread(id) else { return }
        thread.title = clean
        if threads[id] != nil { threads[id] = thread }
        persist(thread)
        emitThread(thread)
    }

    /// The freshest copy of a thread. Runs that were live when Relay quit are marked as interrupted.
    func liveThread(_ stored: RelayThread) -> RelayThread {
        if let live = threads[stored.id] { return live }
        var thread = stored
        var changed = false
        for i in thread.runs.indices where Orchestrator.liveStatuses.contains(thread.runs[i].status) && runTasks[thread.runs[i].id] == nil {
            thread.runs[i].status = "interrupted"
            thread.runs[i].finishedAt = thread.runs[i].finishedAt ?? now()
            thread.runs[i].error = "Relay was closed while this was running. Nothing was re-run; retry a step to continue."
            for j in thread.runs[i].steps.indices where ["running", "waiting"].contains(thread.runs[i].steps[j].status) {
                thread.runs[i].steps[j].status = "interrupted"
                thread.runs[i].steps[j].error = "Interrupted when Relay closed. Files it changed before that are kept."
            }
            changed = true
        }
        for i in (thread.comments ?? []).indices where thread.comments![i].status == "applying" {
            if let run = thread.runs.first(where: { $0.id == thread.comments![i].sentInRun }), !Orchestrator.liveStatuses.contains(run.status) {
                thread.comments![i].status = PreviewChanges.confirmed(run) ? "sent" : "open"; changed = true
            }
        }
        if changed { persist(thread) }
        return thread
    }

    // MARK: Execution

    private func execute(threadId: String, runId: String) async {
        guard let run = currentRun(threadId, runId), let p = run.config else { return }
        if let build = p.localBuild, let folder = run.workingFolder {
            return await executeLocalBuild(threadId: threadId, runId: runId, config: build, folder: URL(fileURLWithPath: folder))
        }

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
        let runnable = p.readyAgents.filter(HandoffPolicy.autoRoutable)   // never a key-only, custom or desktop-app agent
        var swapped: [String] = []
        plan = plan.map { step in
            if p.readyAgents.contains(step.agent) { return step }
            guard let substitute = runnable.first else { return step }
            swapped.append("\(AgentRegistry.displayName(step.agent)) → \(AgentRegistry.displayName(substitute))")
            return PlanStep(agent: substitute, role: step.role, instruction: step.instruction, needs: step.needs)
        }
        if !swapped.isEmpty {
            note = [note, "Swapped agents that aren't ready: \(swapped.joined(separator: ", "))."].compactMap { $0 }.joined(separator: " ")
        }
        // A step that needs files, the web or commands can't go to a text-only model: move it to an agent that can.
        var moved: [String] = [], unmet: [String] = []
        plan = plan.map { step in
            let needs = Set(step.needs ?? [])
            guard !needs.isSubset(of: AgentRegistry.capabilities(Orchestrator.runAs(step.agent, p))) else { return step }
            if let capable = runnable.first(where: { needs.isSubset(of: AgentRegistry.capabilities($0)) }) {
                moved.append("\(step.role) → \(AgentRegistry.displayName(capable))")
                return PlanStep(agent: capable, role: step.role, instruction: step.instruction, needs: step.needs)
            }
            unmet.append(step.role)
            return step
        }
        if !moved.isEmpty { note = [note, "Moved steps that need files, web or commands to an agent that has them: \(moved.joined(separator: ", "))."].compactMap { $0 }.joined(separator: " ") }
        if !unmet.isEmpty { note = [note, "No agent in this run can do what \(unmet.joined(separator: ", ")) needs; those steps can only answer in text."].compactMap { $0 }.joined(separator: " ") }
        guard !plan.isEmpty else {
            mutate(threadId, runId) { $0.status = "failed"; $0.error = "Relay couldn't make a plan."; $0.finishedAt = now() }
            return finish(threadId: threadId, runId: runId)
        }

        mutate(threadId, runId) { run in
            run.steps = plan.map(Step.init)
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
                run.steps = steps.map(Step.init)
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
            let step = run.steps[index]
            if step.delegatedBy != nil || step.status == "skipped" || step.status == "done" { index += 1; continue }
            let ok = await runStep(threadId: threadId, runId: runId, stepId: step.id)
            if !ok { return }
            // A blocked step means later steps would build on work that didn't happen: stop and say so.
            if currentRun(threadId, runId)?.steps.first(where: { $0.id == step.id })?.outcome == "blocked" {
                let number = (currentRun(threadId, runId)?.steps.prefix { $0.id != step.id }.filter { $0.delegatedBy == nil }.count ?? 0) + 1
                mutate(threadId, runId) { run in
                    for i in run.steps.indices where run.steps[i].status == "pending" {
                        run.steps[i].status = "skipped"
                        run.steps[i].error = "Not run: step \(number) was blocked, so this step had nothing to build on."
                    }
                }
                return
            }
            // Helpers the step started were inserted right after it; move past them.
            index = (currentRun(threadId, runId)?.steps.firstIndex { $0.id == step.id } ?? index) + 1
        }
    }

    /// Returns false when the run should stop here. Steps are found by id, because helpers can be inserted while a step runs.
    private func runStep(threadId: String, runId: String, stepId: String) async -> Bool {
        guard let run = currentRun(threadId, runId), let p = run.config, let step = run.steps.first(where: { $0.id == stepId }) else { return false }
        // A desktop app connected through an account runs automatically via the agent that shares that account.
        let runAs = Orchestrator.runAs(step.agent, p)
        let isHandoff = runAs.hasPrefix("handoff:")
        update(threadId, runId, stepId) { step in
            step.ranAs = runAs == step.agent ? nil : runAs
            step.status = isHandoff ? "waiting" : "running"
            step.startedAt = now()
            step.output = ""
            step.error = nil
            step.tools = []
        }

        let adapter: AgentAdapter
        do { adapter = try registry.makeAdapter(runAs) }
        catch {
            failStep(threadId, runId, stepId, error.localizedDescription)
            return false
        }
        adapters[stepId] = adapter
        if runAs != step.agent {
            update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "note", label: Orchestrator.viaNote(step.agent, runAs), at: now())) }
        }

        // Claude Code and Codex get Relay's delegate tool so they can hand parts of their step to other agents.
        var delegation: DelegationInfo?
        let others = p.readyAgents.filter { $0 != step.agent && HandoffPolicy.autoRoutable($0) }
        if step.delegatedBy == nil, p.allowDelegation ?? true, delegationPort != 0, !others.isEmpty,
           Orchestrator.delegatingAgents.contains(runAs), let relayPath = Bundle.main.executablePath {
            let token = UUID().uuidString + UUID().uuidString
            delegateTokens[token] = (threadId, runId, stepId, 0)
            delegation = DelegationInfo(relayPath: relayPath, port: delegationPort, token: token)
        }
        defer { if let token = delegation?.token { delegateTokens.removeValue(forKey: token) } }

        let profile = p.profiles.first { $0.id == step.agent }
        let runProfile = runAs == step.agent ? profile : p.profiles.first { $0.id == runAs }   // model/effort of the agent that runs it
        let folder = URL(fileURLWithPath: run.workingFolder ?? NSTemporaryDirectory())
        let fullPrompt = step.delegatedBy == nil ? handoffPrompt(threadId: threadId, run: run, stepId: stepId) : helperPrompt(run: run, step: step)
        var request = AgentRequest(
            systemPrompt: systemPrompt(p, step: step, profile: profile, canDelegate: delegation != nil),
            prompt: fullPrompt,
            cwd: folder,
            permission: p.permission,
            model: Orchestrator.model(for: runAs, profile: runProfile, p),
            timeoutSeconds: p.stepTimeoutSeconds ?? 1800,
            delegation: delegation,
            effort: runProfile?.effort?.nilIfEmpty)
        if step.agent == "handoff:cardboard", runAs != step.agent, let cb = Executables.find("cb") ?? Executables.find("cardboard") {
            request.mcpServers = [MCPServer(name: "cardboard", command: cb, args: ["mcp"])]
            request.systemPrompt += "\n\nThis step edits a Cardboard video project through the `cardboard` MCP tools (the user's Cardboard app and account). Start by listing projects and reading the timeline, follow Cardboard's own docs (`cb docs <topic>`), and verify with its look/verify tools. Don't generate footage, voice, music or effects, and don't export, unless the brief explicitly asks: those use the user's Cardboard credits."
        }
        request.images = step.delegatedBy == nil ? (p.attachments ?? []) : []
        // Files the user attached anywhere in this task: images and video stills to look at, folders to read.
        let taskFiles = taskUploads(threadId, upTo: runId)
        request.images += taskFiles.flatMap { $0.kind == "image" ? [$0.path] : ($0.frames ?? []) }.prefix(24)
        request.readDirs = Array(Set(taskFiles.map { ($0.path as NSString).deletingLastPathComponent }))
        let handoffs = store.root.appendingPathComponent("handoffs/\(runId)")
        if lastDeferredChars > 0, FileManager.default.fileExists(atPath: handoffs.path) { request.readDirs.append(handoffs.path) }
        let deferred = lastDeferredChars

        // Follow-ups continue the agent's own session when nothing that matters changed; otherwise say why not.
        let resume = resumePlan(threadId: threadId, run: run, step: step, request: request)
        if let session = resume.session {
            request.resumeSession = session
            request.prompt = handoffPrompt(threadId: threadId, run: run, stepId: stepId, includeEarlierThread: false)
        }
        update(threadId, runId, stepId) { s in
            s.deferredChars = deferred > 0 ? deferred : nil
            s.effort = request.effort
            s.resumedSession = resume.session
            s.contextNote = resume.note
        }

        let before = await FolderSnapshot.take(folder)
        var live = ""
        func index() -> Int { currentRun(threadId, runId)?.steps.firstIndex { $0.id == stepId } ?? -1 }
        func attempt(_ adapter: AgentAdapter, _ request: AgentRequest) async throws -> AgentResult {
            try await adapter.run(request) { [weak self] event in
                guard let self = self else { return }
                switch event {
                case .text(let delta):
                    live += delta
                    self.partialText[stepId] = live
                    self.savePartialIfDue(threadId, runId, stepId)
                    self.emit(["type": "delta", "threadId": threadId, "runId": runId, "stepId": stepId, "index": index(), "text": delta])
                case .replaceText(let text):
                    live = text
                    self.partialText[stepId] = live
                    self.savePartialIfDue(threadId, runId, stepId)
                    self.emit(["type": "replace", "threadId": threadId, "runId": runId, "stepId": stepId, "index": index(), "text": text])
                case .tool(let label):
                    self.update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "tool", label: label, at: now())) }
                case .toolError(let label):
                    self.update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "error", label: label, at: now())) }
                case .note(let label):
                    self.update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "note", label: label, at: now())) }
                case .session(let id):
                    self.update(threadId, runId, stepId, save: false, notify: false) { $0.sessionId = id }
                case .model(let name):
                    self.update(threadId, runId, stepId, save: false) { $0.model = name }
                }
            }
        }
        do {
            // Stop or Skip may have arrived while the folder was being scanned: then nothing is launched.
            if stopping.contains(runId) || skipping.contains(stepId) { throw CancelledByUser() }
            var result: AgentResult
            do {
                result = try await attempt(adapter, request)
            } catch let failure as ResumeFailed where !stopping.contains(runId) && skipping.contains(stepId) == false {
                // The saved session couldn't be continued (expired or deleted). Start fresh with the earlier result as context.
                if stopping.contains(runId) || skipping.contains(stepId) { throw CancelledByUser() }
                let fresh = try registry.makeAdapter(step.agent)
                adapters[stepId] = fresh
                live = ""
                emit(["type": "replace", "threadId": threadId, "runId": runId, "stepId": stepId, "index": index(), "text": ""])
                update(threadId, runId, stepId) { s in
                    s.resumedSession = nil
                    s.contextNote = "\(failure.message.prefix(160)) Relay started a new session and passed the earlier result as context instead."
                }
                request.resumeSession = nil
                request.prompt = fullPrompt
                result = try await attempt(fresh, request)
            }
            adapters.removeValue(forKey: stepId)
            let after = await FolderSnapshot.take(folder)
            let helperFiles = Set((currentRun(threadId, runId)?.steps ?? []).filter { $0.delegatedBy == stepId }.flatMap { $0.files ?? [] }.map(\.path))
            let changed = FolderSnapshot.changes(from: before, to: after).filter { !helperFiles.contains($0.path) }
            if p.permission == "read", !changed.isEmpty {
                update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "error", label: "Files changed even though access was Read only", at: now())) }
            }
            // The turn finished. Whether the requested work happened is a separate question, answered from evidence:
            // the agent's structured outcome line, files on disk and tool failures — never from its prose.
            let raw = result.text.isEmpty ? live.trimmingCharacters(in: .whitespacesAndNewlines) : result.text
            let (clean, reported) = Outcome.extract(raw)
            let judged = Outcome.judge(reported: reported, needs: step.needs ?? [], permission: p.permission,
                                       changed: changed, toolErrors: result.toolErrors, folder: folder)
            update(threadId, runId, stepId) { step in
                step.files = changed.isEmpty ? nil : changed
                step.output = clean
                step.outcome = judged.outcome
                step.outcomeReason = judged.reason
                step.status = "done"
                step.finishedAt = now()
                // Claude Code's total_cost_usd for a resumed session includes what the session cost before, so store the
                // increase over that session's previous total; summing raw totals would count earlier spend twice.
                if let session = request.resumeSession, let reported = result.costUsd,
                   let prior = self.priorSessionCost(threadId, session), reported >= prior {
                    step.costUsd = reported - prior
                    step.reportedCostUsd = reported
                } else {
                    step.costUsd = result.costUsd
                }
                step.usage = result.usage
                if let model = result.model { step.model = model }
                if let session = result.sessionId { step.sessionId = session }
            }
            return true
        } catch {
            adapters.removeValue(forKey: stepId)
            if skipping.remove(stepId) != nil {
                update(threadId, runId, stepId) { step in
                    step.status = "skipped"
                    step.output = live
                    step.finishedAt = now()
                }
                return true
            }
            if error is CancelledByUser || stopping.contains(runId) {
                update(threadId, runId, stepId) { step in
                    step.status = "cancelled"
                    step.output = live
                    step.finishedAt = now()
                }
                return false
            }
            let failure = error as? AgentRunFailure
            failStep(threadId, runId, stepId, error.localizedDescription, partial: (failure?.partial.isEmpty == false ? failure!.partial : live))
            if let failure, failure.usage != nil || failure.costUsd != nil {
                update(threadId, runId, stepId) { $0.usage = failure.usage; $0.costUsd = failure.costUsd }
            }
            let after = await FolderSnapshot.take(folder)
            let changed = FolderSnapshot.changes(from: before, to: after)
            if !changed.isEmpty { update(threadId, runId, stepId) { $0.files = changed } }
            return false
        }
    }

    /// The running total last reported for a provider session, from the step that produced it.
    private func priorSessionCost(_ threadId: String, _ session: String) -> Double? {
        guard let thread = threads[threadId] ?? store.loadThread(threadId) else { return nil }
        let step = thread.runs.flatMap(\.steps).last { $0.sessionId == session && $0.status == "done" && ($0.reportedCostUsd ?? $0.costUsd) != nil }
        return step.flatMap { $0.reportedCostUsd ?? $0.costUsd }
    }

    /// Whether this step can continue the same agent's session from the previous task in the thread.
    /// Only for Claude Code and Codex, only the agent's first step in this run, and only when folder, access, model and effort match.
    private func resumePlan(threadId: String, run: Run, step: Step, request: AgentRequest) -> (session: String?, note: String?) {
        guard step.delegatedBy == nil, ["claude", "codex"].contains(step.agent),
              run.steps.first(where: { $0.agent == step.agent && $0.delegatedBy == nil })?.id == step.id,
              let thread = threads[threadId] ?? store.loadThread(threadId),
              let here = thread.runs.firstIndex(where: { $0.id == run.id }), here > 0 else { return (nil, nil) }
        for previous in thread.runs[..<here].reversed() {
            guard let earlier = previous.steps.last(where: { $0.agent == step.agent && $0.delegatedBy == nil && $0.status == "done" && $0.sessionId != nil }),
                  let session = earlier.sessionId else { continue }
            var changes: [String] = []
            if previous.workingFolder != run.workingFolder { changes.append("folder") }
            if previous.permission != run.permission { changes.append("access level") }
            if let config = previous.config {
                let oldProfile = config.profiles.first { $0.id == step.agent }
                if Orchestrator.model(for: step.agent, profile: oldProfile, config) != request.model { changes.append("model") }
                if (oldProfile?.effort?.nilIfEmpty) != request.effort { changes.append("effort") }
            } else {
                changes.append("Relay version")
            }
            if changes.isEmpty { return (session, nil) }
            return (nil, "New \(AgentRegistry.displayName(step.agent)) session: the \(changes.joined(separator: ", ")) changed since the last task, so Relay passed the earlier result as context instead of continuing that session.")
        }
        return (nil, nil)
    }

    private func failStep(_ threadId: String, _ runId: String, _ stepId: String, _ message: String, partial: String = "") {
        mutate(threadId, runId) { run in
            guard let i = run.steps.firstIndex(where: { $0.id == stepId }) else { return }
            run.steps[i].status = "failed"
            run.steps[i].error = message
            run.steps[i].output = partial
            run.steps[i].finishedAt = now()
            if run.steps[i].delegatedBy == nil {
                let number = run.steps.prefix(i + 1).filter { $0.delegatedBy == nil }.count
                run.error = "Step \(number) failed: \(message)"
            }
        }
    }

    /// Changes one step, found by id.
    private func update(_ threadId: String, _ runId: String, _ stepId: String, save: Bool = true, notify: Bool = true, _ change: (inout Step) -> Void) {
        mutate(threadId, runId, save: save, notify: notify) { run in
            if let i = run.steps.firstIndex(where: { $0.id == stepId }) { change(&run.steps[i]) }
        }
    }

    private func cancelAdapters(_ runId: String) {
        adapters["plan-\(runId)"]?.cancel()
        guard let threadId = runThread[runId], let run = currentRun(threadId, runId) else { return }
        for step in run.steps { adapters[step.id]?.cancel() }
    }

    // MARK: Agent-to-agent delegation

    /// Handles a request from the MCP helper an agent started. Runs on the main actor.
    @MainActor
    func handleDelegation(_ request: [String: Any]) async -> [String: Any] {
        guard let token = request["token"] as? String, let ctx = delegateTokens[token],
              let run = currentRun(ctx.threadId, ctx.runId), let p = run.config,
              let parent = run.steps.first(where: { $0.id == ctx.stepId }) else {
            return ["ok": false, "error": "This step can't hand off work any more (it finished or was stopped)."]
        }
        let others = p.readyAgents.filter { $0 != parent.agent && HandoffPolicy.autoRoutable($0) }
        switch request["op"] as? String {
        case "agents":
            return ["ok": true, "agents": others.map { ["id": $0, "name": AgentRegistry.displayName($0), "about": registry.about($0)] }]
        case "delegate":
            guard let agent = request["agent"] as? String, let task = (request["task"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !task.isEmpty else {
                return ["ok": false, "error": "Give an agent id and a task."]
            }
            guard others.contains(agent) else {
                return ["ok": false, "error": "\(agent) isn't available in this run. Available: \(others.joined(separator: ", "))."]
            }
            guard ctx.count < 8 else { return ["ok": false, "error": "This step already handed off 8 tasks, the limit for one step."] }
            guard task.count <= 20_000 else { return ["ok": false, "error": "That task is \(task.count) characters; the limit is 20,000. Summarise it or point the agent at files in the folder."] }
            if stopping.contains(ctx.runId) { return ["ok": false, "error": "The user stopped this run."] }
            delegateTokens[token]?.count += 1

            var helper = Step(agent: agent, role: "Helper for \(parent.role)", instruction: task)   // the whole accepted task, never cut
            helper.delegatedBy = parent.id
            let helperId = helper.id
            mutate(ctx.threadId, ctx.runId) { run in
                guard let parentIndex = run.steps.firstIndex(where: { $0.id == parent.id }) else { return }
                let last = run.steps.lastIndex { $0.delegatedBy == parent.id } ?? parentIndex
                run.steps.insert(helper, at: last + 1)
            }
            update(ctx.threadId, ctx.runId, parent.id, save: false) { $0.tools.append(ToolEvent(kind: "note", label: "Handed a task to \(AgentRegistry.displayName(agent))", at: now())) }

            // One helper at a time per run, so two agents never write to the same folder at once.
            while helperBusy.contains(ctx.runId) {
                try? await Task.sleep(nanoseconds: 200_000_000)
                if stopping.contains(ctx.runId) || delegateTokens[token] == nil {
                    update(ctx.threadId, ctx.runId, helperId) { $0.status = "cancelled"; $0.finishedAt = now() }
                    return ["ok": false, "error": "The user stopped this run."]
                }
            }
            helperBusy.insert(ctx.runId)
            defer { helperBusy.remove(ctx.runId) }
            _ = await runStep(threadId: ctx.threadId, runId: ctx.runId, stepId: helperId)
            guard let done = currentRun(ctx.threadId, ctx.runId)?.steps.first(where: { $0.id == helperId }) else {
                return ["ok": false, "error": "The helper step disappeared."]
            }
            switch done.status {
            case "done" where done.outcome == "blocked":
                return ["ok": false, "error": "\(AgentRegistry.displayName(agent)) couldn't do it: \(done.outcomeReason ?? "it reported being blocked"). Its notes: \(done.output.prefix(4000))"]
            case "done": return ["ok": true, "text": done.output.isEmpty ? "(\(AgentRegistry.displayName(agent)) finished with no text.)" : done.output]
            case "skipped": return ["ok": false, "error": "The user skipped this handoff. Carry on without it."]
            case "cancelled": return ["ok": false, "error": "The user stopped this handoff."]
            default: return ["ok": false, "error": "\(AgentRegistry.displayName(agent)) failed: \(done.error ?? "no details")"]
            }
        default:
            return ["ok": false, "error": "Unknown request."]
        }
    }

    /// One step: propose typed edits, then Relay validates, stages, applies, verifies and tests them (LocalBuild.swift).
    /// Main actor throughout: every thread mutation, and the final finish(), happen on the main thread like the rest of Relay.
    @MainActor
    private func executeLocalBuild(threadId: String, runId: String, config: LocalBuildConfig, folder: URL) async {
        var step = Step(agent: "local-build", role: "Local Build", instruction: config.request)
        step.status = "running"; step.startedAt = now(); step.needs = ["files"]
        let stepId = step.id
        mutate(threadId, runId) { run in
            run.steps = [step]; run.status = "running"; run.planSource = "local-build"
            run.planNote = config.proposer == "fixture" || config.testPlan != nil ? "Self-test: no model was used." : "The selected agent proposes edits only; Relay applies them."
        }
        let job = LocalBuild.Job()
        adapters[stepId] = job
        let staging = store.root.appendingPathComponent("localbuild/\(runId)", isDirectory: true)
        let result = await LocalBuild.perform(root: folder, config: config, stagingDir: staging, registry: registry, job: job) { [weak self] label in
            self?.mutate(threadId, runId, save: false) { run in
                if let i = run.steps.firstIndex(where: { $0.id == stepId }) { run.steps[i].tools.append(ToolEvent(kind: "tool", label: label, at: now())) }
            }
        }
        mutate(threadId, runId) { run in
            guard let i = run.steps.firstIndex(where: { $0.id == stepId }) else { return }
            run.steps[i].status = result.ok ? "done" : "failed"
            run.steps[i].output = result.output
            run.steps[i].outcome = result.outcome
            run.steps[i].outcomeReason = result.reason
            run.steps[i].error = result.ok ? nil : result.reason
            run.steps[i].files = result.files.isEmpty ? nil : result.files
            run.steps[i].usage = result.usage
            run.steps[i].model = result.model
            run.steps[i].finishedAt = now()
            if !result.ok { run.status = "failed"; run.error = result.reason }
        }
        finish(threadId: threadId, runId: runId)
    }

    private func finish(threadId: String, runId: String) {
        mutate(threadId, runId) { run in
            if self.stopping.contains(runId) {
                run.status = "cancelled"
                for i in run.steps.indices where run.steps[i].status == "pending" { run.steps[i].status = "cancelled" }
            } else if run.steps.contains(where: { $0.status == "failed" && $0.delegatedBy == nil }) || run.status == "failed" {
                run.status = "failed"
            } else if run.status == "running" {
                let main = run.steps.filter { $0.delegatedBy == nil && $0.status == "done" }
                if main.contains(where: { $0.outcome == "blocked" }) { run.status = "blocked" }
                else if main.contains(where: { $0.outcome == "needs_verification" }) { run.status = "needs_attention" }
                else { run.status = "done" }
            } else if Orchestrator.liveStatuses.contains(run.status) {
                run.status = "cancelled"
            }
            run.finishedAt = now()
        }
        if let completedRun = currentRun(threadId, runId) {
            do { try settlePreviewComments(threadId, run: completedRun) }
            catch { emit(["type": "saveError", "threadId": threadId, "message": error.localizedDescription]) }
        }
        if let status = currentRun(threadId, runId)?.status {
            NotificationCenter.default.post(name: .relayRunFinished, object: nil, userInfo: ["status": status, "threadId": threadId, "runId": runId])
        }
        stopping.remove(runId)
        runTasks.removeValue(forKey: runId)
        if let steps = currentRun(threadId, runId)?.steps { steps.forEach { adapters.removeValue(forKey: $0.id); skipping.remove($0.id); partialText.removeValue(forKey: $0.id); partialSavedAt.removeValue(forKey: $0.id) } }
        adapters.removeValue(forKey: "plan-\(runId)")
        delegateTokens = delegateTokens.filter { $0.value.runId != runId }
        // Keep a thread in memory while its latest state isn't on disk, so history isn't lost.
        if !runTasks.keys.contains(where: { runThread[$0] == threadId }), unsaved[threadId] == nil { threads.removeValue(forKey: threadId) }
    }

    // MARK: Planning

    static let strengths: [String: String] = [
        "claude": "strong at coding, reading and editing project files, web research and careful reasoning",
        "codex": "strong at coding and editing files in the project",
        "gemini": "good at research with Google Search and reading long documents",
        "apple": "Apple's small on-device model: fast, private, good for short summaries, rewriting and outlines; weak at long or complex work",
        "ollama": "a local open model: private, fine for drafting and summaries",
        "manus": "Manus, an autonomous agent in its own cloud computer: deep web research, building and publishing websites, slides and documents; can't see files on this Mac; uses the user's Manus credits",
    ]

    /// Claude Code always runs on Opus 5.5 unless the user set another model for it.
    static let defaultClaudeModel = "claude-opus-5-5"
    static func model(for agent: String, profile: AgentProfile?, _ p: StartRunParams) -> String? {
        if let own = profile?.model?.trimmingCharacters(in: .whitespaces), !own.isEmpty { return own }
        if agent == "claude" {
            let chosen = p.claudeModel?.trimmingCharacters(in: .whitespaces) ?? ""
            return chosen.isEmpty ? defaultClaudeModel : chosen
        }
        return nil
    }

    private func makePlan(_ p: StartRunParams, threadId: String, runId: String) async -> ([PlanStep], String?, String) {
        let runnable = p.readyAgents.filter(HandoffPolicy.autoRoutable)   // never a key-only, custom or desktop-app agent
        let plannerId: String? = {
            if let chosen = p.planner, chosen != "auto", chosen != "none", runnable.contains(chosen) { return chosen }
            if p.planner == "none" { return nil }
            return runnable.contains("claude") ? "claude" : runnable.first
        }()
        guard let planner = plannerId, let adapter = try? registry.makeAdapter(planner) else {
            return (p.fallbackPlan, "Used the default route for this mode.", "default")
        }
        if p.tokenSaver == true, TokenSaver.isSimple(p.brief, hasUploads: !taskUploads(threadId, upTo: runId).isEmpty) {
            // One ask for one agent: a planning call would cost a whole agent call (Codex ≈21,000 tokens) to say "one step".
            let first = p.fallbackPlan.first
            let agent = first.map { $0.agent }.flatMap { runnable.contains($0) ? $0 : nil } ?? planner
            mutate(threadId, runId) { $0.plannerSkipped = true }
            return ([PlanStep(agent: agent, role: first?.agent == agent ? first!.role : "Assistant", instruction: p.brief)],
                    "Simple task, so Token saver sent it straight to \(AgentRegistry.displayName(agent)) without a planning call.", "default")
        }
        mutate(threadId, runId) { $0.planNote = "Planning with \(AgentRegistry.displayName(planner))…" }
        adapters["plan-\(runId)"] = adapter

        let agents = p.readyAgents.map { id -> String in
            let via = Orchestrator.runAs(id, p)
            let strength = via == id ? registry.about(id) : "the \(AgentRegistry.displayName(id)) app, run automatically with \(AgentRegistry.displayName(via)) on the same account (not by hand): \(registry.about(via))"
            let can = AgentRegistry.capabilities(via)
            return "- \(id): \(AgentRegistry.displayName(id)), \(strength). Can use: \(can.isEmpty ? "text only (can't open files, browse or run anything)" : can.sorted().joined(separator: ", "))"
        }.joined(separator: "\n")
        let attached = taskUploads(threadId, upTo: runId)
        let attachedNote = attached.isEmpty ? "" : "\nThe user attached these files (agents that can use files can open them; text-only agents only get the text of documents and can't see images or videos, so give steps that must look at images or videos \"needs\": [\"files\"]):\n" + attached.map { "- \($0.name) (\($0.kind)\($0.detail.map { ", \($0)" } ?? ""))" }.joined(separator: "\n") + "\n"
        let system = "You are the planner inside Relay, an app that splits a task across AI agents. You only plan; you never do the task. Reply with JSON only."
        let prompt = """
        Plan this \(p.mode) task as 1 to 5 steps. Each step is done by one agent, in order, and each agent sees the earlier steps' results.
        The user picked these agents to work as a team, so spread the work across them: give each part to the agent best suited to it, and use every agent that runs directly when the task has enough parts for them. If the task names an agent ("use Codex for…"), give that part to it. Prefer agents that run directly over desktop-app handoffs, which the user has to do by hand. End with a review or combine step by a different agent when the task is substantial.

        Agents available (use these exact ids):
        \(agents)

        Task:
        \(p.brief)
        \(attachedNote)
        Reply with only this JSON, no other text:
        {"steps":[{"agent":"<id>","role":"<short role, e.g. Researcher>","instruction":"<what this agent must do and hand back, 1-3 sentences>","needs":["files"|"web"|"commands", ...]}]}
        "needs" lists what the step must really use: "files" to read or change project files, "web" to look up current sources, "commands" to run programs. Use [] for steps that only write or review text. Only give a step to an agent that can use everything it needs.
        """
        let request = AgentRequest(systemPrompt: system, prompt: prompt, cwd: FileManager.default.temporaryDirectory, permission: "read", model: Orchestrator.model(for: planner, profile: p.profiles.first { $0.id == planner }, p), timeoutSeconds: 240)
        do {
            let result = try await adapter.run(request) { _ in }
            adapters.removeValue(forKey: "plan-\(runId)")
            if result.usage != nil || result.costUsd != nil {
                mutate(threadId, runId) { run in
                    run.extraUsage = (run.extraUsage ?? []) + [UsageRecord(agent: planner, kind: "planner", usage: result.usage, costUsd: result.costUsd, at: now())]
                }
            }
            if let steps = Orchestrator.parsePlan(result.text, allowed: Set(p.readyAgents)), !steps.isEmpty {
                let proposed = Orchestrator.proposedStepCount(result.text)
                let dropped = proposed > steps.count ? " Dropped \(proposed - steps.count) step\(proposed - steps.count == 1 ? "" : "s") for agents that aren't in this run." : ""
                return (steps, "Planned by \(AgentRegistry.displayName(planner)).\(dropped)", "planner")
            }
            return (p.fallbackPlan, "The planner's answer couldn't be read, so Relay used the default route.", "default")
        } catch {
            adapters.removeValue(forKey: "plan-\(runId)")
            if stopping.contains(runId) { return ([], nil, "default") }
            return (p.fallbackPlan, "Planning didn't work (\(error.localizedDescription)) so Relay used the default route.", "default")
        }
    }

    static func proposedStepCount(_ text: String) -> Int {
        guard let start = text.firstIndex(of: "{"), let end = text.lastIndex(of: "}"), start < end,
              let data = String(text[start...end]).data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return 0 }
        return min((obj["steps"] as? [Any])?.count ?? 0, 6)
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
            let needs = (item["needs"] as? [String])?.filter { ["files", "web", "commands"].contains($0) }
            return PlanStep(agent: agent, role: String(role.prefix(40)), instruction: String(instruction.prefix(600)), needs: needs)
        }
        return steps.isEmpty ? nil : Array(steps)
    }

    // MARK: Prompts

    private func systemPrompt(_ p: StartRunParams, step: Step, profile: AgentProfile?, canDelegate: Bool = false) -> String {
        // Stable text first and per-step text last, so providers' prompt caching can reuse the start across steps and runs.
        var parts = ["You are working inside Relay, a desktop app that coordinates several AI agents on one task."]
        if step.delegatedBy != nil {
            parts.append("Another AI agent handed you the task below and is waiting for your answer. Do the task completely and reply with the full result in Markdown; your reply goes straight back to that agent. If you create or change files, list them at the end.")
        } else {
            parts.append("Do only your step. The handoff below has the brief, the plan and the results of earlier steps. Finish with a clear, self-contained result in Markdown that the next agent or the user can use directly. If you create or change files, list them at the end.")
        }
        if canDelegate {
            let team = p.readyAgents.filter { $0 != step.agent }.map { "\($0) (\(AgentRegistry.displayName($0)): \(registry.about($0)))" }.joined(separator: "; ")
            parts.append("You're part of a team on this Mac: \(team). Relay gives you a `delegate` tool (server \"relay\") that hands a self-contained task to one of them and returns its full answer; `list_agents` shows who's available. Use it when another agent is better suited to part of your step, or when the brief asks for a specific agent. Delegated work happens in the same folder. Write each task so it stands alone, then use the answer in your own result.")
        }
        switch p.permission {
        case "full": parts.append("You may read, create and edit files and run commands in the working folder. Don't touch anything outside it.")
        case "edit": parts.append("You may read, create and edit files in the working folder, but don't run shell commands.")
        default: parts.append("You may read files but must not create, change or delete any. Put your results in your reply.")
        }
        if AgentRegistry.capabilities(step.agent).isEmpty {
            parts.append("You can't open files, browse the web or run anything. Work only from the text in this handoff. Never say you checked, opened, tested or changed a file, and don't present facts you can't see here as verified.")
        }
        if !step.agent.hasPrefix("handoff:") { parts.append(Outcome.instruction) }
        if p.tokenSaver == true {
            parts.append("Be concise: no preamble, don't restate the brief or the plan, and don't repeat earlier results; give the result itself.")
        }
        let skills = p.skillsPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !skills.isEmpty { parts.append("Follow these skills whenever they apply to your step:\n\(skills)") }
        parts.append("Your role in this run: \(step.role).")
        if let custom = profile?.instructions?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty { parts.append(custom) }
        return parts.joined(separator: "\n\n")
    }

    private func helperPrompt(run: Run, step: Step) -> String {
        let parent = run.steps.first { $0.id == step.delegatedBy }
        var out = "# Task from \(parent.map { AgentRegistry.displayName($0.agent) } ?? "another agent")\(parent.map { " (\($0.role))" } ?? "")\n\(step.instruction)\n"
        out += "\n# Background: what the user asked for overall\n\(run.brief)\n"
        if let threadId = runThread[run.id] { out += uploadsSection(threadId: threadId, run: run, textOnly: !AgentRegistry.capabilities(step.agent).contains("files")) }
        if let project = run.projectPath { out += "\nThe user's project folder is the current working directory: \(project)\n" }
        return out
    }

    /// True when a saved task already uses this upload.
    func isUploadUsed(_ id: String) -> Bool {
        store.listThreadSummaries().contains { summary in
            (thread(summary.id)?.runs ?? []).contains { $0.uploads?.contains { $0.id == id } == true }
        }
    }

    /// Every file attached in this task up to and including this run.
    func taskUploads(_ threadId: String, upTo runId: String) -> [Upload] {
        guard let thread = threads[threadId] ?? store.loadThread(threadId) else { return [] }
        var out: [Upload] = []
        for r in thread.runs { out += r.uploads ?? []; if r.id == runId { break } }
        return out
    }

    /// What the agent is told about attached files. Agents that can open files get paths (and the extracted text's path);
    /// text-only models get the text itself, since they can't open anything.
    private func uploadsSection(threadId: String, run: Run, textOnly: Bool) -> String {
        let files = taskUploads(threadId, upTo: run.id)
        guard !files.isEmpty else { return "" }
        let fresh = Set((run.uploads ?? []).map(\.id))
        var out = "\n# Files the user attached\n"
        out += textOnly
            ? "You can't open files, so the text of documents is included below. You can't see images or videos; say so if the task depends on them.\n"
            : "Relay keeps copies of these files; read them from the paths below (don't change them). Images and video stills are also attached as pictures where your tools allow.\n"
        var budget = textOnly ? 60_000 : 12_000
        for f in files {
            out += "\n- \(f.name) — \(f.kind)\(f.detail.map { ", \($0)" } ?? ""), \(ByteCountFormatter.string(fromByteCount: Int64(f.bytes), countStyle: .file))\(fresh.contains(f.id) ? "" : " (attached earlier in this task)")\n"
            if !textOnly {
                out += "  File: \(f.path)\n"
                if let t = f.textPath { out += "  Its text: \(t)\n" }
                if let frames = f.frames, !frames.isEmpty { out += "  Stills: \(frames.joined(separator: ", "))\n" }
            }
            if let t = f.textPath, budget > 0, let text = try? String(contentsOfFile: t, encoding: .utf8) {
                // Capable agents get a short excerpt (they can read the rest); text-only models get as much as fits.
                let limit = min(budget, textOnly ? 30_000 : 3_000)
                let excerpt = String(text.prefix(limit))
                budget -= excerpt.count
                out += "  \(excerpt.count < text.count ? "Beginning of its text" : "Its text"):\n<<<\n\(excerpt)\n>>>\n"
            }
        }
        return out
    }

    /// Set by handoffPrompt: characters of earlier results it sent as file paths instead of inline (Token saver).
    private var lastDeferredChars = 0

    private func handoffPrompt(threadId: String, run: Run, stepId: String, includeEarlierThread: Bool = true) -> String {
        lastDeferredChars = 0
        let index = run.steps.firstIndex { $0.id == stepId } ?? 0
        func trim(_ text: String, _ limit: Int) -> String {
            text.count <= limit ? text : String(text.prefix(limit / 2)) + "\n\n[…shortened by Relay…]\n\n" + String(text.suffix(limit / 2))
        }
        var out = "# Brief\n\(run.brief)\n"
        if !includeEarlierThread {
            out += "\n(You're continuing your session from the user's previous request in this thread; it's in your history above.)\n"
        } else if let thread = threads[threadId] ?? store.loadThread(threadId), thread.runs.count > 1,
           let previous = thread.runs.dropLast().last(where: { $0.status == "done" }),
           let last = previous.steps.last(where: { $0.status == "done" }) {
            out += "\n# Earlier in this thread\nThe user previously asked: \(trim(previous.brief, 1500))\nThe final result was:\n\(trim(last.output, 6000))\n"
        }
        out += "\n# Plan\n"
        for (n, s) in run.steps.filter({ $0.delegatedBy == nil }).enumerated() {
            out += "\(n + 1). \(s.role) (\(AgentRegistry.displayName(s.agent))): \(s.instruction)\(s.id == stepId ? "  ← this is you" : "")\n"
        }
        let earlier = run.steps.prefix(index).enumerated().filter { $0.element.status == "done" && !$0.element.output.isEmpty }
        if !earlier.isEmpty {
            out += "\n# Results from earlier steps\n"
            let budget = max(4000, 24000 / earlier.count)
            let canRead = AgentRegistry.capabilities(Orchestrator.runAs(run.steps[index].agent, run.config ?? StartRunParams.empty)).contains("files")
            let onDemand = run.config?.tokenSaver == true && canRead
            for (i, s) in earlier {
                out += "\n## \(s.delegatedBy == nil ? "Step" : "Helper step") \(i + 1) · \(s.role) (\(AgentRegistry.displayName(s.agent)))\n"
                if onDemand, s.output.count > TokenSaver.excerptChars + 500,
                   let path = TokenSaver.saveResult(root: store.root, runId: run.id, index: i, role: s.role, text: s.output) {
                    // Read on demand: an excerpt here, the full result in a file the agent opens only if it needs more.
                    out += "\(String(s.output.prefix(TokenSaver.excerptChars)))\n\n[…the full result (\(s.output.count) characters) is in \(path); read it if you need more.]\n"
                    lastDeferredChars += min(s.output.count, budget) - TokenSaver.excerptChars
                } else {
                    out += "\(trim(s.output, budget))\n"
                }
            }
        }
        out += uploadsSection(threadId: threadId, run: run, textOnly: !AgentRegistry.capabilities(Orchestrator.runAs(run.steps[index].agent, run.config ?? StartRunParams.empty)).contains("files"))
        out += "\n# Your step\n\(run.steps[index].instruction)\n"
        if let project = run.projectPath { out += "\nThe user's project folder is the current working directory: \(project)\n" }
        return out
    }

    // MARK: State helpers

    private func workingFolder(for thread: RelayThread, project: String?) throws -> URL {
        if let project = project {
            guard project.hasPrefix("/") else { throw BridgeError("The project folder must be a full path.") }
            // Canonical path (symlinks resolved) so access checks and the busy-folder check compare the real folder.
            let url = URL(fileURLWithPath: project, isDirectory: true).resolvingSymlinksInPath().standardizedFileURL
            var isDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue else {
                throw BridgeError("The project folder can't be found. Choose it again.")
            }
            return url
        }
        let folder = store.root.appendingPathComponent("workspace/\(thread.id)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// Two runs that could change files in the same folder — or one inside the other — would overwrite each other's work.
    /// Paths are compared after resolving symlinks, so different spellings of one folder still conflict.
    func checkFolderFree(_ path: String, permission: String, excluding: String?) throws {
        let mine = Orchestrator.canonical(path)
        for (otherRun, otherThread) in runThread where runTasks[otherRun] != nil && otherRun != excluding {
            guard let other = currentRun(otherThread, otherRun), Orchestrator.liveStatuses.contains(other.status),
                  let theirs = other.workingFolder.map(Orchestrator.canonical),
                  permission != "read" || other.permission != "read" else { continue }
            if Orchestrator.overlaps(mine, theirs) {
                throw BridgeError("Another task is working in \((theirs as NSString).lastPathComponent) and can change files there. Wait for it or stop it first.")
            }
        }
    }

    static func canonical(_ path: String) -> String {
        URL(fileURLWithPath: path, isDirectory: true).resolvingSymlinksInPath().standardizedFileURL.path
    }

    static func overlaps(_ a: String, _ b: String) -> Bool {
        a == b || a.hasPrefix(b.hasSuffix("/") ? b : b + "/") || b.hasPrefix(a.hasSuffix("/") ? a : a + "/")
    }

    /// True when the file sits inside a working folder Relay used for some run (checked against saved threads).
    func isInsideAWorkingFolder(_ url: URL) -> Bool {
        let path = url.path
        let workspace = store.root.appendingPathComponent("workspace").resolvingSymlinksInPath().path
        if path.hasPrefix(workspace + "/") { return true }
        let uploadsDir = store.root.appendingPathComponent("uploads").resolvingSymlinksInPath().path
        if path.hasPrefix(uploadsDir + "/") { return true }
        let folders = Set(store.listThreadSummaries().compactMap { store.loadThread($0.id) }.flatMap { $0.runs.compactMap(\.workingFolder) })
        return folders.contains { path.hasPrefix(URL(fileURLWithPath: $0).resolvingSymlinksInPath().path + "/") }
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
        if unsaved[threadId] != nil { threads[threadId] = thread }   // memory is the only full copy until a save works
        if shouldSave || threads[threadId] == nil { persist(thread) }
        if notify { emitThread(thread) }
    }

    /// Saves a thread. On failure the thread stays in memory, marked unsaved, and the UI shows why with a way to retry.
    private func persist(_ thread: RelayThread) {
        do {
            try store.saveThread(thread)
            if unsaved.removeValue(forKey: thread.id) != nil { emit(["type": "saved", "threadId": thread.id]) }
        } catch {
            unsaved[thread.id] = error.localizedDescription
            threads[thread.id] = thread
            emit(["type": "saveError", "threadId": thread.id, "message": error.localizedDescription])
        }
    }

    /// Streamed text is kept in memory and written into the thread at most every 10 seconds, so a reload or a crash
    /// keeps most of a long answer without a disk write per token.
    private func savePartialIfDue(_ threadId: String, _ runId: String, _ stepId: String) {
        let t = now()
        guard t - (partialSavedAt[stepId] ?? 0) > 10_000, let text = partialText[stepId] else { return }
        partialSavedAt[stepId] = t
        update(threadId, runId, stepId, notify: false) { $0.output = text }
    }

    /// Running steps carry the text streamed so far, so opening a task mid-run or reloading shows it all.
    private func withPartials(_ thread: RelayThread) -> RelayThread {
        var t = thread
        for r in t.runs.indices { for i in t.runs[r].steps.indices where ["running", "waiting"].contains(t.runs[r].steps[i].status) {
            if let text = partialText[t.runs[r].steps[i].id] { t.runs[r].steps[i].output = text }
        } }
        return t
    }

    // MARK: Preview comments

    private func mutateThread(_ threadId: String, _ change: (inout RelayThread) -> Void) throws {
        guard var thread = threads[threadId] ?? store.loadThread(threadId) else { throw BridgeError("That task no longer exists.") }
        change(&thread)
        thread.updatedAt = now()
        try store.saveThread(thread)
        if threads[threadId] != nil { threads[threadId] = thread }
        emitThread(thread)
    }

    func addComment(_ threadId: String, _ comment: PreviewComment) throws {
        guard comment.note.count <= 2000, !comment.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              comment.selector.count <= 1500, comment.element.count <= 300, comment.page.count <= 4096,
              (thread(threadId)?.comments ?? []).count < 500 else { throw BridgeError("The preview request is too large, or the task has 500 saved requests.") }
        try mutateThread(threadId) { $0.comments = ($0.comments ?? []) + [comment] }
    }

    func updateComment(_ threadId: String, _ id: String, note: String) throws {
        let clean = note.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, clean.count <= 2000,
              thread(threadId)?.comments?.contains(where: { $0.id == id && $0.status == "open" }) == true else { throw BridgeError("Only an open preview request can be edited (up to 2,000 characters).") }
        try mutateThread(threadId) { t in if let i = t.comments?.firstIndex(where: { $0.id == id }) { t.comments![i].note = clean } }
    }

    func deleteComment(_ threadId: String, _ id: String) throws {
        guard let comment = thread(threadId)?.comments?.first(where: { $0.id == id }), comment.status == "open" else { throw BridgeError("Only an open preview request can be removed.") }
        try mutateThread(threadId) { $0.comments?.removeAll { $0.id == id } }
        if let shot = comment.screenshot { try? FileManager.default.removeItem(atPath: shot) }
    }

    private func settlePreviewComments(_ threadId: String, run: Run) throws {
        guard thread(threadId)?.comments?.contains(where: { $0.sentInRun == run.id && $0.status == "applying" }) == true else { return }
        guard var t = thread(threadId) else { return }
        for i in (t.comments ?? []).indices where t.comments![i].sentInRun == run.id && t.comments![i].status == "applying" {
            t.comments![i].status = PreviewChanges.confirmed(run) ? "sent" : "open"
        }
        // Keep recovered requests in memory even if the completion write fails; never strand them as Applying.
        threads[threadId] = t
        persist(t); emitThread(t)
    }

    /// Resolve the selected requests to their original task/folder, never to the main composer's next-run selection.
    func previewChangesContext(_ threadId: String, ids: [String]) throws -> (target: String, folder: String, permission: String) {
        guard let t = thread(threadId), !ids.isEmpty, ids.count <= 50, Set(ids).count == ids.count else { throw BridgeError("Pick up to 50 open preview requests.") }
        let picked = (t.comments ?? []).filter { ids.contains($0.id) && $0.status == "open" }
        guard picked.count == ids.count, let first = picked.first, picked.allSatisfy({ $0.target == first.target }) else { throw BridgeError("Apply requests for one preview at a time. Some requests may already be applying.") }
        let folder: String
        if first.target.hasPrefix("/") {
            guard let root = workingFolder(of: threadId, containing: URL(fileURLWithPath: first.target)) else { throw BridgeError("The preview's original working folder no longer belongs to this task.") }
            folder = first.workingFolder.map(Orchestrator.canonical) ?? root.path
            guard Orchestrator.canonical(first.target).hasPrefix(folder + "/") else { throw BridgeError("The preview target is outside its pinned working folder.") }
        } else {
            guard let url = URL(string: first.target), ["http", "https"].contains(url.scheme ?? ""), ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host ?? ""),
                  let pinned = first.workingFolder else { throw BridgeError("Reopen this local preview to pin its source folder before applying.") }
            folder = Orchestrator.canonical(pinned)
        }
        guard let recorded = t.runs.last(where: { $0.workingFolder.map(Orchestrator.canonical) == folder }),
              picked.allSatisfy({ ($0.workingFolder.map(Orchestrator.canonical) ?? folder) == folder }) else { throw BridgeError("The preview requests refer to different working folders.") }
        return (first.target, folder, recorded.permission)
    }

    func markCommentsSent(_ threadId: String, _ ids: [String], runId: String) throws {
        try mutateThread(threadId) { t in
            for i in (t.comments ?? []).indices where ids.contains(t.comments![i].id) {
                t.comments![i].status = "sent"; t.comments![i].sentInRun = runId
            }
        }
    }

    /// The change request an agent gets for the selected comments, plus the screenshots to attach.
    func commentsBrief(_ threadId: String, _ ids: [String]) throws -> (brief: String, attachments: [String]) {
        guard let thread = thread(threadId) else { throw BridgeError("That task no longer exists.") }
        let picked = (thread.comments ?? []).filter { ids.contains($0.id) && $0.status == "open" }
        guard !picked.isEmpty else { throw BridgeError("Pick at least one open comment.") }
        var out = "Make these changes the user asked for while previewing what was built in this task. Edit the existing files in the working folder; don't start over.\n"
        for (n, c) in picked.enumerated() {
            // Page paths relative to the task's folder, so the agent knows which file to edit.
            let folders = thread.runs.compactMap(\.workingFolder).map(Orchestrator.canonical)
            let pageFile = Orchestrator.canonical(c.page.isEmpty ? c.target : c.page)
            let page = folders.first { pageFile.hasPrefix($0 + "/") }.map { String(pageFile.dropFirst($0.count + 1)) } ?? (c.page.isEmpty ? c.target : c.page)
            out += "\n\(n + 1). \(c.note)\n   Where: \(c.element.isEmpty ? c.selector : c.element) — CSS selector `\(c.selector)` in \(page) (\(c.viewport) view)"
            if let shot = c.screenshot { out += "\n   Screenshot of that area: \(shot)" }
            out += "\n"
        }
        out += "\nAfter the changes, list each comment number with what you changed and in which file."
        return (out, picked.compactMap(\.screenshot).filter { FileManager.default.fileExists(atPath: $0) })
    }

    /// HTML pages in this task's working folders that can be previewed, index.html first.
    func previewTargets(_ threadId: String) -> [[String: Any]] {
        guard let thread = thread(threadId) else { return [] }
        var seen = Set<String>(), out: [[String: Any]] = []
        for folder in Set(thread.runs.compactMap(\.workingFolder).map(Orchestrator.canonical)) {
            let root = URL(fileURLWithPath: folder)
            guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in walker {
                if walker.level > 4 || FolderSnapshot.skipped.contains(url.lastPathComponent) && (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true { walker.skipDescendants(); continue }
                guard ["html", "htm"].contains(url.pathExtension.lowercased()), seen.insert(url.path).inserted else { continue }
                let path = Orchestrator.canonical(url.path)
                out.append(["path": path, "name": path.hasPrefix(folder + "/") ? String(path.dropFirst(folder.count + 1)) : url.lastPathComponent, "folder": folder])
                if out.count >= 50 { break }
            }
        }
        return out.sorted { a, b in
            let an = (a["name"] as? String ?? ""), bn = (b["name"] as? String ?? "")
            let ai = an.hasSuffix("index.html") ? 0 : 1, bi = bn.hasSuffix("index.html") ? 0 : 1
            return ai != bi ? ai < bi : an.count < bn.count
        }
    }

    /// The working folder of this task that contains the file, if any.
    func workingFolder(of threadId: String, containing file: URL) -> URL? {
        guard let thread = thread(threadId) else { return nil }
        let path = Orchestrator.canonical(file.path)
        return thread.runs.compactMap(\.workingFolder).map { URL(fileURLWithPath: Orchestrator.canonical($0)) }
            .sorted { $0.path.count > $1.path.count }.first { path.hasPrefix($0.path + "/") }
    }

    /// The user pressed "Save again".
    func retrySave(_ threadId: String) throws {
        guard let thread = threads[threadId] else { throw BridgeError("That task is already saved.") }
        try store.saveThread(thread)
        unsaved.removeValue(forKey: threadId)
        emit(["type": "saved", "threadId": threadId])
        if !runTasks.keys.contains(where: { runThread[$0] == threadId }) { threads.removeValue(forKey: threadId) }
    }

    /// The freshest copy: in memory (live or unsaved) first, then disk.
    func thread(_ id: String) -> RelayThread? {
        if let live = threads[id] { return withPartials(live) }
        return store.loadThread(id).map(liveThread)
    }

    /// Delete everything safely: stop every run, drop the in-memory copies so late callbacks have nothing to save,
    /// wait for the runs to wind down, then delete. A deleted thread can't come back.
    func deleteAll(deleteFiles: () -> Void) async {
        let tasks = Array(runTasks.values)
        stopAll()
        threads.removeAll(); runThread.removeAll(); unsaved.removeAll(); delegateTokens.removeAll()
        deleteFiles()
        await withTaskGroup(of: Void.self) { group in
            group.addTask { for task in tasks { await task.value } }
            group.addTask { try? await Task.sleep(nanoseconds: 15_000_000_000) }
            await group.next(); group.cancelAll()
        }
        threads.removeAll(); runThread.removeAll(); unsaved.removeAll()
        deleteFiles()   // anything written while the runs were winding down
    }

    private func save(_ threadId: String) {
        guard let thread = threads[threadId] else { return }
        persist(thread)
        emitThread(thread)
    }

    private func emitThread(_ thread: RelayThread) {
        guard let data = try? JSONEncoder().encode(thread), let obj = try? JSONSerialization.jsonObject(with: data) else { return }
        emit(["type": "thread", "thread": obj])
    }
}


extension Notification.Name {
    static let relayRunFinished = Notification.Name("RelayRunFinished")
}


/// Sizes and change times of the files in a working folder, to report which files a step really created or changed.
struct FolderSnapshot {
    var files: [String: (Double, Int)] = [:]
    static let skipped: Set<String> = [".git", "node_modules", ".build", "DerivedData", "Pods", ".venv", "venv", "__pycache__", ".next", "dist", "build", ".cache"]

    static func take(_ root: URL, limit: Int = 20_000) async -> FolderSnapshot {
        await Task.detached(priority: .utility) {
            var snap = FolderSnapshot()
            let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey, .isDirectoryKey, .isRegularFileKey]
            guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: keys, options: [.skipsPackageDescendants]) else { return snap }
            for case let url as URL in walker {
                guard let v = try? url.resourceValues(forKeys: Set(keys)) else { continue }
                if v.isDirectory == true {
                    if skipped.contains(url.lastPathComponent) { walker.skipDescendants() }
                    continue
                }
                guard v.isRegularFile == true else { continue }
                snap.files[url.resolvingSymlinksInPath().path] = (v.contentModificationDate?.timeIntervalSince1970 ?? 0, v.fileSize ?? 0)
                if snap.files.count >= limit { break }
            }
            return snap
        }.value
    }

    /// Files that exist now and are new or different. At most 200, newest first.
    static func changes(from before: FolderSnapshot, to after: FolderSnapshot) -> [ArtifactFile] {
        var out: [(ArtifactFile, Double)] = []
        for (path, (mtime, size)) in after.files {
            if let old = before.files[path] {
                if old.0 != mtime || old.1 != size { out.append((ArtifactFile(path: path, change: "modified", bytes: size), mtime)) }
            } else {
                out.append((ArtifactFile(path: path, change: "created", bytes: size), mtime))
            }
        }
        return out.sorted { $0.1 > $1.1 }.prefix(200).map(\.0)
    }
}
