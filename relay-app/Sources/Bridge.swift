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
            guard let id = p["id"] as? String, let thread = store.loadThread(id) else { throw BridgeError("That thread no longer exists.") }
            return EncodableBox(orchestrator.liveThread(thread))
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
            return try orchestrator.start(params)
        case "approvePlan":
            guard let runId = p["runId"] as? String else { throw BridgeError("Missing run.") }
            let steps = try Bridge.decode(PlanApproval.self, p).steps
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
            orchestrator.stopAll()
            setup.cancelTests()
            CustomAgents.shared.deleteAll()
            ConnectionChecks.shared.clear()
            store.deleteEverything()
            return true
        case "testLog" where Bridge.testMode:
            Bridge.testLog(p["line"] as? String ?? "")
            return true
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
