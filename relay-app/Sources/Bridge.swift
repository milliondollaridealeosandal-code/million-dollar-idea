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

    /// First name for greetings, from the Mac account.
    static var firstName: String {
        let full = NSFullUserName().trimmingCharacters(in: .whitespaces)
        return full.split(separator: " ").first.map(String.init) ?? NSUserName()
    }

    private let delegationServer = DelegationServer()

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
        CustomAgents.shared = CustomAgents(file: store.root.appendingPathComponent("agents.json"))
        ConnectionChecks.shared = ConnectionChecks(file: store.root.appendingPathComponent("connections.json"))
        // Loopback server for agent-to-agent handoffs (Claude Code or Codex calling Relay's delegate tool).
        delegationServer.handler = { [weak self] request in
            guard let self else { return ["ok": false, "error": "Relay is closing."] }
            return await self.orchestrator.handleDelegation(request)
        }
        delegationServer.start()
        orchestrator.delegationPort = delegationServer.port
        watchRunsForPreviews()
        orchestrator.uploads = uploads
    }

    // MARK: Preview

    private var previews: [String: [PreviewController]] = [:]   // threadId → open preview windows

    /// Opens a website from this task's folder (or a local dev server) in its own window, with comment mode.
    @MainActor
    func openPreview(threadId: String, path: String?, url: String?) throws {
        let shots = store.root.appendingPathComponent("previews/\(threadId)", isDirectory: true)
        let onComment: (PreviewComment) -> Void = { [weak self] comment in
            do { try self?.orchestrator.addComment(threadId, comment) }
            catch { self?.emit(["type": "saveError", "threadId": threadId, "message": error.localizedDescription]) }
        }
        var controller: PreviewController
        if let path, !path.isEmpty {
            let file = URL(fileURLWithPath: path).resolvingSymlinksInPath()
            guard ["html", "htm"].contains(file.pathExtension.lowercased()), FileManager.default.fileExists(atPath: file.path) else {
                throw BridgeError("Relay can preview .html files. That file isn't one, or it's gone.")
            }
            guard let folder = orchestrator.workingFolder(of: threadId, containing: file) else {
                throw BridgeError("Relay only previews files inside this task's working folder.")
            }
            controller = PreviewController(threadId: threadId, file: file, readAccess: folder, url: nil, shotsDir: shots, onComment: onComment, onClose: {})
        } else if let raw = url, let web = URL(string: raw), ["http", "https"].contains(web.scheme ?? ""),
                  ["localhost", "127.0.0.1", "::1", "[::1]"].contains(web.host ?? "") {
            controller = PreviewController(threadId: threadId, file: nil, readAccess: nil, url: web, shotsDir: shots, onComment: onComment, onClose: {})
        } else {
            throw BridgeError("Give a page from this task, or a local address like http://localhost:3000.")
        }
        previews[threadId, default: []].append(controller)
        controller.show()
    }

    /// When a run in a task finishes, open previews of that task reload, so the user sees the changes.
    func watchRunsForPreviews() {
        NotificationCenter.default.addObserver(forName: .relayRunFinished, object: nil, queue: .main) { [weak self] note in
            guard let threadId = note.userInfo?["threadId"] as? String else { return }
            MainActor.assumeIsolated {
                self?.previews[threadId] = self?.previews[threadId]?.filter { $0.window.isVisible }
                self?.previews[threadId]?.forEach { $0.reload() }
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
            await orchestrator.deleteAll { self.store.deleteEverything() }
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
        case "deleteComment":
            guard let threadId = p["threadId"] as? String, let id = p["id"] as? String else { throw BridgeError("Missing comment.") }
            try orchestrator.deleteComment(threadId, id)
            return true
        case "commentsBrief":
            guard let threadId = p["threadId"] as? String, let ids = p["ids"] as? [String] else { throw BridgeError("Missing comments.") }
            let result = try orchestrator.commentsBrief(threadId, ids)
            return ["brief": result.brief, "attachments": result.attachments]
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
        case "testClosePreviews" where Bridge.testMode:
            previews.values.flatMap { $0 }.forEach { $0.window.close() }
            return true
        case "testInject" where Bridge.testMode:
            return ProcessInfo.processInfo.environment["RELAY_TEST_INJECT"] ?? ""
        case "testCrash" where Bridge.testMode:
            abort()
        case "testWrite" where Bridge.testMode:
            // Self-test only: files under /tmp/relay-test, e.g. to switch the stand-in agent's sign-in state.
            guard let path = p["path"] as? String, path.hasPrefix("/tmp/relay-test/"), !path.contains("..") else { throw BridgeError("Bad test path.") }
            try (p["text"] as? String ?? "").write(toFile: path, atomically: true, encoding: .utf8)
            return true
        case "testFileInfo" where Bridge.testMode:
            guard let path = p["path"] as? String, path.hasPrefix("/") else { throw BridgeError("Bad test path.") }
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: path) else { return ["exists": false] }
            let text = (attrs[.size] as? Int ?? 0) < 200_000 ? (try? String(contentsOfFile: path, encoding: .utf8)) : nil
            return ["exists": true, "size": attrs[.size] as? Int ?? 0, "mtime": (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0, "text": text ?? ""]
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
        Provider(agent: "handoff:manus", provider: "Manus", account: "Manus app", via: "Desktop app · copy and paste"),
    ]
}

/// Checks a run before it starts: every agent connected, access level known, models and efforts the agent accepts.
enum RunValidation {
    static func check(_ p: StartRunParams, statuses: [AgentStatus]) throws {
        guard ["read", "edit", "full"].contains(p.permission) else { throw BridgeError("Unknown access level “\(p.permission)”.") }
        for id in Set(p.readyAgents) {
            guard let a = statuses.first(where: { $0.id == id }) else { throw BridgeError("\(AgentRegistry.displayName(id)) isn't on this Mac any more.") }
            guard a.ready else {
                let why: String
                switch a.authState {
                case "signed_out": why = "isn't signed in"
                case "not_installed": why = "isn't installed"
                case "unknown": why = "couldn't be confirmed as signed in"
                default: why = "isn't ready"
                }
                throw BridgeError("\(a.name) \(why). Connect it in Settings → Connected agents, or take it out of the team.")
            }
            if let access = a.access?[p.permission], !access.supported {
                throw BridgeError("\(a.name) can't work at this access level: \(access.note)")
            }
            // Where Relay can't limit an agent at all, a prompt rule isn't enough: the user has to allow it explicitly.
            if a.kind != "app", a.access?[p.permission]?.enforcement == "none", !(p.unrestrictedGrants ?? []).contains(id) {
                throw BridgeError("Relay can't limit what \(a.name) does at “\(p.permission == "read" ? "Read only" : p.permission == "edit" ? "Edit files" : "Run commands")”. Allow it on its card in Connected agents, or take it out of the team.")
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
