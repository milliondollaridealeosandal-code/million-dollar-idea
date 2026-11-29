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
    lazy var orchestrator = Orchestrator(store: store, registry: registry) { [weak self] event in self?.emit(event) }

    init(webView: WKWebView) {
        self.webView = webView
        super.init()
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
                    "userName": NSFullUserName()]
        case "getState":
            return store.readText("state.json")
        case "saveState":
            guard let state = p["state"] else { throw BridgeError("Nothing to save.") }
            let data = try JSONSerialization.data(withJSONObject: state, options: [.prettyPrinted])
            try store.write("state.json", data)
            return true
        case "detectAgents":
            return EncodableBox(await registry.detectAll())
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
            guard let path = p["path"] as? String else { throw BridgeError("Missing path.") }
            NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
            return true
        case "openDataFolder":
            NSWorkspace.shared.open(store.root)
            return true
        case "openURL":
            guard let raw = p["url"] as? String, let url = URL(string: raw), ["https", "http"].contains(url.scheme ?? "") else { throw BridgeError("That link can't be opened.") }
            NSWorkspace.shared.open(url)
            return true
        case "deleteAllData":
            orchestrator.stopAll()
            store.deleteEverything()
            return true
        case "testLog" where Bridge.testMode:
            Bridge.testLog(p["line"] as? String ?? "")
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
