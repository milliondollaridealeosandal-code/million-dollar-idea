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
    private var delegateTokens: [String: (threadId: String, runId: String, stepId: String, count: Int)] = [:]

    /// Set by the bridge once the loopback server is listening; 0 turns delegation off.
    var delegationPort: UInt16 = 0
    static let delegatingAgents: Set<String> = ["claude", "codex"]   // agents Relay can give the delegate tool to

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
        // Two runs changing the same folder at once would overwrite each other's work.
        for (otherRun, otherThread) in runThread where runTasks[otherRun] != nil {
            guard let other = currentRun(otherThread, otherRun), Orchestrator.liveStatuses.contains(other.status),
                  other.workingFolder == folder.path, p.permission != "read" || other.permission != "read" else { continue }
            throw BridgeError("Another task is working in \(folder.lastPathComponent) and can change files there. Wait for it or stop it first.")
        }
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
        guard index >= 0, index < thread.runs[runIndex].steps.count else { throw BridgeError("That step no longer exists.") }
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
              index < run.steps.count else { throw BridgeError("That step no longer exists.") }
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
        guard let threadId = runThread[runId], let run = currentRun(threadId, runId), index < run.steps.count,
              let handoff = adapters[run.steps[index].id] as? HandoffAdapter else { throw BridgeError("That step isn't waiting for a handoff.") }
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
            thread.runs[i].status = "interrupted"
            thread.runs[i].finishedAt = thread.runs[i].finishedAt ?? now()
            thread.runs[i].error = "Relay was closed while this was running. Nothing was re-run; retry a step to continue."
            for j in thread.runs[i].steps.indices where ["running", "waiting"].contains(thread.runs[i].steps[j].status) {
                thread.runs[i].steps[j].status = "interrupted"
                thread.runs[i].steps[j].error = "Interrupted when Relay closed. Files it changed before that are kept."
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
            let step = run.steps[index]
            if step.delegatedBy != nil || step.status == "skipped" || step.status == "done" { index += 1; continue }
            let ok = await runStep(threadId: threadId, runId: runId, stepId: step.id)
            if !ok { return }
            // Helpers the step started were inserted right after it; move past them.
            index = (currentRun(threadId, runId)?.steps.firstIndex { $0.id == step.id } ?? index) + 1
        }
    }

    /// Returns false when the run should stop here. Steps are found by id, because helpers can be inserted while a step runs.
    private func runStep(threadId: String, runId: String, stepId: String) async -> Bool {
        guard let run = currentRun(threadId, runId), let p = run.config, let step = run.steps.first(where: { $0.id == stepId }) else { return false }
        let isHandoff = step.agent.hasPrefix("handoff:")
        update(threadId, runId, stepId) { step in
            step.status = isHandoff ? "waiting" : "running"
            step.startedAt = now()
            step.output = ""
            step.error = nil
            step.tools = []
        }

        let adapter: AgentAdapter
        do { adapter = try registry.makeAdapter(step.agent) }
        catch {
            failStep(threadId, runId, stepId, error.localizedDescription)
            return false
        }
        adapters[stepId] = adapter

        // Claude Code and Codex get Relay's delegate tool so they can hand parts of their step to other agents.
        var delegation: DelegationInfo?
        let others = p.readyAgents.filter { $0 != step.agent }
        if step.delegatedBy == nil, p.allowDelegation ?? true, delegationPort != 0, !others.isEmpty,
           Orchestrator.delegatingAgents.contains(step.agent), let relayPath = Bundle.main.executablePath {
            let token = UUID().uuidString + UUID().uuidString
            delegateTokens[token] = (threadId, runId, stepId, 0)
            delegation = DelegationInfo(relayPath: relayPath, port: delegationPort, token: token)
        }
        defer { if let token = delegation?.token { delegateTokens.removeValue(forKey: token) } }

        let profile = p.profiles.first { $0.id == step.agent }
        let folder = URL(fileURLWithPath: run.workingFolder ?? NSTemporaryDirectory())
        let fullPrompt = step.delegatedBy == nil ? handoffPrompt(threadId: threadId, run: run, stepId: stepId) : helperPrompt(run: run, step: step)
        var request = AgentRequest(
            systemPrompt: systemPrompt(p, step: step, profile: profile, canDelegate: delegation != nil),
            prompt: fullPrompt,
            cwd: folder,
            permission: p.permission,
            model: Orchestrator.model(for: step.agent, profile: profile, p),
            timeoutSeconds: p.stepTimeoutSeconds ?? 1800,
            delegation: delegation,
            effort: profile?.effort?.nilIfEmpty)

        // Follow-ups continue the agent's own session when nothing that matters changed; otherwise say why not.
        let resume = resumePlan(threadId: threadId, run: run, step: step, request: request)
        if let session = resume.session {
            request.resumeSession = session
            request.prompt = handoffPrompt(threadId: threadId, run: run, stepId: stepId, includeEarlierThread: false)
        }
        update(threadId, runId, stepId) { s in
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
                    self.emit(["type": "delta", "threadId": threadId, "runId": runId, "stepId": stepId, "index": index(), "text": delta])
                case .replaceText(let text):
                    live = text
                    self.emit(["type": "replace", "threadId": threadId, "runId": runId, "stepId": stepId, "index": index(), "text": text])
                case .tool(let label):
                    self.update(threadId, runId, stepId, save: false) { $0.tools.append(ToolEvent(kind: "tool", label: label, at: now())) }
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
            var result: AgentResult
            do {
                result = try await attempt(adapter, request)
            } catch let failure as ResumeFailed where !stopping.contains(runId) && skipping.contains(stepId) == false {
                // The saved session couldn't be continued (expired or deleted). Start fresh with the earlier result as context.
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
            update(threadId, runId, stepId) { step in
                step.files = changed.isEmpty ? nil : changed
                step.output = result.text.isEmpty ? live.trimmingCharacters(in: .whitespacesAndNewlines) : result.text
                step.status = "done"
                step.finishedAt = now()
                step.costUsd = result.costUsd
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
            failStep(threadId, runId, stepId, error.localizedDescription, partial: live)
            let after = await FolderSnapshot.take(folder)
            let changed = FolderSnapshot.changes(from: before, to: after)
            if !changed.isEmpty { update(threadId, runId, stepId) { $0.files = changed } }
            return false
        }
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
        let others = p.readyAgents.filter { $0 != parent.agent }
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

            var helper = Step(agent: agent, role: "Helper for \(parent.role)", instruction: String(task.prefix(4000)))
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
            case "done": return ["ok": true, "text": done.output.isEmpty ? "(\(AgentRegistry.displayName(agent)) finished with no text.)" : done.output]
            case "skipped": return ["ok": false, "error": "The user skipped this handoff. Carry on without it."]
            case "cancelled": return ["ok": false, "error": "The user stopped this handoff."]
            default: return ["ok": false, "error": "\(AgentRegistry.displayName(agent)) failed: \(done.error ?? "no details")"]
            }
        default:
            return ["ok": false, "error": "Unknown request."]
        }
    }

    private func finish(threadId: String, runId: String) {
        mutate(threadId, runId) { run in
            if self.stopping.contains(runId) {
                run.status = "cancelled"
                for i in run.steps.indices where run.steps[i].status == "pending" { run.steps[i].status = "cancelled" }
            } else if run.steps.contains(where: { $0.status == "failed" && $0.delegatedBy == nil }) || run.status == "failed" {
                run.status = "failed"
            } else if run.status == "running" {
                run.status = "done"
            } else if Orchestrator.liveStatuses.contains(run.status) {
                run.status = "cancelled"
            }
            run.finishedAt = now()
        }
        if let status = currentRun(threadId, runId)?.status {
            NotificationCenter.default.post(name: .relayRunFinished, object: nil, userInfo: ["status": status, "threadId": threadId])
        }
        stopping.remove(runId)
        runTasks.removeValue(forKey: runId)
        if let steps = currentRun(threadId, runId)?.steps { steps.forEach { adapters.removeValue(forKey: $0.id); skipping.remove($0.id) } }
        adapters.removeValue(forKey: "plan-\(runId)")
        delegateTokens = delegateTokens.filter { $0.value.runId != runId }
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
        adapters["plan-\(runId)"] = adapter

        let agents = p.readyAgents.map { id -> String in
            let strength = registry.about(id)
            return "- \(id): \(AgentRegistry.displayName(id)), \(strength)"
        }.joined(separator: "\n")
        let system = "You are the planner inside Relay, an app that splits a task across AI agents. You only plan; you never do the task. Reply with JSON only."
        let prompt = """
        Plan this \(p.mode) task as 1 to 5 steps. Each step is done by one agent, in order, and each agent sees the earlier steps' results.
        The user picked these agents to work as a team, so spread the work across them: give each part to the agent best suited to it, and use every agent that runs directly when the task has enough parts for them. If the task names an agent ("use Codex for…"), give that part to it. Prefer agents that run directly over desktop-app handoffs, which the user has to do by hand. End with a review or combine step by a different agent when the task is substantial.

        Agents available (use these exact ids):
        \(agents)

        Task:
        \(p.brief)

        Reply with only this JSON, no other text:
        {"steps":[{"agent":"<id>","role":"<short role, e.g. Researcher>","instruction":"<what this agent must do and hand back, 1-3 sentences>"}]}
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
            return PlanStep(agent: agent, role: String(role.prefix(40)), instruction: String(instruction.prefix(600)))
        }
        return steps.isEmpty ? nil : Array(steps)
    }

    // MARK: Prompts

    private func systemPrompt(_ p: StartRunParams, step: Step, profile: AgentProfile?, canDelegate: Bool = false) -> String {
        var parts = ["You are working inside Relay, a desktop app that coordinates several AI agents on one task. Your role in this run: \(step.role)."]
        if let custom = profile?.instructions?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty { parts.append(custom) }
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
        let skills = p.skillsPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        if !skills.isEmpty { parts.append("Follow these skills whenever they apply to your step:\n\(skills)") }
        return parts.joined(separator: "\n\n")
    }

    private func helperPrompt(run: Run, step: Step) -> String {
        let parent = run.steps.first { $0.id == step.delegatedBy }
        var out = "# Task from \(parent.map { AgentRegistry.displayName($0.agent) } ?? "another agent")\(parent.map { " (\($0.role))" } ?? "")\n\(step.instruction)\n"
        out += "\n# Background: what the user asked for overall\n\(run.brief)\n"
        if let project = run.projectPath { out += "\nThe user's project folder is the current working directory: \(project)\n" }
        return out
    }

    private func handoffPrompt(threadId: String, run: Run, stepId: String, includeEarlierThread: Bool = true) -> String {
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
            for (i, s) in earlier {
                out += "\n## \(s.delegatedBy == nil ? "Step" : "Helper step") \(i + 1) · \(s.role) (\(AgentRegistry.displayName(s.agent)))\n\(trim(s.output, budget))\n"
            }
        }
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

    /// True when the file sits inside a working folder Relay used for some run (checked against saved threads).
    func isInsideAWorkingFolder(_ url: URL) -> Bool {
        let path = url.path
        let workspace = store.root.appendingPathComponent("workspace").resolvingSymlinksInPath().path
        if path.hasPrefix(workspace + "/") { return true }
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
