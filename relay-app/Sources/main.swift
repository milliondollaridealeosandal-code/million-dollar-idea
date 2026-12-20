import AppKit
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    static var testActivity: NSObjectProtocol?
    var window: NSWindow!
    var webView: WKWebView!
    var bridge: Bridge!

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()

        let contentController = WKUserContentController()
        let config = WKWebViewConfiguration()
        if Bridge.testMode {
            // The self-test waits with JavaScript timers. Keep the app and its page running at full speed even when the
            // window is in the background, or macOS App Nap pauses the timers and the suite stalls.
            AppDelegate.testActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical, .idleSystemSleepDisabled], reason: "Relay self-test")
            if #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        }
        config.userContentController = contentController
        webView = WKWebView(frame: .zero, configuration: config)
        bridge = Bridge(webView: webView)
        contentController.addScriptMessageHandler(bridge, contentWorld: .page, name: "relay")
        contentController.addUserScript(WKUserScript(source: Bridge.bootstrapJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if #available(macOS 13.3, *) { webView.isInspectable = true }
        webView.setValue(false, forKey: "drawsBackground")

        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1380, height: 880),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = "Relay"
        window.appearance = NSAppearance(named: .darkAqua)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.minSize = NSSize(width: 980, height: 640)
        let glass = NSVisualEffectView(frame: .zero)
        glass.material = .hudWindow
        glass.blendingMode = .behindWindow
        glass.state = .followsWindowActiveState
        window.contentView = glass
        webView.translatesAutoresizingMaskIntoConstraints = false
        glass.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: glass.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: glass.trailingAnchor),
            webView.topAnchor.constraint(equalTo: glass.topAnchor),
            webView.bottomAnchor.constraint(equalTo: glass.bottomAnchor)
        ])
        window.center()
        window.setFrameAutosaveName("RelayMainWindow")
        window.isReleasedWhenClosed = false

        // A run that finishes while Relay is in the background bounces the Dock icon and counts on its badge.
        NotificationCenter.default.addObserver(forName: .relayRunFinished, object: nil, queue: .main) { [weak self] note in
            guard !NSApp.isActive, (note.userInfo?["status"] as? String) != "cancelled" else { return }
            self?.unseenFinished += 1
            NSApp.dockTile.badgeLabel = "\(self?.unseenFinished ?? 1)"
            NSApp.requestUserAttention(.informationalRequest)
        }

        guard let webDir = Bundle.main.resourceURL?.appendingPathComponent("web") else { return }
        webView.loadFileURL(webDir.appendingPathComponent("index.html"), allowingReadAccessTo: webDir)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // Self-test hook: RELAY_AUTOTEST=<script.js> runs a script against the real UI after it loads.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let path = ProcessInfo.processInfo.environment["RELAY_AUTOTEST"],
              let script = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            webView.evaluateJavaScript(script + "\n;void 0") { _, error in
                if let error = error { Bridge.testLog("SCRIPT ERROR: \(error.localizedDescription)") }
            }
        }
    }

    var unseenFinished = 0
    func applicationDidBecomeActive(_ notification: Notification) {
        unseenFinished = 0
        NSApp.dockTile.badgeLabel = nil
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        bridge?.orchestrator.stopAll()
        MainActor.assumeIsolated { bridge?.setup.cancelTests(); bridge?.voice.shutdown() }
    }

    // Open web links in the user's browser instead of inside Relay.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, ["http", "https", "mailto"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        // Only Relay's own bundled pages may load in this window (it has the native bridge). Anything else is refused.
        if let url = navigationAction.request.url, url.isFileURL,
           let web = Bundle.main.resourceURL?.appendingPathComponent("web").resolvingSymlinksInPath().path,
           url.resolvingSymlinksInPath().path.hasPrefix(web + "/") {
            decisionHandler(.allow)
            return
        }
        if navigationAction.request.url?.absoluteString == "about:blank" { decisionHandler(.allow); return }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { NSWorkspace.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        if Bridge.testMode { Bridge.testLog("CONFIRM accepted: \(message.prefix(80))"); completionHandler(true); return }   // nobody to click in the self-test
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }

    private func buildMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "About Relay", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Hide Relay", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Quit Relay", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        main.addItem(editItem)

        let viewItem = NSMenuItem()
        let viewMenu = NSMenu(title: "View")
        viewMenu.addItem(withTitle: "Reload", action: #selector(reloadPage), keyEquivalent: "r")
        viewItem.submenu = viewMenu
        main.addItem(viewItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = windowMenu
        main.addItem(windowItem)

        NSApp.mainMenu = main
    }

    @objc private func reloadPage() { webView.reload() }
}

// `Relay --mcp` is the MCP server agents start to reach Relay's delegate tool; it never opens a window.
if CommandLine.arguments.contains("--mcp") { MCPHelper.run() }

// `Relay --optimize-prompt codex|manus [model] < prompt.txt` prints the optimizer's result as JSON; it never opens a window.
// Used to measure the optimizer from Terminal. It runs on the user's own Codex or Manus account.
if let i = CommandLine.arguments.firstIndex(of: "--optimize-prompt"), CommandLine.arguments.count > i + 1 {
    let optimizer = CommandLine.arguments[i + 1]
    let model = CommandLine.arguments.count > i + 2 ? CommandLine.arguments[i + 2] : nil
    let prompt = String(data: FileHandle.standardInput.readDataToEndOfFile(), encoding: .utf8) ?? ""
    Task { @MainActor in
        do {
            let result = try await PromptOptimizer.optimize(prompt: prompt, optimizer: optimizer, model: model, registry: AgentRegistry())
            let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
            print(String(data: try encoder.encode(result), encoding: .utf8)!)
            exit(0)
        } catch {
            FileHandle.standardError.write(Data("Relay: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
    dispatchMain()
}

// `Relay --cooper "what you'd say"` answers one utterance with Cooper's offline brain and prints JSON. No window, no
// network: only commands, Relay's saved tasks and Cooper's saved notes ($RELAY_DATA_DIR in tests).
if let i = CommandLine.arguments.firstIndex(of: "--cooper"), CommandLine.arguments.count > i + 1 {
    let text = CommandLine.arguments[i + 1]
    MainActor.assumeIsolated {
        let store = Store()
        let session = CooperSession()
        let recent = store.listThreadSummaries().sorted { $0.updatedAt > $1.updatedAt }.prefix(3).map { (title: $0.title, status: $0.status) }
        let reply = session.handle(text, context: CooperContext(recent: Array(recent)), notes: CooperNotes(root: store.root), statuses: [],
                                   startHandoff: { _, _ in throw BridgeError("Offline.") }, stopRun: { _ in })
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        print(String(data: try! encoder.encode(reply), encoding: .utf8)!)
    }
    exit(0)
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
