import AppKit
import WebKit

/// A comment left on a previewed website or app: where it was, what to change, and a cropped screenshot.
struct PreviewComment: Codable {
    var id: String
    var target: String          // previewed file (path) or local URL
    var page: String            // page path inside the preview, e.g. /index.html
    var selector: String        // CSS selector of the element
    var element: String         // tag and a little of its text, for people and agents
    var note: String            // what the user wants changed
    var screenshot: String?     // PNG in Relay's data folder
    var viewport: String        // desktop · tablet · mobile
    var status: String          // open · sent
    var sentInRun: String?
    var createdAt: Double
}

/// Opens generated websites in their own window — never in Relay's main window, which has the native bridge.
/// The preview's web view has no Relay bridge. Comment mode runs in an isolated script world: the page's own
/// scripts can't see it or post comments, they can only be what's commented on.
@MainActor
final class PreviewController: NSObject, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    let threadId: String
    let target: String
    private let fileURL: URL?
    private let readAccess: URL?
    private let webURL: URL?
    private let shotsDir: URL
    private let onComment: (PreviewComment) -> Void
    private let onClose: () -> Void

    private(set) var window: NSWindow!
    private(set) var webView: WKWebView!
    private var container: NSView!
    private var commentButton: NSButton!
    private var countLabel: NSTextField!
    private var viewport = "desktop"
    private(set) var reloads = 0
    private var commentMode = false

    init(threadId: String, file: URL?, readAccess: URL?, url: URL?, shotsDir: URL,
         onComment: @escaping (PreviewComment) -> Void, onClose: @escaping () -> Void) {
        self.threadId = threadId
        self.fileURL = file
        self.readAccess = readAccess
        self.webURL = url
        self.target = file?.path ?? url?.absoluteString ?? ""
        self.shotsDir = shotsDir
        self.onComment = onComment
        self.onClose = onClose
        super.init()
        build()
    }

    // MARK: Window

    private func build() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()      // the preview can't read Relay's storage or keep cookies
        let controller = WKUserContentController()
        controller.add(self, contentWorld: .defaultClient, name: "relayPreview")
        controller.addUserScript(WKUserScript(source: PreviewController.overlayJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        config.userContentController = controller
        if Bridge.testMode, #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        if #available(macOS 13.3, *) { webView.isInspectable = true }

        let bar = NSStackView()
        bar.orientation = .horizontal
        bar.spacing = 8
        bar.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        func button(_ title: String, _ action: Selector) -> NSButton {
            let b = NSButton(title: title, target: self, action: action)
            b.bezelStyle = .rounded
            return b
        }
        commentButton = button("Comment", #selector(toggleComment))
        commentButton.setButtonType(.pushOnPushOff)
        let sizes = NSSegmentedControl(labels: ["Desktop", "Tablet", "Mobile"], trackingMode: .selectOne, target: self, action: #selector(changeViewport(_:)))
        sizes.selectedSegment = 0
        countLabel = NSTextField(labelWithString: "Click Comment, then click anything on the page.")
        countLabel.textColor = .secondaryLabelColor
        bar.addArrangedSubview(button("Reload", #selector(reload)))
        bar.addArrangedSubview(commentButton)
        bar.addArrangedSubview(sizes)
        bar.addArrangedSubview(countLabel)
        bar.addArrangedSubview(NSView())
        if webURL != nil || fileURL != nil { bar.addArrangedSubview(button("Open in browser", #selector(openInBrowser))) }

        container = NSView()
        container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(white: 0.12, alpha: 1).cgColor
        container.addSubview(webView)

        let root = NSStackView(views: [bar, container])
        root.orientation = .vertical
        root.spacing = 0
        root.setHuggingPriority(.defaultHigh, for: .vertical)
        container.setContentHuggingPriority(.defaultLow, for: .vertical)

        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "Preview · \((target as NSString).lastPathComponent)"
        window.minSize = NSSize(width: 520, height: 420)
        window.contentView = root
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()
        NotificationCenter.default.addObserver(self, selector: #selector(layoutPreview), name: NSView.frameDidChangeNotification, object: container)
        container.postsFrameChangedNotifications = true
        load()
    }

    func show() { window.makeKeyAndOrderFront(nil) }

    private func load() {
        if let fileURL, let readAccess { webView.loadFileURL(fileURL, allowingReadAccessTo: readAccess) }
        else if let webURL { webView.load(URLRequest(url: webURL)) }
    }

    @objc func reload() { reloads += 1; webView.reloadFromOrigin() }

    @objc private func toggleComment() {
        setCommentMode(commentButton.state == .on)
    }

    func setCommentMode(_ on: Bool) {
        commentMode = on
        commentButton.state = on ? .on : .off
        webView.evaluateJavaScript("window.__relaySetCommentMode && window.__relaySetCommentMode(\(on))", in: nil, in: .defaultClient) { _ in }
        countLabel.stringValue = on ? "Click the part you want changed." : "Click Comment, then click anything on the page."
    }

    @objc private func changeViewport(_ sender: NSSegmentedControl) {
        viewport = ["desktop", "tablet", "mobile"][max(0, sender.selectedSegment)]
        layoutPreview()
    }

    @objc private func layoutPreview() {
        let bounds = container.bounds
        let width: CGFloat = viewport == "mobile" ? 390 : viewport == "tablet" ? 820 : bounds.width
        let w = min(width, bounds.width)
        webView.frame = NSRect(x: (bounds.width - w) / 2, y: 0, width: w, height: bounds.height)
    }

    @objc private func openInBrowser() {
        if let webURL { NSWorkspace.shared.open(webURL) }
        else if let fileURL { NSWorkspace.shared.open(fileURL) }
    }

    func windowWillClose(_ notification: Notification) { onClose() }

    // MARK: Navigation: stay inside the previewed site

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        if url.isFileURL, let readAccess {
            let path = url.resolvingSymlinksInPath().path
            return decisionHandler(path.hasPrefix(readAccess.resolvingSymlinksInPath().path + "/") ? .allow : .cancel)
        }
        if let webURL, url.scheme == webURL.scheme, url.host == webURL.host, url.port == webURL.port { return decisionHandler(.allow) }
        if url.absoluteString == "about:blank" { return decisionHandler(.allow) }
        if ["http", "https"].contains(url.scheme ?? ""), navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }

    // MARK: Comments

    /// Messages only come from the overlay in the isolated .defaultClient world; the page itself can't post here.
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.world == .defaultClient, let body = message.body as? [String: Any],
              let note = (body["note"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty else { return }
        let selector = String((body["selector"] as? String ?? "").prefix(300))
        let element = String((body["element"] as? String ?? "").prefix(300))
        let page = String((body["page"] as? String ?? "").prefix(300))
        let rect = (body["rect"] as? [String: Any]).map {
            CGRect(x: ($0["x"] as? Double) ?? 0, y: ($0["y"] as? Double) ?? 0, width: ($0["w"] as? Double) ?? 0, height: ($0["h"] as? Double) ?? 0)
        } ?? .zero
        let id = newId("cmt")
        Task { @MainActor in
            let shot = await self.snapshot(around: rect, id: id)
            let comment = PreviewComment(id: id, target: self.target, page: page, selector: selector, element: element,
                                         note: String(note.prefix(2000)), screenshot: shot, viewport: self.viewport,
                                         status: "open", sentInRun: nil, createdAt: now())
            self.onComment(comment)
            self.countLabel.stringValue = "Comment added. Add more, or send them from Relay."
        }
    }

    /// A PNG of the commented element with some room around it, so agents see what the user saw.
    private func snapshot(around rect: CGRect, id: String) async -> String? {
        let bounds = webView.bounds
        var area = rect.insetBy(dx: -40, dy: -40).intersection(bounds)
        if area.isNull || area.width < 10 || area.height < 10 { area = bounds }
        let config = WKSnapshotConfiguration()
        config.rect = area
        guard let image = try? await webView.takeSnapshot(configuration: config),
              let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else { return nil }
        try? FileManager.default.createDirectory(at: shotsDir, withIntermediateDirectories: true)
        let file = shotsDir.appendingPathComponent("\(id).png")
        do { try png.write(to: file, options: .atomic); return file.path } catch { return nil }
    }

    /// Self-test: comment on an element by selector, through the same overlay code a click uses.
    func testComment(selector: String, note: String) async throws {
        let js = "window.__relayCommentOn(\(PreviewController.jsString(selector)), \(PreviewController.jsString(note)))"
        _ = try await webView.evaluateJavaScript(js, in: nil, contentWorld: .defaultClient)
    }

    /// Self-test: can the page's own scripts reach the comment channel? (They must not.)
    func testPageCanPost() async -> Bool {
        let result = try? await webView.evaluateJavaScript("!!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.relayPreview)", in: nil, contentWorld: .page)
        return (result as? Bool) ?? false
    }

    static func jsString(_ s: String) -> String {
        String(data: try! JSONSerialization.data(withJSONObject: [s]), encoding: .utf8)!.dropFirst().dropLast().description
    }

    /// Hover highlight, click-to-comment popover and the message to Relay. Runs only in the isolated client world.
    static let overlayJS = #"""
    (() => {
      if (window.__relaySetCommentMode) return;
      let on = false, pop = null;
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #b7f36b;background:rgba(183,243,107,.12);border-radius:4px;display:none;transition:all .05s";
      document.documentElement.appendChild(box);
      const selectorFor = el => {
        if (el.id) return "#" + CSS.escape(el.id);
        const parts = [];
        for (let n = el; n && n.nodeType === 1 && n !== document.documentElement && parts.length < 5; n = n.parentElement) {
          if (n.id) { parts.unshift("#" + CSS.escape(n.id)); break; }
          const same = n.parentElement ? [...n.parentElement.children].filter(c => c.tagName === n.tagName) : [];
          parts.unshift(n.tagName.toLowerCase() + (same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ""));
        }
        return parts.join(" > ");
      };
      const describe = el => (el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "") + " “" + (el.innerText || el.alt || el.value || "").trim().replace(/\s+/g, " ").slice(0, 120) + "”");
      const send = (el, note) => {
        const r = el.getBoundingClientRect();
        window.webkit.messageHandlers.relayPreview.postMessage({ selector: selectorFor(el), element: describe(el), note, page: location.pathname + location.hash, rect: { x: r.left, y: r.top, w: r.width, h: r.height } });
      };
      const close = () => { if (pop) { pop.remove(); pop = null; } };
      const open = el => {
        close();
        const r = el.getBoundingClientRect();
        pop = document.createElement("div");
        pop.style.cssText = `position:fixed;z-index:2147483647;left:${Math.min(Math.max(8, r.left), innerWidth - 300)}px;top:${Math.min(r.bottom + 8, innerHeight - 150)}px;width:280px;padding:10px;border-radius:12px;background:#151c17;color:#eef3ea;font:13px -apple-system,system-ui;box-shadow:0 10px 30px rgba(0,0,0,.4)`;
        const ta = document.createElement("textarea");
        ta.placeholder = "What should change here?";
        ta.style.cssText = "width:100%;height:70px;box-sizing:border-box;border-radius:8px;border:1px solid #3a4a3c;background:#0f1410;color:#eef3ea;padding:6px;font:inherit";
        const row = document.createElement("div"); row.style.cssText = "display:flex;gap:6px;justify-content:flex-end;margin-top:8px";
        const mk = (t, primary) => { const b = document.createElement("button"); b.textContent = t; b.style.cssText = `border:0;border-radius:8px;padding:5px 10px;font:inherit;cursor:pointer;${primary ? "background:#b7f36b;color:#10160f" : "background:#2a352b;color:#eef3ea"}`; return b; };
        const cancel = mk("Cancel"), add = mk("Add comment", true);
        cancel.onclick = e => { e.stopPropagation(); close(); };
        add.onclick = e => { e.stopPropagation(); if (ta.value.trim()) { send(el, ta.value.trim()); close(); } };
        ta.onkeydown = e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) add.click(); if (e.key === "Escape") close(); e.stopPropagation(); };
        row.append(cancel, add); pop.append(ta, row);
        pop.addEventListener("click", e => e.stopPropagation(), true);
        document.documentElement.appendChild(pop);
        ta.focus();
      };
      document.addEventListener("mousemove", e => {
        if (!on || (pop && pop.contains(e.target))) return;
        const r = e.target.getBoundingClientRect();
        Object.assign(box.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
      }, true);
      document.addEventListener("click", e => {
        if (!on || (pop && pop.contains(e.target))) return;
        e.preventDefault(); e.stopPropagation();
        open(e.target);
      }, true);
      window.__relaySetCommentMode = v => { on = !!v; document.documentElement.style.cursor = on ? "crosshair" : ""; if (!on) { box.style.display = "none"; close(); } };
      window.__relayCommentOn = (selector, note) => { const el = document.querySelector(selector); if (!el) throw new Error("No element " + selector); send(el, note); };
    })();
    """#
}
