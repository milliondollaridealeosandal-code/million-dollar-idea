import AppKit
import WebKit

struct BridgeError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// Connects the web UI to native code.
/// JS: `await relay.call("method", {...})` → Swift. Swift → JS: `relay.on(event => …)`.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    static let bootstrapJS = """
    (function () {
      const listeners = new Set();
      window.relay = {
        native: true,
        async call(method, params = {}) {
          const raw = await window.webkit.messageHandlers.relay.postMessage(JSON.stringify({ method, params }));
          return raw == null ? null : JSON.parse(raw);
        },
        on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        _emit(event) { listeners.forEach(fn => { try { fn(event); } catch (e) { console.error(e); } }); }
      };
    })();
    """

    static let testMode = ProcessInfo.processInfo.environment["RELAY_AUTOTEST"] != nil
    static func testLog(_ line: String) {
        guard let path = ProcessInfo.processInfo.environment["RELAY_AUTOTEST_LOG"] else { return }
        let data = (line + "\n").data(using: .utf8)!
        if let handle = FileHandle(forWritingAtPath: path) { handle.seekToEndOfFile(); handle.write(data); try? handle.close() }
        else { FileManager.default.createFile(atPath: path, contents: data) }
    }

    weak var webView: WKWebView?
    let store = Store()
    let registry = AgentRegistry()
    private let systemMetrics = SystemMetrics()
    lazy var orchestrator = Orchestrator(store: store, registry: registry) { [weak self] event in self?.emit(event) }
    lazy var setup = AgentSetup(store: store, registry: registry)
    lazy var uploads = Uploads(root: store.root)
    @MainActor lazy var voice = VoiceEngine { [weak self] event in self?.emit(event) }
    /// Self-test: voice mode never opens the real microphone; the test feeds speech events with testVoiceEvent.
    static let fakeVoice = testMode && ProcessInfo.processInfo.environment["RELAY_TEST_VOICE"] == "fake"
    var fakeListening = false           // self-test: whether the stand-in microphone is "open"
    var fakeOnDevice = true             // self-test: pretend this Mac has (or lacks) on-device speech
    @MainActor let cooper = CooperSession()
    lazy var cooperNotes = CooperNotes(root: store.root)

    /// First name for greetings, from the Mac account.
    static var firstName: String {
        let full = NSFullUserName().trimmingCharacters(in: .whitespaces)
        return full.split(separator: " ").first.map(String.init) ?? NSUserName()
    }

    private let delegationServer = DelegationServer()
    private lazy var buildLoops: BuildLoops = MainActor.assumeIsolated { BuildLoops(dataRoot: store.root) }

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        CustomAgents.shared = CustomAgents(file: store.root.appendingPathComponent("agents.json"))
        ConnectionChecks.shared = ConnectionChecks(file: store.root.appendingPathComponent("connections.json"))
        // Loopback server for agent-to-agent handoffs (Claude Code or Codex calling Relay's delegate tool).
        delegationServer.handler = { [weak self] request in
            guard let self else { return ["ok": false, "error": "Relay is closing."] }
            if request["op"] as? String == "build" { return await self.buildLoops.handleTool(request) }
            return await self.orchestrator.handleDelegation(request)
        }
        delegationServer.start()
        orchestrator.delegationPort = delegationServer.port
        MainActor.assumeIsolated {
            buildLoops.delegationPort = delegationServer.port
            buildLoops.registry = registry
            buildLoops.emit = { [weak self] event in self?.emit(event) }
        }
        watchRunsForPreviews()
        orchestrator.uploads = uploads
    }

    // MARK: Preview

    private var previews: [String: [PreviewController]] = [:]   // threadId → open preview windows

    /// Opens a website from this task's folder (or a local dev server) in its own window, with comment mode.
    @MainActor
    func openPreview(threadId: String, path: String?, url: String?) throws {
        let shots = store.root.appendingPathComponent("previews/\(threadId)", isDirectory: true)
        guard let thread = orchestrator.thread(threadId) else { throw BridgeError("That task no longer exists.") }
        let file: URL?, web: URL?, folder: URL
        if let path, !path.isEmpty {
            let chosen = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
            guard ["html", "htm"].contains(chosen.pathExtension.lowercased()), FileManager.default.fileExists(atPath: chosen.path) else { throw BridgeError("Relay can preview .html files. That file isn't one, or it's gone.") }
            guard let root = orchestrator.workingFolder(of: threadId, containing: chosen) else { throw BridgeError("Relay only previews files inside this task's working folder.") }
            file = chosen; web = nil; folder = root
        } else if let raw = url, let chosen = URL(string: raw), ["http", "https"].contains(chosen.scheme ?? ""),
                  ["localhost", "127.0.0.1", "::1", "[::1]"].contains(chosen.host ?? ""), chosen.user == nil, chosen.password == nil,
                  let path = thread.runs.last?.workingFolder {
            file = nil; web = chosen; folder = URL(fileURLWithPath: Orchestrator.canonical(path))
        } else { throw BridgeError("Give a page from this task, or a local address like http://localhost:3000 with a recorded source folder.") }
        let target = file?.path ?? web!.absoluteString
        let originalPermission = thread.runs.last(where: { $0.workingFolder.map(Orchestrator.canonical) == folder.path })?.permission ?? "read"
        let controller = PreviewController(threadId: threadId, file: file, readAccess: file == nil ? nil : folder, url: web, workingFolder: folder.path, shotsDir: shots,
            onComment: { [weak self] comment in guard let self else { throw BridgeError("Relay closed.") }; try self.orchestrator.addComment(threadId, comment) },
            onUpdate: { [weak self] id, note in guard let self else { throw BridgeError("Relay closed.") }; try self.orchestrator.updateComment(threadId, id, note: note) },
            onDelete: { [weak self] id in guard let self else { throw BridgeError("Relay closed.") }; try self.orchestrator.deleteComment(threadId, id) },
            onState: { [weak self] in
                guard let self else { throw BridgeError("Relay closed.") }
                let agents = await self.registry.freshStatuses().filter { $0.ready && $0.canRun && AgentRegistry.capabilities($0.id).contains("files") }
                // Read the queue after the async detection, so completion cannot be overwritten by an old Applying snapshot.
                guard let task = self.orchestrator.thread(threadId) else { throw BridgeError("That task no longer exists.") }
                var choices = agents.map { PreviewAgentChoice(id: $0.id, name: $0.name) }
                if await LocalBuild.proposers(registry: self.registry).contains(where: { $0.ready }) {
                    choices.insert(PreviewAgentChoice(id: "local-build", name: "Local Build (checked edits + tests)"), at: 0)
                }
                return PreviewEditorState(comments: task.comments ?? [], agents: choices, permission: originalPermission)
            },
            onApply: { [weak self] ids, agent, permission in
                guard let self else { throw BridgeError("Relay closed.") }
                return try await self.applyPreviewChanges(threadId: threadId, ids: ids, agent: agent, permission: permission, expectedTarget: target, expectedFolder: folder.path)
            }, onStop: { [weak self] id in self?.orchestrator.stop(runId: id) }, onClose: {})
        previews[threadId, default: []].append(controller)
        controller.show()
    }

    /// Runs are pinned to the preview's own task and source folder. No composer globals are consulted.
    @MainActor
    func applyPreviewChanges(threadId: String, ids: [String], agent: String, permission: String, expectedTarget: String? = nil, expectedFolder: String? = nil) async throws -> String {
        try PreviewChanges.requireWritable(permission)
        let context = try orchestrator.previewChangesContext(threadId, ids: ids)
        if let expectedTarget, context.target != expectedTarget { throw BridgeError("Those requests belong to another preview.") }
        if let expectedFolder, context.folder != Orchestrator.canonical(expectedFolder) { throw BridgeError("The preview's pinned folder changed. Reopen it before applying.") }
        guard let recorded = orchestrator.thread(threadId)?.runs.last(where: { $0.workingFolder.map(Orchestrator.canonical) == context.folder }) else { throw BridgeError("The source folder is no longer recorded in this task.") }
        if agent == "local-build" {
            // Same pinned task and folder; a proposer returns typed edits and Relay applies them (LocalBuild.swift).
            let choices = await LocalBuild.proposers(registry: registry)
            guard let proposer = choices.first(where: { $0.ready && $0.id == "claude" }) ?? choices.first(where: { $0.ready }) else { throw BridgeError("Connect Codex with ChatGPT or Claude Code with an eligible Claude account to use Local Build.") }
            let latest = try orchestrator.previewChangesContext(threadId, ids: ids)
            guard latest.target == context.target, latest.folder == context.folder else { throw BridgeError("The selected requests changed. Refresh the queue.") }
            let picked = (orchestrator.thread(threadId)?.comments ?? []).filter { ids.contains($0.id) }
            let request = picked.map(\.note).joined(separator: "\n")
            let hint = picked.count == 1 ? picked[0].element : nil
            var config = StartRunParams.empty
            config.threadId = threadId; config.mode = "code"; config.brief = request; config.projectPath = context.folder
            config.permission = permission; config.planner = "none"; config.readyAgents = ["local-build"]
            config.localBuild = LocalBuildConfig(request: request, proposer: proposer.id, test: LocalBuild.detectTest(URL(fileURLWithPath: context.folder)), hint: hint)
            return try orchestrator.start(config, previewCommentIDs: ids)["runId"] as! String
        }
        let statuses = await registry.freshStatuses()
        guard let choice = statuses.first(where: { $0.id == agent }), choice.ready, choice.canRun, AgentRegistry.capabilities(agent).contains("files") else { throw BridgeError("Choose a connected coding agent that can edit local files.") }
        // Re-resolve after the async status check, before atomically reserving requests in start().
        let latest = try orchestrator.previewChangesContext(threadId, ids: ids)
        guard latest.target == context.target, latest.folder == context.folder else { throw BridgeError("The selected requests changed. Refresh the queue.") }
        let request = try orchestrator.commentsBrief(threadId, ids)
        var config = recorded.config ?? .empty
        config.threadId = threadId; config.mode = "code"; config.brief = request.brief
        config.projectPath = context.folder; config.permission = permission; config.reviewPlan = false; config.planner = "none"
        config.readyAgents = [agent]; config.profiles = config.profiles.filter { $0.id == agent }
        config.workflow = nil; config.fallbackPlan = [PlanStep(agent: agent, role: "Preview editor", instruction: "Apply each numbered preview request to the existing source files. Verify the changed page and report any request you could not complete.", needs: ["files"])]
        config.allowDelegation = false; config.handoffVia = nil; config.uploads = nil; config.attachments = request.attachments
        let shotsRoot = Orchestrator.canonical(store.root.appendingPathComponent("previews/\(threadId)").path)
        guard request.attachments.allSatisfy({ Orchestrator.canonical($0).hasPrefix(shotsRoot + "/") && FileManager.default.fileExists(atPath: $0) }) else { throw BridgeError("A preview screenshot is outside this task's screenshot folder.") }
        try RunValidation.check(config, statuses: statuses)
        let result = try orchestrator.start(config, previewCommentIDs: ids)
        return result["runId"] as! String
    }

    /// Local Build from the main window: one request, one chosen folder, a proposer and a trusted test preset.
    @MainActor
    func localBuildRun(_ p: [String: Any]) async throws -> [String: Any] {
        guard let request = (p["request"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !request.isEmpty, request.count <= 4000 else { throw BridgeError("Describe the change (up to 4,000 characters).") }
        guard let raw = p["folder"] as? String, !raw.isEmpty else { throw BridgeError("Choose the project folder Local Build may edit.") }
        let folder = Orchestrator.canonical(raw)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: folder, isDirectory: &isDir), isDir.boolValue else { throw BridgeError("That folder doesn't exist.") }
        let home = Orchestrator.canonical(FileManager.default.homeDirectoryForCurrentUser.path)
        guard folder != "/", folder != home, folder.split(separator: "/").count >= 2 else { throw BridgeError("Choose a project folder, not your whole disk or home folder.") }
        let proposer = p["proposer"] as? String ?? "claude"
        guard let choice = await LocalBuild.proposers(registry: registry).first(where: { $0.id == proposer }), choice.ready else { throw BridgeError("That proposer isn't available: Connect Codex with ChatGPT or Claude Code with an eligible Claude account to use Local Build.") }
        let test = p["test"] as? String ?? LocalBuild.detectTest(URL(fileURLWithPath: folder))
        guard LocalBuild.presets.contains(where: { $0.id == test }) else { throw BridgeError("Pick one of the listed test commands.") }
        var config = StartRunParams.empty
        config.threadId = p["threadId"] as? String; config.mode = "code"; config.brief = request; config.projectPath = folder
        config.permission = "edit"; config.planner = "none"; config.readyAgents = ["local-build"]
        config.localBuild = LocalBuildConfig(request: request, proposer: proposer, test: test, hint: p["hint"] as? String,
                                             testTimeoutSeconds: p["testTimeoutSeconds"] as? Double,
                                             testPlan: Bridge.testMode ? p["testPlan"] as? String : nil)
        return try orchestrator.start(config)
    }

    /// Ends a Cooper call: microphone off, speech stopped, nothing pending.
    @MainActor
    func endCooper() {
        cooper.pending = nil
        if Bridge.fakeVoice { fakeListening = false; emit(["type": "voice", "event": "state", "state": "idle"]) }
        else { voice.shutdown() }
    }

    /// What Cooper may read: the open task and runs in progress (titles and statuses only).
    @MainActor
    func cooperContext(_ threadId: String?) -> CooperContext {
        var ctx = CooperContext()
        if let id = threadId, let t = orchestrator.thread(id) {
            ctx.title = t.title
            if let run = t.runs.last { ctx.status = run.status; ctx.steps = run.steps.filter { $0.delegatedBy == nil }.map { ($0.role, $0.agent, $0.status) } }
        }
        let summaries = store.listThreadSummaries().sorted { $0.updatedAt > $1.updatedAt }
        ctx.recent = summaries.prefix(3).map { ($0.title, $0.status) }
        for s in summaries where Orchestrator.liveStatuses.contains(s.status) {
            if let run = orchestrator.thread(s.id)?.runs.last, Orchestrator.liveStatuses.contains(run.status) { ctx.running.append((s.title, run.id)) }
        }
        return ctx
    }

    func watchRunsForPreviews() {
        NotificationCenter.default.addObserver(forName: .relayRunFinished, object: nil, queue: .main) { [weak self] note in
            guard let threadId = note.userInfo?["threadId"] as? String else { return }
            MainActor.assumeIsolated {
                guard let self, let runId = note.userInfo?["runId"] as? String,
                      let run = self.orchestrator.thread(threadId)?.runs.first(where: { $0.id == runId }) else { return }
                self.previews[threadId] = self.previews[threadId]?.filter { $0.window.isVisible }
                self.previews[threadId]?.forEach { $0.runFinished(run) }
            }
        }
    }

    // MARK: Accounts

    private var watching: [String: Task<Void, Never>] = [:]

    /// The provider accounts Relay works through, and whether each is connected.
    @MainActor
    func accountsPayload() async throws -> [[String: Any]] {
        let statuses = await registry.detectAll()
        return AccountWatch.providers.map { provider in
            let a = statuses.first { $0.id == provider.agent }
            var row: [String: Any] = ["id": provider.agent, "provider": provider.provider, "account": provider.account,
                                      "name": a?.name ?? AgentRegistry.displayName(provider.agent), "via": provider.via,
                                      "installed": a?.installed ?? false, "connected": a.map { $0.ready && !$0.id.hasPrefix("handoff:") } ?? false,
                                      "kind": provider.agent.hasPrefix("handoff:") ? "app" : "cli", "watching": watching[provider.agent] != nil]
            if let who = a?.account { row["signedInAs"] = who }
            if let state = a?.authState { row["authState"] = state }
            if let method = a?.authMethod { row["authMethod"] = method }
            if let at = a?.checkedAt { row["checkedAt"] = at }
            if let h = a?.handoff { row["handoff"] = h }
            if let note = a?.handoffNote { row["handoffNote"] = note }
            if let a, let action = setup.action(for: a) { row["action"] = action.kind; row["actionLabel"] = action.label }
            else if provider.agent.hasPrefix("handoff:"), a?.installed == true { row["action"] = "open"; row["actionLabel"] = "Open to sign in" }
            return row
        }
    }

    /// After a sign-in or install starts, checks every few seconds until the account is connected (up to 10 minutes).
    @MainActor
    private func watchAccount(_ id: String) {
        watching[id]?.cancel()
        watching[id] = Task { @MainActor [weak self] in
            var last: String?
            for _ in 0..<200 {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard let self, !Task.isCancelled else { return }
                guard let status = await self.registry.detectAll().first(where: { $0.id == id }) else { break }
                let key = "\(status.installed)-\(status.ready)"
                if key != last {
                    last = key
                    if let rows = try? await self.accountsPayload() { self.emit(["type": "accounts", "accounts": rows]) }
                }
                if status.ready {
                    self.emit(["type": "accountConnected", "id": id, "name": status.name, "account": status.account ?? ""])
                    break
                }
            }
            self?.watching.removeValue(forKey: id)
            if let self, let rows = try? await self.accountsPayload() { self.emit(["type": "accounts", "accounts": rows]) }
        }
    }

    func emit(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            if event["type"] as? String == "thread", let task = event["thread"] as? [String: Any], let id = task["id"] as? String {
                MainActor.assumeIsolated { self?.previews[id]?.forEach { $0.refresh() } }
            }
            self?.webView?.evaluateJavaScript("window.relay && window.relay._emit(\(json))", completionHandler: nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? String,
              let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let method = object["method"] as? String else {
            replyHandler(nil, "Malformed request.")
            return
        }
        let params = object["params"] as? [String: Any] ?? [:]
        Task { @MainActor in
            do {
                let result = try await self.dispatch(method, params)
                replyHandler(Bridge.encode(result), nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    static func encode(_ value: Any?) -> String? {
        guard let value = value else { return nil }
        if let encodable = value as? EncodableBox { return encodable.json() }
        if JSONSerialization.isValidJSONObject(value), let data = try? JSONSerialization.data(withJSONObject: value) {
            return String(data: data, encoding: .utf8)
        }
        if let string = value as? String, let data = try? JSONSerialization.data(withJSONObject: [string]) {
            return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
        }
        if let bool = value as? Bool { return bool ? "true" : "false" }
        return nil
    }

    static func decode<T: Decodable>(_ type: T.Type, _ params: [String: Any]) throws -> T {
        let data = try JSONSerialization.data(withJSONObject: params)
        do { return try JSONDecoder().decode(T.self, from: data) }
        catch { throw BridgeError("Relay couldn't read that request (\(error.localizedDescription)).") }
    }

    @MainActor
    private func dispatch(_ method: String, _ p: [String: Any]) async throws -> Any? {
        switch method {
        case "appInfo":
            return ["version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0",
                    "dataFolder": store.root.path,
                    "userName": Bridge.firstName,
                    "workspaceFolder": store.root.appendingPathComponent("workspace", isDirectory: true).path]
        case "systemMetrics":
            let candidate = p["path"] as? String ?? store.root.path
            return systemMetrics.sample(path: FileManager.default.fileExists(atPath: candidate) ? candidate : store.root.path)
        case "getState":
            return store.readText("state.json")
        case "saveState":
            guard let state = p["state"] else { throw BridgeError("Nothing to save.") }
            let data = try JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted])
            try store.write("state.json", data)
            return true
        case "detectAgents":
            let list = await registry.detectAll().map { status -> AgentStatus in
                var s = status
                if let action = setup.action(for: status) { s.setupAction = action.kind; s.setupLabel = action.label }
                return s
            }
            return EncodableBox(list)
        case "saveCustomAgent":
            guard let raw = p["agent"] as? [String: Any] else { throw BridgeError("Missing agent.") }
            var fields = raw
            fields["id"] = raw["id"] as? String ?? ""
            fields["about"] = raw["about"] as? String ?? ""
            let agent = try Bridge.decode(CustomAgent.self, fields)
            return EncodableBox(try CustomAgents.shared.save(agent))
        case "deleteCustomAgent":
            guard let id = p["id"] as? String, CustomAgents.shared.find(id) != nil else { throw BridgeError("That agent no longer exists.") }
            try CustomAgents.shared.delete(id)
            return true
        case "setupAgent":
            guard let id = p["id"] as? String else { throw BridgeError("Missing agent.") }
            return ["message": try await setup.perform(id)]
        case "accounts":
            return try await accountsPayload()
        case "installRecommended":
            let result = try await setup.installRecommended()
            result.ids.forEach { watchAccount($0) }
            return ["message": result.message, "installing": result.ids]
        case "connectAccount":
            guard let id = p["id"] as? String, AccountWatch.providers.contains(where: { $0.agent == id }) else { throw BridgeError("Relay can't connect that account.") }
            if let s = await registry.detectAll().first(where: { $0.id == id }), HandoffPolicy.blocked(s) {
                throw BridgeError("Automatic handoff unavailable for \(s.name). \(s.handoffNote ?? "")")
            }
            if id.hasPrefix("handoff:") {
                try registry.openApp(id)
                return ["message": "Opened \(AgentRegistry.displayName(id)). Sign in there; Relay hands it work through copy and paste."]
            }
            let message = try await setup.perform(id)
            watchAccount(id)
            return ["message": message]
        case "testAgent":
            guard let id = p["id"] as? String else { throw BridgeError("Missing agent.") }
            return try await setup.test(id)
        case "pickFolder":
            return pickFolder()
        case "listThreads":
            return EncodableBox(store.listThreadSummaries())
        case "getThread":
            guard let id = p["id"] as? String, let thread = orchestrator.thread(id) else { throw BridgeError("That thread no longer exists.") }
            return EncodableBox(thread)
        case "deleteThread":
            guard let id = p["id"] as? String else { throw BridgeError("Missing thread.") }
            orchestrator.stopThread(id)
            store.deleteThread(id)
            return true
        case "renameThread":
            guard let id = p["id"] as? String, let title = p["title"] as? String else { throw BridgeError("Missing title.") }
            orchestrator.renameThread(id, title: title)
            return true
        case "startRun":
            let params = try Bridge.decode(StartRunParams.self, p)
            try RunValidation.check(params, statuses: await registry.freshStatuses())
            // Attachments can only be Relay's own preview screenshots.
            let previews = Orchestrator.canonical(store.root.appendingPathComponent("previews").path)
            for file in params.attachments ?? [] where !Orchestrator.canonical(file).hasPrefix(previews + "/") || !FileManager.default.fileExists(atPath: file) {
                throw BridgeError("Relay only attaches its own preview screenshots.")
            }
            return try orchestrator.start(params)
        case "approvePlan":
            guard let runId = p["runId"] as? String else { throw BridgeError("Missing run.") }
            let steps = try Bridge.decode(PlanApproval.self, p).steps
            // Re-check sign-in and access for the agents the edited plan actually uses.
            var config = try orchestrator.awaitingConfig(runId)
            config.readyAgents = Array(Set(steps.map(\.agent)).intersection(config.readyAgents))
            try RunValidation.check(config, statuses: await registry.freshStatuses())
            try orchestrator.approvePlan(runId: runId, steps: steps)
            return true
        case "stopRun":
            guard let runId = p["runId"] as? String else { throw BridgeError("Missing run.") }
            orchestrator.stop(runId: runId)
            return true
        case "retryStep", "skipStep":
            guard let threadId = p["threadId"] as? String, let runId = p["runId"] as? String, let index = p["index"] as? Int else { throw BridgeError("Missing step.") }
            if method == "retryStep" { try orchestrator.retry(threadId: threadId, runId: runId, from: index) }
            else { try orchestrator.skip(runId: runId, index: index) }
            return true
        case "completeHandoff":
            guard let runId = p["runId"] as? String, let index = p["index"] as? Int else { throw BridgeError("Missing step.") }
            try orchestrator.completeHandoff(runId: runId, index: index, text: p["text"] as? String ?? "")
            return true
        case "copyText":
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(p["text"] as? String ?? "", forType: .string)
            return true
        case "openApp":
            guard let appId = p["appId"] as? String else { throw BridgeError("Missing app.") }
            try registry.openApp(appId)
            return true
        case "revealPath":
            guard let path = p["path"] as? String, path.hasPrefix("/") else { throw BridgeError("Missing path.") }
            let url = URL(fileURLWithPath: path)
            guard FileManager.default.fileExists(atPath: url.path) else { throw BridgeError("That file isn't there any more.") }
            NSWorkspace.shared.activateFileViewerSelecting([url])
            return true
        case "openPath":
            // Opens a file a step produced, with the user's default app (never inside Relay). Only files inside a run's working folder.
            guard let path = p["path"] as? String, path.hasPrefix("/") else { throw BridgeError("Missing path.") }
            let url = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
            guard FileManager.default.fileExists(atPath: url.path) else { throw BridgeError("That file isn't there any more.") }
            guard orchestrator.isInsideAWorkingFolder(url) else { throw BridgeError("Relay only opens files inside a task's working folder.") }
            if ["app", "command", "sh", "zsh", "bash", "tool", "pkg", "dmg", "terminal", "workflow", "scpt", "applescript"].contains(url.pathExtension.lowercased()) || FileManager.default.isExecutableFile(atPath: url.path) && url.pathExtension.isEmpty {
                NSWorkspace.shared.activateFileViewerSelecting([url])
                return ["revealed": true]
            }
            NSWorkspace.shared.open(url)
            return ["opened": true]
        case "openDataFolder":
            NSWorkspace.shared.open(store.root)
            return true
        case "openURL":
            guard let raw = p["url"] as? String, let url = URL(string: raw), ["https", "http"].contains(url.scheme ?? "") else { throw BridgeError("That link can't be opened.") }
            NSWorkspace.shared.open(url)
            return true
        case "deleteAllData":
            setup.cancelTests()
            buildLoops.deleteAll()
            await orchestrator.deleteAll { self.store.deleteEverything() }
            Keychain.delete(ManusAPI.keychainAccount)
            CustomAgents.shared.deleteAll()
            ConnectionChecks.shared.clear()
            return true
        case "storageHealth":
            var health = store.storageHealth()
            health["unsaved"] = orchestrator.unsaved
            return health
        case "retrySave":
            guard let id = p["threadId"] as? String else { throw BridgeError("Missing task.") }
            try orchestrator.retrySave(id)
            return true
        case "copyThreadJSON":
            guard let id = p["threadId"] as? String, let thread = orchestrator.thread(id),
                  let data = try? JSONEncoder().encode(thread), let json = String(data: data, encoding: .utf8) else { throw BridgeError("That task can't be copied.") }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(json, forType: .string)
            return true
        case "testLog" where Bridge.testMode:
            Bridge.testLog(p["line"] as? String ?? "")
            return true
        case "testPrecancel" where Bridge.testMode:
            // R02: a runner stopped before launch must never start its child.
            let marker = "/tmp/relay-test/precancel-marker"
            try? FileManager.default.removeItem(atPath: marker)
            let runner = ProcessRunner()
            runner.cancel()
            var threw = false
            do { _ = try await runner.run("/bin/sh", ["-c", "touch '\(marker)'"], cwd: URL(fileURLWithPath: "/tmp"), stdin: nil, timeout: 5) { _ in } }
            catch { threw = error is CancelledByUser }
            try? await Task.sleep(nanoseconds: 500_000_000)
            return ["launched": FileManager.default.fileExists(atPath: marker), "cancelledError": threw]
        case "testPipes" where Bridge.testMode:
            // R09: big input and output both ways, a child that never reads, and a grandchild holding the pipe open.
            func timed(_ args: [String], stdin: String?, timeout: Double) async -> [String: Any] {
                let runner = ProcessRunner(); var last = ""
                let start = Date()
                let outcome = try? await runner.run(args[0], Array(args.dropFirst()), cwd: URL(fileURLWithPath: "/tmp"), stdin: stdin, timeout: timeout) { last = $0 }
                return ["seconds": Date().timeIntervalSince(start), "timedOut": runner.timedOut, "last": String(last.suffix(40)), "status": Int(outcome?.status ?? -1)]
            }
            let mib = String(repeating: "y", count: 1_048_576)
            let both = await timed(["/usr/bin/python3", "-c", "import sys; sys.stdout.write('x'*1048576+'\\n'); sys.stdout.flush(); print(len(sys.stdin.read()))"], stdin: mib, timeout: 10)
            let noRead = await timed(["/usr/bin/python3", "-c", "import time; time.sleep(30)"], stdin: mib, timeout: 1)
            let holder = await timed(["/bin/sh", "-c", "(sleep 30 &); echo hi"], stdin: nil, timeout: 20)
            return ["both": both, "noRead": noRead, "holder": holder]
        case "testBreakStorage" where Bridge.testMode:
            // R06: make the history folder unwritable by putting a file where it should be.
            let dir = store.root.appendingPathComponent("threads"), bak = store.root.appendingPathComponent("threads.bak")
            try FileManager.default.moveItem(at: dir, to: bak)
            FileManager.default.createFile(atPath: dir.path, contents: Data("not a folder".utf8))
            return true
        case "testFixStorage" where Bridge.testMode:
            let dir = store.root.appendingPathComponent("threads"), bak = store.root.appendingPathComponent("threads.bak")
            try? FileManager.default.removeItem(at: dir)
            try FileManager.default.moveItem(at: bak, to: dir)
            return true
        case "optimizerChoices":
            return EncodableBox(await PromptOptimizer.choices(registry: registry))
        case "optimizePrompt":
            guard let prompt = p["prompt"] as? String, let optimizer = p["optimizer"] as? String else { throw BridgeError("Missing prompt or optimizer.") }
            return EncodableBox(try await PromptOptimizer.optimize(prompt: prompt, optimizer: optimizer, model: p["model"] as? String, registry: registry))
        case "connectManus":
            // Relay doesn't set up API keys for handoffs. Manus only offers keys, so nothing is accepted or stored here.
            throw BridgeError("Automatic handoff unavailable for Manus: it only offers API-key access, and Relay doesn't set up API keys. Use the Manus app by hand.")
        case "disconnectManus":
            Keychain.delete(ManusAPI.keychainAccount)
            ConnectionChecks.shared.setMeta("manus", [:])
            return true
        case "voiceStatus":
            if Bridge.fakeVoice { return ["available": true, "micPermission": "granted", "speechPermission": "granted", "onDevice": true, "listening": false, "speaking": false, "locale": "en_US"] }
            return voice.status(locale: p["locale"] as? String)
        case "voiceStart":
            if Bridge.fakeVoice { fakeListening = true; emit(["type": "voice", "event": "state", "state": "listening", "onDevice": true]); return true }
            try await voice.start(locale: p["locale"] as? String)
            return true
        case "voiceStop":
            if Bridge.fakeVoice { fakeListening = false; emit(["type": "voice", "event": "state", "state": "idle"]); return true }
            voice.stop()
            return true
        case "voiceSpeak":
            guard let text = p["text"] as? String else { throw BridgeError("Nothing to say.") }
            if Bridge.fakeVoice {
                Bridge.testLog("VOICE SPEAK: \(VoiceEngine.speakable(text).prefix(200))")
                emit(["type": "voice", "event": "state", "state": "speaking"])
                for (k, hz) in [180.0, 220, 160, 240, 0].enumerated() {   // a short fake reply that rises and falls
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.08 * Double(k)) { [weak self] in
                        self?.emit(VoiceEngine.levelEvent(level: hz > 0 ? 0.7 : 0, pitch: Float(hz), source: "assistant"))
                    }
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.emit(["type": "voice", "event": "state", "state": "idle", "spoke": true]) }
                return true
            }
            try voice.speak(text, locale: p["locale"] as? String)
            return true
        case "voiceStopSpeaking":
            if Bridge.fakeVoice { emit(["type": "voice", "event": "state", "state": "idle"]); return true }
            voice.stopSpeaking()
            return true
        case "cooperStatus":
            let speech: [String: Any] = Bridge.fakeVoice ? ["onDevice": fakeOnDevice, "available": true] : voice.status(locale: p["locale"] as? String)
            let eligible = CooperSession.eligible(await registry.freshStatuses())
            return ["mode": cooper.mode, "agent": cooper.agent ?? "", "agents": eligible.map { ["id": $0.id, "name": $0.name, "account": $0.authMethod ?? ""] },
                    "onDevice": speech["onDevice"] as? Bool ?? false, "speechAvailable": speech["available"] as? Bool ?? false,
                    "notes": cooperNotes.all().count, "listening": Bridge.fakeVoice ? fakeListening : voice.listening]
        case "cooperSettings":
            if let mode = p["mode"] as? String { guard ["offline", "online"].contains(mode) else { throw BridgeError("Unknown Cooper mode.") }; cooper.mode = mode }
            if let agent = p["agent"] as? String {
                let eligible = agent.isEmpty ? [] : CooperSession.eligible(await registry.freshStatuses())
                guard agent.isEmpty || eligible.contains(where: { $0.id == agent }) else { throw BridgeError("Pick a connected AI signed in with a subscription or ChatGPT.") }
                cooper.agent = agent.isEmpty ? nil : agent
            }
            cooper.pending = nil
            return ["mode": cooper.mode, "agent": cooper.agent ?? ""]
        case "cooperStart":
            // Opt-in only: called when the user presses Cooper's mic button or shortcut. Offline never uses network speech.
            let offline = cooper.mode == "offline"
            if Bridge.fakeVoice {
                if offline && !fakeOnDevice { throw BridgeError("On-device speech recognition isn't available on this Mac, so offline Cooper won't listen. (It never falls back to network speech.)") }
                fakeListening = true
                emit(["type": "voice", "event": "state", "state": "listening", "onDevice": fakeOnDevice, "cooper": true]); return true
            }
            try await voice.start(locale: p["locale"] as? String, requireOnDevice: offline)
            return true
        case "cooperHandle":
            guard let text = (p["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty, text.count <= 2000 else { throw BridgeError("Nothing was heard.") }
            let statuses = cooper.mode == "online" ? await registry.freshStatuses() : []
            let reply = cooper.handle(text, context: cooperContext(p["threadId"] as? String), notes: cooperNotes, statuses: statuses,
                startHandoff: { [unowned self] question, agent in
                    var config = StartRunParams.empty
                    config.threadId = self.cooper.threadId; config.mode = "research"; config.brief = CooperSession.handoffBrief(question)
                    config.permission = "read"; config.planner = "none"; config.readyAgents = [agent]
                    config.fallbackPlan = [PlanStep(agent: agent, role: "Cooper's helper", instruction: "Answer the question briefly.")]
                    config.allowDelegation = false
                    try RunValidation.check(config, statuses: statuses)
                    let r = try self.orchestrator.start(config)
                    return (r["threadId"] as! String, r["runId"] as! String)
                }, stopRun: { [weak self] id in self?.orchestrator.stop(runId: id) })
            if reply.kind == "end" { endCooper() }
            return EncodableBox(reply)
        case "cooperAwait":
            guard let threadId = p["threadId"] as? String, let runId = p["runId"] as? String else { throw BridgeError("Missing run.") }
            for _ in 0..<2400 {
                if let run = orchestrator.thread(threadId)?.runs.first(where: { $0.id == runId }), !Orchestrator.liveStatuses.contains(run.status) {
                    let output = run.steps.last(where: { $0.status == "done" })?.output ?? ""
                    let say = run.status == "done" && !output.isEmpty ? VoiceEngine.speakable(output) : "\(AgentRegistry.displayName(run.steps.first?.agent ?? "The AI")) didn't answer: \(run.error ?? run.status)."
                    return ["say": say, "status": run.status]
                }
                try await Task.sleep(nanoseconds: 250_000_000)
            }
            return ["say": "That's taking too long. The answer will be in Relay's task list.", "status": "running"]
        case "cooperEnd":
            endCooper()
            return true
        case "cooperNotes":
            return EncodableBox(cooperNotes.all())
        case "cooperNoteAdd":
            return EncodableBox(try cooperNotes.add(kind: p["kind"] as? String ?? "note", text: p["text"] as? String ?? ""))
        case "cooperNoteUpdate":
            guard let id = p["id"] as? String else { throw BridgeError("Missing note.") }
            try cooperNotes.update(id: id, text: p["text"] as? String ?? ""); return true
        case "cooperNoteDelete":
            guard let id = p["id"] as? String else { throw BridgeError("Missing note.") }
            try cooperNotes.delete(id: id); return true
        case "testVoiceState" where Bridge.testMode:
            return ["listening": Bridge.fakeVoice ? fakeListening : voice.listening, "speaking": voice.isSpeaking]
        case "testWindowSize" where Bridge.testMode:
            // Screenshot tour: a fixed window size so every page is captured at the same dimensions.
            guard let w = p["width"] as? Double, let h = p["height"] as? Double, let window = webView?.window else { throw BridgeError("Missing size.") }
            let screen = window.screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: w, height: h)
            window.setFrame(NSRect(x: screen.midX - w / 2, y: screen.midY - h / 2, width: w, height: h), display: true)
            return true
        case "testActivate" where Bridge.testMode:
            // Animation-frame checks need the test window visible, not occluded by other apps.
            NSApp.activate(ignoringOtherApps: true)
            webView?.window?.makeKeyAndOrderFront(nil)
            webView?.window?.orderFrontRegardless()
            return true
        case "testCooperOnDevice" where Bridge.testMode:
            fakeOnDevice = p["value"] as? Bool ?? true; return true
        case "voiceOpenSettings":
            VoiceEngine.openSettings(p["pane"] as? String ?? "microphone")
            return true
        case "testVoiceEvent" where Bridge.testMode:
            var event: [String: Any] = ["type": "voice"]
            for key in ["event", "text", "state", "message"] { if let v = p[key] as? String { event[key] = v } }
            if let level = p["level"] as? Double { event["level"] = level }
            emit(event)
            return true
        case "testPitch" where Bridge.testMode:
            // A pure tone through the real pitch detector.
            let hz = p["hz"] as? Double ?? 200, rate = 48_000.0
            let samples = (0..<2048).map { Float(sin(2 * Double.pi * hz * Double($0) / rate)) * 0.5 }
            return ["hz": Double(VoiceEngine.pitch(samples: samples, rate: Float(rate)))]
        case "testSpeakable" where Bridge.testMode:
            return VoiceEngine.speakable(p["text"] as? String ?? "")
        case "pickFiles":
            // The native file picker: the page never sees file paths it wasn't given.
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = true
            panel.canChooseDirectories = false
            panel.message = "Choose files for the agents: images, videos, PDFs, Word documents, text or code."
            panel.prompt = "Attach"
            guard panel.runModal() == .OK else { return [] as [Any] }
            var added: [Upload] = []
            for url in panel.urls.prefix(20) { added.append(try await uploads.ingest(url)) }
            return EncodableBox(added)
        case "uploadBegin":
            guard let name = p["name"] as? String, let bytes = p["bytes"] as? Int else { throw BridgeError("Missing file.") }
            return ["token": try uploads.beginStaged(name: name, bytes: bytes)]
        case "uploadChunk":
            guard let token = p["token"] as? String, let data = p["data"] as? String else { throw BridgeError("Missing data.") }
            try uploads.appendStaged(token, base64: data)
            return true
        case "uploadFinish":
            guard let token = p["token"] as? String else { throw BridgeError("Missing upload.") }
            return EncodableBox(try await uploads.finishStaged(token))
        case "removeUpload":
            // Only files not yet sent with a message; sent ones belong to the task's history.
            guard let id = p["id"] as? String, uploads.find(id) != nil else { throw BridgeError("That file isn't attached.") }
            guard !orchestrator.isUploadUsed(id) else { throw BridgeError("That file is part of a task already.") }
            uploads.remove(id)
            return true
        case "testIngest" where Bridge.testMode:
            guard let path = p["path"] as? String, path.hasPrefix("/tmp/relay-test/") else { throw BridgeError("Bad test path.") }
            return EncodableBox(try await uploads.ingest(URL(fileURLWithPath: path)))
        case "testMakeSamples" where Bridge.testMode:
            return try await TestSamples.make(in: URL(fileURLWithPath: "/tmp/relay-test/inputs"))
        case "previewTargets":
            guard let threadId = p["threadId"] as? String else { throw BridgeError("Missing task.") }
            return orchestrator.previewTargets(threadId)
        case "openPreview":
            guard let threadId = p["threadId"] as? String, orchestrator.thread(threadId) != nil else { throw BridgeError("That task no longer exists.") }
            try openPreview(threadId: threadId, path: p["path"] as? String, url: p["url"] as? String)
            return true
        case "applyPreviewChanges":
            guard let threadId = p["threadId"] as? String, let ids = p["ids"] as? [String], let agent = p["agent"] as? String, let permission = p["permission"] as? String else { throw BridgeError("Missing preview change settings.") }
            return ["runId": try await applyPreviewChanges(threadId: threadId, ids: ids, agent: agent, permission: permission)]
        // Local Build loop (Freebuff-style): free chat by copy and paste, or Claude Code / Codex through Relay's tools.
        case "buildLoopStart":
            guard let folder = p["folder"] as? String, let request = p["request"] as? String, let transport = p["transport"] as? String else { throw BridgeError("Choose a folder, an AI and a request.") }
            return EncodableBox(try await buildLoops.start(folder: folder, request: request, transport: transport, test: p["test"] as? String ?? "none"))
        case "buildLoopReply":
            guard let id = p["id"] as? String, let reply = p["reply"] as? String else { throw BridgeError("Paste the chat's reply.") }
            return EncodableBox(try buildLoops.submit(id: id, reply: reply))
        case "buildLoopGet":
            guard let id = p["id"] as? String else { throw BridgeError("Missing session.") }
            return EncodableBox(try buildLoops.get(id))
        case "buildLoopList":
            return EncodableBox(buildLoops.list().prefix(30).map { $0 })
        case "buildLoopStop":
            guard let id = p["id"] as? String else { throw BridgeError("Missing session.") }
            return EncodableBox(try buildLoops.stop(id))
        case "buildLoopUndo":
            guard let id = p["id"] as? String else { throw BridgeError("Missing session.") }
            return try buildLoops.undo(id)
        case "buildLoopDiff":
            guard let id = p["id"] as? String else { throw BridgeError("Missing session.") }
            return try buildLoops.diff(id)
        case "buildLoopOpenChat":
            // Opens the free chat the user picked: the desktop app if installed, otherwise its website. Relay never reads it.
            let app = p["app"] as? String == "claude" ? "claude" : "chatgpt"
            if Bridge.testMode { return true }   // the self-test never opens real apps or sites
            if (try? registry.openApp("handoff:\(app)")) == nil {
                NSWorkspace.shared.open(URL(string: app == "claude" ? "https://claude.ai/new" : "https://chatgpt.com/")!)
            }
            return true
        case "localBuildOptions":
            let folder = (p["folder"] as? String).map { URL(fileURLWithPath: Orchestrator.canonical($0)) }
            return ["proposers": (await LocalBuild.proposers(registry: registry)).map { ["id": $0.id, "name": $0.name, "ready": $0.ready, "detail": $0.detail] },
                    "tests": (LocalBuild.presets.map { ["id": $0.id, "name": $0.name, "command": $0.command.joined(separator: " "),
                                                                       "available": $0.command.isEmpty || LocalBuild.executable($0.command[0]) != nil] }),
                    "detectedTest": folder.map(LocalBuild.detectTest) ?? "none"]
        case "localBuildRun":
            return try await localBuildRun(p)
        case "testLocalBuildCheck" where Bridge.testMode:
            // Self-test: run a raw plan through decode + stage only (never apply) and report the refusal code.
            guard let folder = p["folder"] as? String, let plan = p["plan"] as? String else { throw BridgeError("Missing folder or plan.") }
            do {
                let staged = try LocalBuild.stage(try LocalBuild.decode(json: plan), root: URL(fileURLWithPath: Orchestrator.canonical(folder)))
                return ["ok": true, "files": staged.map(\.rel)]
            } catch let r as LocalBuild.Rejected { return ["ok": false, "code": r.code, "detail": r.detail] }
        case "updateComment":
            guard let threadId = p["threadId"] as? String, let id = p["id"] as? String, let note = p["note"] as? String else { throw BridgeError("Missing preview request.") }
            try orchestrator.updateComment(threadId, id, note: note)
            return true
        case "deleteComment":
            guard let threadId = p["threadId"] as? String, let id = p["id"] as? String else { throw BridgeError("Missing comment.") }
            try orchestrator.deleteComment(threadId, id)
            return true
        case "commentsBrief":
            guard let threadId = p["threadId"] as? String, let ids = p["ids"] as? [String] else { throw BridgeError("Missing comments.") }
            let result = try orchestrator.commentsBrief(threadId, ids)
            let context = try orchestrator.previewChangesContext(threadId, ids: ids)
            return ["brief": result.brief, "attachments": result.attachments, "folder": context.folder, "permission": context.permission, "target": context.target]
        case "markCommentsSent":
            guard let threadId = p["threadId"] as? String, let ids = p["ids"] as? [String], let runId = p["runId"] as? String else { throw BridgeError("Missing comments.") }
            try orchestrator.markCommentsSent(threadId, ids, runId: runId)
            return true
        case "testPreviewComment" where Bridge.testMode:
            guard let threadId = p["threadId"] as? String, let preview = previews[threadId]?.last else { throw BridgeError("No preview open.") }
            if let mode = p["commentMode"] as? Bool { preview.setCommentMode(mode) }
            try await preview.testComment(selector: p["selector"] as? String ?? "body", note: p["note"] as? String ?? "")
            return true
        case "testPreviewState" where Bridge.testMode:
            guard let threadId = p["threadId"] as? String, let preview = previews[threadId]?.last else { return ["open": false] }
            return ["open": preview.window.isVisible, "reloads": preview.reloads, "pageCanPost": await preview.testPageCanPost(),
                    "url": preview.webView.url?.absoluteString ?? "", "title": preview.webView.title ?? ""]
        case "testPreviewApply" where Bridge.testMode:
            // Presses the preview window's own Apply button with the given menu entry, like the user would.
            guard let threadId = p["threadId"] as? String, let preview = previews[threadId]?.last else { throw BridgeError("No preview open.") }
            if p["refresh"] as? Bool == true { preview.refresh(); try? await Task.sleep(nanoseconds: 600_000_000) }
            let choices = preview.testAgentChoices()
            guard let agent = p["agent"] as? String else { return ["choices": choices] }
            return ["choices": choices, "pressed": preview.testApply(agent: agent, access: p["access"] as? String ?? "edit")]
        case "testPreviewPage" where Bridge.testMode:
            guard let threadId = p["threadId"] as? String, let preview = previews[threadId]?.last else { throw BridgeError("No preview open.") }
            return ["text": await preview.testPageText(p["selector"] as? String ?? "body"), "status": preview.testStatusText(), "reloads": preview.reloads]
        case "testClosePreviews" where Bridge.testMode:
            previews.values.flatMap { $0 }.forEach { $0.window.close() }
            return true
        case "testInject" where Bridge.testMode:
            return ProcessInfo.processInfo.environment["RELAY_TEST_INJECT"] ?? ""
        case "testCrash" where Bridge.testMode:
            abort()
        case "testWrite" where Bridge.testMode:
            // Self-test only: files under /tmp/relay-test, e.g. to switch the stand-in agent's sign-in state.
            guard let path = p["path"] as? String, path.hasPrefix("/tmp/relay-test/") || path.hasPrefix("/private/tmp/relay-test/"), !path.contains("..") else { throw BridgeError("Bad test path.") }
            try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
            try (p["text"] as? String ?? "").write(toFile: path, atomically: true, encoding: .utf8)
            return true
        case "testFileInfo" where Bridge.testMode:
            guard let path = p["path"] as? String, path.hasPrefix("/") else { throw BridgeError("Bad test path.") }
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: path) else { return ["exists": false] }
            let text = (attrs[.size] as? Int ?? 0) < 8_000_000 ? (try? String(contentsOfFile: path, encoding: .utf8)) : nil
            let sha = (attrs[.size] as? Int ?? 0) < 8_000_000 ? (try? Data(contentsOf: URL(fileURLWithPath: path))).map(LocalBuild.sha256) : nil
            return ["exists": true, "size": attrs[.size] as? Int ?? 0, "mtime": (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0, "text": text ?? "", "sha256": sha ?? ""]
        case "testSymlink" where Bridge.testMode:
            // Self-test only: a symbolic link under /tmp/relay-test, to prove Local Build refuses to follow it.
            guard let path = p["path"] as? String, let target = p["target"] as? String, path.hasPrefix("/tmp/relay-test/") || path.hasPrefix("/private/tmp/relay-test/"), !path.contains("..") else { throw BridgeError("Bad test path.") }
            try? FileManager.default.removeItem(atPath: path)
            try FileManager.default.createSymbolicLink(atPath: path, withDestinationPath: target)
            return true
        case "testPidAlive" where Bridge.testMode:
            guard let pid = p["pid"] as? Int, pid > 1 else { throw BridgeError("Bad pid.") }
            return kill(pid_t(pid), 0) == 0
        case "testResize" where Bridge.testMode:
            guard let width = p["width"] as? Double, let height = p["height"] as? Double,
                  width >= 980, width <= 1800, height >= 640, height <= 1200 else { throw BridgeError("Bad test window size.") }
            webView?.window?.setContentSize(NSSize(width: width, height: height))
            return true
        case "testSnapshot" where Bridge.testMode:
            guard let name = p["name"] as? String, name.range(of: "^[a-z0-9-]+$", options: .regularExpression) != nil,
                  let out = ProcessInfo.processInfo.environment["RELAY_AUTOTEST_OUT"], let webView = webView else { throw BridgeError("Bad snapshot request.") }
            let image = try await webView.takeSnapshot(configuration: nil)
            guard let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) else { throw BridgeError("Snapshot failed.") }
            try png.write(to: URL(fileURLWithPath: out).appendingPathComponent("\(name).png"))
            return true
        case "testQuit" where Bridge.testMode:
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { NSApp.terminate(nil) }
            return true
        default:
            throw BridgeError("Unknown action: \(method)")
        }
    }

    @MainActor
    private func pickFolder() -> String? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        panel.prompt = "Use folder"
        panel.message = "Choose the project folder Relay's agents may work in."
        return panel.runModal() == .OK ? panel.url?.path : nil
    }
}

/// Wraps any Encodable so dispatch can return it.
struct EncodableBox {
    private let encodeFn: () -> String?
    init<T: Encodable>(_ value: T) {
        encodeFn = {
            let encoder = JSONEncoder()
            guard let data = try? encoder.encode(value) else { return nil }
            return String(data: data, encoding: .utf8)
        }
    }
    func json() -> String? { encodeFn() }
}

/// Which accounts Relay can work through. Each one is used by an agent the user already has, under their own sign-in.
enum AccountWatch {
    struct Provider { let agent: String; let provider: String; let account: String; let via: String }
    static let providers: [Provider] = [
        Provider(agent: "claude", provider: "Anthropic", account: "Claude account", via: "Claude Code · Pro or Max plan"),
        Provider(agent: "codex", provider: "OpenAI", account: "ChatGPT account", via: "Codex · Plus, Pro or Team plan"),
        Provider(agent: "gemini", provider: "Google", account: "Google account", via: "Gemini CLI · free with a Google account"),
        Provider(agent: "handoff:chatgpt", provider: "OpenAI", account: "ChatGPT app", via: "Desktop app · copy and paste"),
        Provider(agent: "handoff:claude", provider: "Anthropic", account: "Claude app", via: "Desktop app · copy and paste"),
        Provider(agent: "manus", provider: "Manus", account: "Manus account", via: "API key only · automatic handoff unavailable"),
    ]
}

/// Checks a run before it starts: every agent connected, access level known, models and efforts the agent accepts.
enum RunValidation {
    static func check(_ p: StartRunParams, statuses: [AgentStatus]) throws {
        guard ["read", "edit", "full"].contains(p.permission) else { throw BridgeError("Unknown access level “\(p.permission)”.") }
        for id in Set(p.readyAgents) {
            guard let a = statuses.first(where: { $0.id == id }) else { throw BridgeError("\(AgentRegistry.displayName(id)) isn't on this Mac any more.") }
            if HandoffPolicy.blocked(a) {
                throw BridgeError("Automatic handoff unavailable for \(a.name). \(a.handoffNote ?? "") Take it out of the team.")
            }
            guard a.ready else {
                let why: String
                switch a.authState {
                case "signed_out": why = "isn't signed in"
                case "not_installed": why = "isn't installed"
                case "unknown": why = "couldn't be confirmed as signed in"
                default: why = "isn't ready"
                }
                let provider = HandoffPolicy.providers[a.id]
                throw BridgeError(a.authState == "signed_out" && provider != nil
                    ? "\(a.name) isn't signed in. Sign in to \(provider!) in Connected agents, or take it out of the team."
                    : "\(a.name) \(why). Connect it in Settings → Connected agents, or take it out of the team.")
            }
            if let access = a.access?[p.permission], !access.supported {
                throw BridgeError("\(a.name) can't work at this access level: \(access.note)")
            }
            // Where Relay can't limit an agent at all, a prompt rule isn't enough: the user has to allow it explicitly.
            if a.kind != "app", a.access?[p.permission]?.enforcement == "none", !(p.unrestrictedGrants ?? []).contains(id) {
                throw BridgeError("Relay can't limit what \(a.name) does at “\(p.permission == "read" ? "Read only" : p.permission == "edit" ? "Edit files" : "Run commands")”. Allow it on its card in Connected agents, or take it out of the team.")
            }
        }
        // Desktop apps run through a connected agent: that agent must be one Relay allows for the app, and ready.
        for (app, via) in p.handoffVia ?? [:] where p.readyAgents.contains(app) {
            guard Orchestrator.viaChoices[app]?.contains(via) == true else { throw BridgeError("\(AgentRegistry.displayName(app)) can't run through \(AgentRegistry.displayName(via)).") }
            guard let v = statuses.first(where: { $0.id == via }), v.ready else {
                throw BridgeError("\(AgentRegistry.displayName(app)) is set to run through \(AgentRegistry.displayName(via)), which isn't connected. Connect it, or switch that off on the app's card.")
            }
            if app == "handoff:cardboard" {
                guard Executables.find("cb") ?? Executables.find("cardboard") != nil else { throw BridgeError("Cardboard's agent tools aren't installed. In Cardboard choose File › Install Agent Tools…") }
                guard p.permission != "read" else { throw BridgeError("Editing a Cardboard project changes it, so it needs Edit files or Run commands access.") }
            }
        }
        for profile in p.profiles where p.readyAgents.contains(profile.id) {
            if let model = profile.model?.trimmingCharacters(in: .whitespaces), !model.isEmpty,
               model.count > 100 || model.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
                throw BridgeError("“\(model)” isn't a valid model ID for \(AgentRegistry.displayName(profile.id)).")
            }
            if let effort = profile.effort, !effort.isEmpty {
                let supported = statuses.first { $0.id == profile.id }?.efforts ?? []
                guard supported.contains(effort) else {
                    throw BridgeError(supported.isEmpty
                        ? "\(AgentRegistry.displayName(profile.id)) has no reasoning-effort setting. Clear it in the agent's role."
                        : "\(AgentRegistry.displayName(profile.id)) doesn't accept effort “\(effort)”. Use one of: \(supported.joined(separator: ", ")).")
                }
            }
        }
        if let model = p.claudeModel, model.count > 100 || model.rangeOfCharacter(from: .whitespacesAndNewlines) != nil {
            throw BridgeError("“\(model)” isn't a valid Claude model ID.")
        }
    }
}
