import AppKit
import WebKit

struct PreviewComment: Codable {
    var id: String
    var target: String
    var page: String
    var selector: String
    var element: String
    var note: String
    var screenshot: String?
    var viewport: String
    var status: String           // open · applying · sent
    var sentInRun: String?
    var createdAt: Double
    var workingFolder: String? = nil
}

struct PreviewAgentChoice { var id: String; var name: String }
struct PreviewEditorState {
    var comments: [PreviewComment]
    var agents: [PreviewAgentChoice]
    var permission: String
}

/// The page gets only an isolated selection channel. Native controls own the queue and file-edit actions.
@MainActor
final class PreviewController: NSObject, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate, NSTextViewDelegate {
    let threadId: String
    let target: String
    let workingFolder: String
    private let fileURL: URL?, readAccess: URL?, webURL: URL?, shotsDir: URL
    private let onComment: (PreviewComment) throws -> Void
    private let onUpdate: (String, String) throws -> Void
    private let onDelete: (String) throws -> Void
    private let onState: () async throws -> PreviewEditorState
    private let onApply: ([String], String, String) async throws -> String
    private let onStop: (String) -> Void
    private let onClose: () -> Void
    private(set) var window: NSWindow!
    private(set) var webView: WKWebView!
    private var root: NSView!, bar: NSView!, container: NSView!, panel: NSView!, pageFrame: NSView!
    private var editorBodyScroll: NSScrollView!, editorBody: NSView!, footerView: NSView!
    private var titleLabel: NSTextField!, pageLabel: NSTextField!, panelTitle: NSTextField!, instructionLabel: NSTextField!, agentLabel: NSTextField!, accessLabel: NSTextField!
    private var reloadButton: NSButton!, externalButton: NSButton!, changesButton: NSButton!
    private var editorCollapsed = false
    private var editorScrollInitialized = false
    private var modeControl: NSSegmentedControl!, sizeControl: NSSegmentedControl!
    private var statusLabel: NSTextField!, selectionLabel: NSTextField!, folderLabel: NSTextField!, queueLabel: NSTextField!
    private var instruction: NSTextView!, instructionScroll: NSScrollView!, queueScroll: NSScrollView!
    private var addButton: NSButton!, cancelButton: NSButton!, applyButton: NSButton!, agentMenu: NSPopUpButton!, accessMenu: NSPopUpButton!
    private var viewport = "desktop", editMode = false, initialized = false, busy = false
    private var selected: Selection?, editingId: String?, comments: [PreviewComment] = []
    private var activeRun: String?
    private(set) var reloads = 0
    private struct Selection { var selector: String; var element: String; var page: String; var rect: CGRect; var sensitive: Bool }

    init(threadId: String, file: URL?, readAccess: URL?, url: URL?, workingFolder: String, shotsDir: URL,
         onComment: @escaping (PreviewComment) throws -> Void,
         onUpdate: @escaping (String, String) throws -> Void,
         onDelete: @escaping (String) throws -> Void,
         onState: @escaping () async throws -> PreviewEditorState,
         onApply: @escaping ([String], String, String) async throws -> String,
         onStop: @escaping (String) -> Void, onClose: @escaping () -> Void) {
        self.threadId = threadId; self.fileURL = file; self.readAccess = readAccess; self.webURL = url
        self.target = file?.path ?? url?.absoluteString ?? ""; self.workingFolder = workingFolder
        self.shotsDir = shotsDir; self.onComment = onComment; self.onUpdate = onUpdate; self.onDelete = onDelete
        self.onState = onState; self.onApply = onApply; self.onStop = onStop; self.onClose = onClose
        super.init(); build()
    }

    private func button(_ title: String, _ action: Selector) -> NSButton {
        let b = NSButton(title: title, target: self, action: action); b.bezelStyle = .rounded; return b
    }
    private func label(_ text: String, small: Bool = false) -> NSTextField {
        let l = NSTextField(wrappingLabelWithString: text); l.font = .systemFont(ofSize: small ? 11 : 13)
        l.textColor = small ? .secondaryLabelColor : .labelColor; return l
    }
    private func build() {
        let config = WKWebViewConfiguration(); config.websiteDataStore = .nonPersistent()
        let controller = WKUserContentController()
        controller.add(self, contentWorld: .defaultClient, name: "relayPreview")
        controller.addUserScript(WKUserScript(source: Self.overlayJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        config.userContentController = controller
        if Bridge.testMode, #available(macOS 14.0, *) { config.preferences.inactiveSchedulingPolicy = .none }
        webView = WKWebView(frame: .zero, configuration: config); webView.navigationDelegate = self
        root = NSView(); root.wantsLayer = true
        root.layer?.backgroundColor = NSColor(red: 0.065, green: 0.078, blue: 0.068, alpha: 1).cgColor
        container = NSView(); container.wantsLayer = true
        container.layer?.backgroundColor = NSColor(red: 0.065, green: 0.078, blue: 0.068, alpha: 1).cgColor
        pageFrame = NSView(); pageFrame.wantsLayer = true
        pageFrame.layer?.backgroundColor = NSColor(white: 0.10, alpha: 1).cgColor
        pageFrame.layer?.borderColor = NSColor(white: 1, alpha: 0.14).cgColor
        pageFrame.layer?.borderWidth = 1; pageFrame.layer?.cornerRadius = 10; pageFrame.layer?.masksToBounds = true
        pageFrame.addSubview(webView); container.addSubview(pageFrame)
        let toolbar = NSVisualEffectView(); toolbar.material = .headerView; toolbar.blendingMode = .withinWindow; toolbar.state = .active
        bar = toolbar; bar.wantsLayer = true
        bar.layer?.backgroundColor = NSColor(red: 0.08, green: 0.13, blue: 0.095, alpha: 0.82).cgColor
        titleLabel = label("Preview"); titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        pageLabel = NSTextField(labelWithString: (target as NSString).lastPathComponent)
        pageLabel.font = .systemFont(ofSize: 11); pageLabel.textColor = .secondaryLabelColor
        pageLabel.lineBreakMode = .byTruncatingMiddle; pageLabel.toolTip = target; pageLabel.setAccessibilityLabel("Current preview page")
        modeControl = NSSegmentedControl(labels: ["Browse", "Edit"], trackingMode: .selectOne, target: self, action: #selector(modeChanged))
        modeControl.segmentStyle = .rounded; modeControl.selectedSegment = 0; modeControl.setAccessibilityLabel("Preview interaction mode")
        sizeControl = NSSegmentedControl(labels: ["Desktop", "Tablet", "Mobile"], trackingMode: .selectOne, target: self, action: #selector(changeViewport(_:)))
        sizeControl.segmentStyle = .rounded; sizeControl.selectedSegment = 0; sizeControl.setAccessibilityLabel("Preview viewport")
        reloadButton = button("", #selector(reload)); reloadButton.image = NSImage(systemSymbolName: "arrow.clockwise", accessibilityDescription: "Reload preview")
        reloadButton.toolTip = "Reload preview"; reloadButton.setAccessibilityLabel("Reload preview")
        externalButton = button("", #selector(openInBrowser)); externalButton.image = NSImage(systemSymbolName: "arrow.up.right.square", accessibilityDescription: "Open in browser")
        externalButton.toolTip = "Open preview in browser"; externalButton.setAccessibilityLabel("Open preview in browser")
        changesButton = button("Changes · 0", #selector(toggleEditor)); changesButton.toolTip = "Show or hide queued changes"; changesButton.setAccessibilityLabel("Show or hide edit changes")
        for v in [titleLabel!, pageLabel!, sizeControl!, modeControl!, reloadButton!, externalButton!, changesButton!] { bar.addSubview(v) }
        let glass = NSVisualEffectView(); glass.material = .hudWindow; glass.blendingMode = .withinWindow; glass.state = .active
        panel = glass; panel.appearance = NSAppearance(named: .darkAqua); panel.wantsLayer = true
        panel.layer?.backgroundColor = NSColor(red: 0.08, green: 0.15, blue: 0.10, alpha: 0.72).cgColor
        panel.layer?.borderColor = NSColor(white: 1, alpha: 0.10).cgColor; panel.layer?.borderWidth = 1
        panelTitle = label("Edit changes"); panelTitle.font = .systemFont(ofSize: 13, weight: .semibold)
        instructionLabel = label("What should change?"); instructionLabel.font = .systemFont(ofSize: 12, weight: .medium)
        agentLabel = label("Coding agent", small: true); accessLabel = label("File access", small: true)
        editorBodyScroll = NSScrollView(); editorBodyScroll.drawsBackground = false; editorBodyScroll.hasVerticalScroller = true; editorBodyScroll.autohidesScrollers = true
        editorBody = NSView(); editorBodyScroll.documentView = editorBody
        footerView = NSView(); footerView.wantsLayer = true
        footerView.layer?.backgroundColor = NSColor(red: 0.075, green: 0.13, blue: 0.09, alpha: 0.94).cgColor
        selectionLabel = label("Select something on the page. Its location will stay attached to your change.")
        selectionLabel.setAccessibilityIdentifier("preview-selection")
        folderLabel = label("Changes will be written to:\n\(workingFolder)", small: true); folderLabel.isSelectable = true
        instruction = NSTextView(); instruction.isRichText = false; instruction.font = .systemFont(ofSize: 13)
        instruction.isAutomaticQuoteSubstitutionEnabled = false; instruction.delegate = self
        instruction.setAccessibilityLabel("What should change?"); instruction.setAccessibilityIdentifier("preview-instruction")
        instructionScroll = NSScrollView(); instructionScroll.documentView = instruction; instructionScroll.hasVerticalScroller = true
        instructionScroll.borderType = .noBorder; instructionScroll.wantsLayer = true
        instructionScroll.layer?.cornerRadius = 10; instructionScroll.layer?.borderWidth = 1
        instructionScroll.layer?.borderColor = NSColor(white: 1, alpha: 0.17).cgColor
        instruction.backgroundColor = NSColor(red: 0.055, green: 0.09, blue: 0.065, alpha: 1)
        instruction.textContainerInset = NSSize(width: 8, height: 8); instruction.isVerticallyResizable = true; instruction.autoresizingMask = [.width]
        addButton = button("Add change", #selector(saveChange)); addButton.setAccessibilityIdentifier("preview-add-change")
        cancelButton = button("Cancel edit", #selector(cancelEditing)); cancelButton.isHidden = true
        queueLabel = label("Changes · 0")
        queueScroll = NSScrollView(); queueScroll.hasVerticalScroller = false; queueScroll.drawsBackground = false
        agentMenu = NSPopUpButton(); agentMenu.setAccessibilityLabel("Agent to apply changes"); agentMenu.setAccessibilityIdentifier("preview-agent")
        accessMenu = NSPopUpButton(); accessMenu.addItems(withTitles: ["Read only", "Edit files", "Run commands"])
        accessMenu.target = self; accessMenu.action = #selector(accessChanged); accessMenu.setAccessibilityLabel("File access for preview changes")
        accessMenu.setAccessibilityIdentifier("preview-access"); accessMenu.toolTip = "Source folder: \(workingFolder)"; accessMenu.setAccessibilityHelp("Changes apply to \(workingFolder)")
        applyButton = button("Apply changes", #selector(applyChanges)); applyButton.setAccessibilityIdentifier("preview-apply")
        statusLabel = label("Select a part of the page, then describe the change. Files are edited by the selected agent.", small: true)
        statusLabel.setAccessibilityIdentifier("preview-status")
        applyButton.bezelColor = NSColor(red: 0.73, green: 0.88, blue: 0.39, alpha: 1)
        applyButton.contentTintColor = NSColor(red: 0.10, green: 0.16, blue: 0.06, alpha: 1)
        for v in [selectionLabel!, instructionLabel!, instructionScroll!, addButton!, cancelButton!, queueLabel!, queueScroll!] { editorBody.addSubview(v) }
        for v in [folderLabel!, agentLabel!, accessLabel!, agentMenu!, accessMenu!, applyButton!, statusLabel!] { footerView.addSubview(v) }
        for v in [panelTitle!, editorBodyScroll!, footerView!] { panel.addSubview(v) }
        for v in [container!, panel!, bar!] { root.addSubview(v) }
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .darkAqua)
        window.title = "Preview · \((target as NSString).lastPathComponent)"; window.minSize = NSSize(width: 520, height: 420)
        window.contentView = root; window.isReleasedWhenClosed = false; window.delegate = self; window.center()
        root.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(layoutPreview), name: NSView.frameDidChangeNotification, object: root)
        layoutPreview(); load(); refresh()
    }
    func show() { window.makeKeyAndOrderFront(nil) }
    private func load() {
        if let fileURL, let readAccess { webView.loadFileURL(fileURL, allowingReadAccessTo: readAccess) }
        else if let webURL { webView.load(URLRequest(url: webURL)) }
    }
    @objc func reload() { reloads += 1; webView.reloadFromOrigin() }
    @objc private func modeChanged() { setCommentMode(modeControl.selectedSegment == 1) }
    func setCommentMode(_ on: Bool) {
        if on && !editMode { editorCollapsed = false }
        editMode = on; modeControl.selectedSegment = on ? 1 : 0
        overlay("window.__relaySetCommentMode && window.__relaySetCommentMode(\(on))")
        if on, let id = editingId, let c = comments.first(where: { $0.id == id }) {
            overlay("window.__relayFocusRequest && window.__relayFocusRequest(\(Self.jsString(c.selector)), \(Self.jsString(c.page)))")
        }
        layoutPreview()
    }
    private func overlay(_ script: String) { webView.evaluateJavaScript(script, in: nil, in: .defaultClient) { _ in } }
    @objc private func changeViewport(_ sender: NSSegmentedControl) {
        viewport = ["desktop", "tablet", "mobile"][max(0, min(2, sender.selectedSegment))]; layoutPreview()
    }
    @objc private func toggleEditor() {
        if !editMode { setCommentMode(true) } else { editorCollapsed.toggle(); layoutPreview() }
    }
    @objc private func layoutPreview() {
        guard root != nil else { return }
        let b = root.bounds, compact = b.width < 900 || b.height < 650, narrowToolbar = b.width < 960
        let header: CGFloat = narrowToolbar ? 90 : 66
        bar.frame = NSRect(x: 0, y: b.height - header, width: b.width, height: header)
        titleLabel.frame = NSRect(x: 16, y: header - 29, width: 130, height: 21)
        let leftWidth = narrowToolbar ? max(112, b.width - 330) : max(150, min(250, b.width - 640))
        pageLabel.frame = NSRect(x: 16, y: header - 48, width: leftWidth, height: 16)
        modeControl.frame = NSRect(x: b.width - 144, y: header - 42, width: 128, height: 30)
        externalButton.frame = NSRect(x: b.width - 184, y: header - 42, width: 32, height: 30)
        reloadButton.frame = NSRect(x: b.width - 222, y: header - 42, width: 32, height: 30)
        changesButton.isHidden = !editMode
        if narrowToolbar {
            sizeControl.frame = NSRect(x: 16, y: 9, width: 214, height: 28)
            changesButton.frame = NSRect(x: b.width - 144, y: 9, width: 128, height: 28)
        } else {
            sizeControl.frame = NSRect(x: (b.width - 214) / 2, y: 20, width: 214, height: 28)
            changesButton.frame = NSRect(x: b.width - 354, y: 20, width: 124, height: 28)
        }
        let showing = editMode && !editorCollapsed
        panel.isHidden = !showing
        let ph: CGFloat = showing && compact ? min(360, max(200, b.height - header - 70)) : 0
        let pw: CGFloat = showing && !compact ? 304 : 0
        container.frame = NSRect(x: 0, y: ph, width: b.width - pw, height: max(64, b.height - header - ph))
        if showing {
            panel.frame = compact ? NSRect(x: 0, y: 0, width: b.width, height: ph) : NSRect(x: b.width - pw, y: 0, width: pw, height: b.height - header)
            layoutPanel(compact: compact)
        }
        let cb = container.bounds, desired: CGFloat = viewport == "mobile" ? 390 : viewport == "tablet" ? 820 : cb.width - 26
        let width = max(100, min(desired, cb.width - 26))
        pageFrame.frame = NSRect(x: (cb.width - width - 2) / 2, y: 12, width: width + 2, height: max(30, cb.height - 24))
        webView.frame = NSRect(x: 1, y: 1, width: width, height: max(28, pageFrame.bounds.height - 2))
        changesButton.state = showing ? .on : .off
        changesButton.setAccessibilityValue(showing ? "Changes shown" : "Changes hidden")
        changesButton.toolTip = showing ? "Hide changes and expand the page" : "Show queued changes"
    }
    private func layoutPanel(compact: Bool) {
        let b = panel.bounds, inset: CGFloat = 14, w = b.width - 28
        let oldVisible = editorBodyScroll.contentView.bounds
        let distanceFromTop = max(0, editorBody.bounds.height - oldVisible.maxY)
        let footer: CGFloat = compact ? 104 : 166
        panelTitle.frame = NSRect(x: inset, y: b.height - 31, width: w, height: 20)
        editorBodyScroll.frame = NSRect(x: 0, y: footer, width: b.width, height: max(50, b.height - footer - 36))
        footerView.frame = NSRect(x: 0, y: 0, width: b.width, height: footer)
        let pending = comments.filter { $0.status == "open" || $0.status == "applying" }
        let queueHeight = CGFloat(max(1, pending.count)) * 112
        let height = max(editorBodyScroll.contentSize.height, 276 + queueHeight)
        editorBody.frame = NSRect(x: 0, y: 0, width: editorBodyScroll.contentSize.width, height: height)
        let contentWidth = max(150, editorBodyScroll.contentSize.width - 28)
        selectionLabel.frame = NSRect(x: inset, y: height - 64, width: contentWidth, height: 58)
        instructionLabel.frame = NSRect(x: inset, y: height - 92, width: contentWidth, height: 20)
        instructionScroll.frame = NSRect(x: inset, y: height - 192, width: contentWidth, height: 92)
        addButton.frame = NSRect(x: inset, y: height - 230, width: 128, height: 30)
        cancelButton.frame = NSRect(x: inset + 134, y: height - 230, width: max(86, contentWidth - 134), height: 30)
        queueLabel.frame = NSRect(x: inset, y: height - 264, width: contentWidth, height: 22)
        queueScroll.frame = NSRect(x: inset, y: 0, width: contentWidth, height: queueHeight)
        let col = (w - 10) / 2
        folderLabel.isHidden = compact; agentLabel.isHidden = compact; accessLabel.isHidden = compact
        if !compact { folderLabel.frame = NSRect(x: inset, y: 120, width: w, height: 38) }
        agentLabel.frame = NSRect(x: inset, y: 96, width: col, height: 14)
        accessLabel.frame = NSRect(x: inset + col + 10, y: 96, width: col, height: 14)
        agentMenu.frame = NSRect(x: inset, y: 66, width: col, height: 28)
        accessMenu.frame = NSRect(x: inset + col + 10, y: 66, width: col, height: 28)
        applyButton.frame = NSRect(x: inset, y: 31, width: w, height: 32)
        statusLabel.frame = NSRect(x: inset, y: 2, width: w, height: 28)
        instruction.frame.size.width = instructionScroll.contentSize.width
        drawQueue()
        let offset = editorScrollInitialized ? distanceFromTop : 0
        editorBodyScroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, height - editorBodyScroll.contentSize.height - offset)))
        editorBodyScroll.reflectScrolledClipView(editorBodyScroll.contentView)
        editorScrollInitialized = true
    }
    func refresh() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let state = try await onState()
                comments = state.comments.filter { $0.target == self.target && ($0.workingFolder.map(Orchestrator.canonical) ?? self.workingFolder) == Orchestrator.canonical(self.workingFolder) }
                if activeRun == nil, let running = comments.first(where: { $0.status == "applying" }), let id = running.sentInRun {
                    activeRun = id; busy = true; statusLabel.stringValue = "Applying source changes…"
                }
                let chosen = agentMenu.selectedItem?.representedObject as? String
                agentMenu.removeAllItems()
                for a in state.agents { agentMenu.addItem(withTitle: a.name); agentMenu.lastItem?.representedObject = a.id }
                if let index = agentMenu.itemArray.firstIndex(where: { $0.representedObject as? String == chosen }) { agentMenu.selectItem(at: index) }
                if !initialized { accessMenu.selectItem(at: ["read", "edit", "full"].firstIndex(of: state.permission) ?? 0); initialized = true }
                layoutPreview(); updateButtons()
            } catch { statusLabel.stringValue = error.localizedDescription }
        }
    }
    private func drawQueue() {
        guard queueScroll != nil else { return }
        let pending = comments.filter { $0.status == "open" || $0.status == "applying" }
        queueLabel.stringValue = "Changes · \(pending.count)"
        changesButton.title = "Changes · \(pending.count)"
        let width = max(150, queueScroll.contentSize.width), doc = NSView(frame: NSRect(x: 0, y: 0, width: width, height: CGFloat(max(1, pending.count)) * 112))
        if pending.isEmpty {
            let empty = label("No changes queued yet. Select a part of the page and describe what you want.", small: true)
            empty.frame = NSRect(x: 10, y: 22, width: width - 20, height: 72); doc.addSubview(empty)
        }
        for (i, c) in pending.enumerated() {
            let y = doc.bounds.height - CGFloat(i + 1) * 112
            let card = NSView(frame: NSRect(x: 0, y: y + 5, width: width, height: 102)); card.wantsLayer = true
            card.layer?.cornerRadius = 10; card.layer?.backgroundColor = NSColor(white: 1, alpha: 0.035).cgColor
            let whereLabel = NSTextField(labelWithString: String(c.element.prefix(90))); whereLabel.font = .systemFont(ofSize: 11, weight: .medium)
            whereLabel.textColor = .secondaryLabelColor; whereLabel.lineBreakMode = .byTruncatingTail
            whereLabel.frame = NSRect(x: 10, y: 77, width: width - 20, height: 16); card.addSubview(whereLabel)
            let text = label(c.note); text.toolTip = c.note; text.frame = NSRect(x: 10, y: 34, width: width - 20, height: 38); card.addSubview(text)
            let edit = button(c.status == "applying" ? "Applying…" : "Edit", #selector(editQueued(_:))); edit.identifier = NSUserInterfaceItemIdentifier(c.id)
            edit.frame = NSRect(x: 6, y: 4, width: 74, height: 26); edit.isBordered = false; edit.isEnabled = c.status == "open" && !busy; card.addSubview(edit)
            let remove = button("Remove", #selector(removeQueued(_:))); remove.identifier = NSUserInterfaceItemIdentifier(c.id)
            remove.frame = NSRect(x: width - 80, y: 4, width: 74, height: 26); remove.isBordered = false; remove.isEnabled = c.status == "open" && !busy; card.addSubview(remove)
            doc.addSubview(card)
        }
        queueScroll.documentView = doc
    }
    func textDidChange(_ notification: Notification) { updateButtons() }
    private func updateButtons() {
        let open = comments.filter { $0.status == "open" }
        addButton.title = editingId == nil ? "Add change" : "Save request"
        addButton.isEnabled = !busy && (selected != nil || editingId != nil) && !instruction.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        cancelButton.isHidden = editingId == nil
        applyButton.title = activeRun != nil ? "Stop applying" : busy ? "Starting…" : "Apply \(open.count) change\(open.count == 1 ? "" : "s")"
        applyButton.isEnabled = activeRun != nil || (!busy && editingId == nil && !open.isEmpty && agentMenu.numberOfItems > 0 && accessMenu.indexOfSelectedItem > 0)
        agentMenu.isEnabled = !busy; accessMenu.isEnabled = !busy
    }
    @objc private func accessChanged() {
        if accessMenu.indexOfSelectedItem == 0 { statusLabel.stringValue = "Read only. Choose Edit files explicitly to let an agent change this folder." }
        else { statusLabel.stringValue = "Apply writes source files in \((workingFolder as NSString).lastPathComponent), using the selected access." }
        updateButtons()
    }
    @objc private func cancelEditing() { editingId = nil; instruction.string = ""; overlay("window.__relaySetSelectionLocked(false)"); updateButtons() }
    @objc private func editQueued(_ sender: NSButton) {
        guard let c = comments.first(where: { $0.id == sender.identifier?.rawValue }), c.status == "open" else { return }
        editingId = c.id; instruction.string = c.note; overlay("window.__relayFocusRequest(\(Self.jsString(c.selector)), \(Self.jsString(c.page)))"); selectionLabel.stringValue = "\(c.element)\n\(c.page)"; updateButtons(); window.makeFirstResponder(instruction)
    }
    @objc private func removeQueued(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        do { try onDelete(id); if editingId == id { cancelEditing() }; refresh() } catch { statusLabel.stringValue = error.localizedDescription }
    }
    @objc private func saveChange() {
        let note = instruction.string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty, note.count <= 2000 else { statusLabel.stringValue = "Keep each change within 2,000 characters."; return }
        if let id = editingId {
            do { try onUpdate(id, note); editingId = nil; instruction.string = ""; overlay("window.__relaySetSelectionLocked(false)"); refresh(); updateButtons() } catch { statusLabel.stringValue = error.localizedDescription }
        } else if let selection = selected { add(selection, note: note) }
    }
    private func add(_ selection: Selection, note: String) {
        guard !busy else { return }; busy = true; updateButtons()
        Task { @MainActor in
            let id = newId("cmt")
            _ = try? await webView.evaluateJavaScript("window.__relaySelectionVisible(false)", in: nil, contentWorld: .defaultClient)
            let shot = selection.sensitive ? nil : await snapshot(around: selection.rect, id: id)
            overlay("window.__relaySelectionVisible(true)")
            let comment = PreviewComment(id: id, target: target, page: selection.page, selector: selection.selector, element: selection.element, note: note, screenshot: shot, viewport: viewport, status: "open", sentInRun: nil, createdAt: now(), workingFolder: workingFolder)
            do { try onComment(comment); instruction.string = ""; statusLabel.stringValue = "Change queued. Source files change only when you press Apply."; refresh() }
            catch { if let shot { try? FileManager.default.removeItem(atPath: shot) }; statusLabel.stringValue = error.localizedDescription }
            busy = false; updateButtons()
        }
    }
    @objc private func applyChanges() {
        if let activeRun { onStop(activeRun); statusLabel.stringValue = "Stopping… Your queued changes will be kept."; return }
        guard !busy, accessMenu.indexOfSelectedItem > 0, let agent = agentMenu.selectedItem?.representedObject as? String else { return }
        let ids = comments.filter { $0.status == "open" }.map(\.id); guard !ids.isEmpty else { return }
        busy = true; statusLabel.stringValue = "Starting changes in the pinned working folder…"; updateButtons()
        Task { @MainActor in
            do { activeRun = try await onApply(ids, agent, ["read", "edit", "full"][accessMenu.indexOfSelectedItem]); statusLabel.stringValue = "Applying source changes with \(agentMenu.titleOfSelectedItem ?? agent)…"; refresh() }
            catch { busy = false; statusLabel.stringValue = error.localizedDescription }
            updateButtons()
        }
    }
    func runFinished(_ run: Run) {
        guard run.workingFolder.map(Orchestrator.canonical) == Orchestrator.canonical(workingFolder) else { return }
        let succeeded = PreviewChanges.confirmed(run)
        if activeRun == run.id {
            activeRun = nil; busy = false
            statusLabel.stringValue = succeeded ? "Applied to source files. Preview reloaded." : "Changes weren't confirmed: \(run.error ?? run.steps.first(where: { $0.outcome != "completed" })?.outcomeReason ?? run.status). Requests are kept for retry."
            refresh(); updateButtons()
        }
        if succeeded { reload() }
    }
    @objc private func openInBrowser() { if let url = webView.url, allows(url) { NSWorkspace.shared.open(url) } }
    func windowWillClose(_ notification: Notification) { onClose() }

    private func allows(_ url: URL) -> Bool {
        if url.isFileURL, let readAccess { return url.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(readAccess.resolvingSymlinksInPath().standardizedFileURL.path + "/") }
        if let webURL { return url.scheme == webURL.scheme && url.host == webURL.host && url.port == webURL.port && url.user == nil && url.password == nil }
        return false
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        if allows(url) { return decisionHandler(.allow) }
        if ["http", "https"].contains(url.scheme ?? ""), navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        selected = nil; if editingId == nil { selectionLabel.stringValue = "Select an element on the page. Your draft is kept." }
        pageLabel.stringValue = webView.url?.lastPathComponent.nilIfEmpty ?? webView.title?.nilIfEmpty ?? "Local preview"
        pageLabel.toolTip = webView.url?.absoluteString ?? target
        setCommentMode(editMode); updateButtons()
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.world == .defaultClient, message.frameInfo.isMainFrame,
              let current = webView.url, allows(current), let frameURL = message.frameInfo.request.url, allows(frameURL),
              let body = message.body as? [String: Any], let op = body["op"] as? String else { return }
        if op == "clear" || op == "missing" { selected = nil; if editingId == nil { selectionLabel.stringValue = op == "missing" ? "That element is no longer on the page. Select it again; your draft is kept." : "Selection cleared. Your draft is kept." }; updateButtons(); return }
        guard ["select", "comment"].contains(op), let selector = body["selector"] as? String, !selector.isEmpty, selector.count <= 1500,
              let element = body["element"] as? String, element.count <= 300,
              let href = body["href"] as? String, href.count <= 4096, let pageURL = URL(string: href), allows(pageURL),
              pageURL.deletingFragment.absoluteString == current.deletingFragment.absoluteString,
              let r = body["rect"] as? [String: Any], let x = r["x"] as? Double, let y = r["y"] as? Double,
              let w = r["w"] as? Double, let h = r["h"] as? Double,
              [x,y,w,h].allSatisfy({ $0.isFinite && abs($0) < 1_000_000 }), w > 0, h > 0 else { return }
        let selection = Selection(selector: selector, element: element, page: pageURL.isFileURL ? pageURL.path : pageURL.path + (pageURL.fragment.map { "#" + $0 } ?? ""), rect: CGRect(x:x,y:y,width:w,height:h), sensitive: body["sensitive"] as? Bool ?? true)
        if op == "comment", let note = body["note"] as? String, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, note.count <= 2000 { add(selection, note: note); return }
        selected = selection; if editingId == nil { selectionLabel.stringValue = "\(element)\n\(selection.page)" }; updateButtons()
    }
    private func snapshot(around rect: CGRect, id: String) async -> String? {
        let area = rect.intersection(webView.bounds)
        guard !area.isNull, area.width >= 2, area.height >= 2 else { return nil }
        let config = WKSnapshotConfiguration(); config.rect = area; config.snapshotWidth = NSNumber(value: min(900, area.width))
        guard let image = try? await webView.takeSnapshot(configuration: config), let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]), png.count <= 5_000_000 else { return nil }
        do { try FileManager.default.createDirectory(at: shotsDir, withIntermediateDirectories: true); let file = shotsDir.appendingPathComponent("\(id).png"); try png.write(to:file,options:.atomic); return file.path } catch { return nil }
    }
    func testComment(selector: String, note: String) async throws {
        _ = try await webView.evaluateJavaScript("window.__relayCommentOn(\(Self.jsString(selector)), \(Self.jsString(note)))", in:nil,contentWorld:.defaultClient)
    }
    /// Self-test: the agent menu as the user sees it, then press Apply with one of its entries and an access level.
    func testAgentChoices() -> [String] { agentMenu.itemArray.compactMap { $0.representedObject as? String } }
    func testApply(agent: String, access: String) -> Bool {
        guard let i = agentMenu.itemArray.firstIndex(where: { $0.representedObject as? String == agent }), let a = ["read", "edit", "full"].firstIndex(of: access) else { return false }
        agentMenu.selectItem(at: i); accessMenu.selectItem(at: a); updateButtons()
        guard applyButton.isEnabled else { return false }
        applyChanges(); return true
    }
    func testStatusText() -> String { statusLabel.stringValue }
    func testPageText(_ selector: String) async -> String { (try? await webView.evaluateJavaScript("(document.querySelector(\(Self.jsString(selector)))||{}).textContent||''", in: nil, contentWorld: .defaultClient)) as? String ?? "" }
    func testPageCanPost() async -> Bool { (try? await webView.evaluateJavaScript("!!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.relayPreview)",in:nil,contentWorld:.page)) as? Bool ?? false }
    static func jsString(_ s: String) -> String { String(data:try! JSONSerialization.data(withJSONObject:[s]),encoding:.utf8)!.dropFirst().dropLast().description }

    static let overlayJS = #"""
    (() => {
      if (window.__relaySetCommentMode) return;
      let on=false, selected=null, hover=null, visible=true, scheduled=false, locked=false;
      const box=document.createElement('div'), hint=document.createElement('div');
      box.dataset.relayPreviewOverlay=''; hint.dataset.relayPreviewOverlay='';
      box.style.cssText='position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #d6f578;background:rgba(214,245,120,.07);box-sizing:border-box;border-radius:3px;display:none';
      hint.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;background:#24371c;color:#eff7e8;font:11px -apple-system,system-ui;padding:4px 7px;border-radius:4px;display:none';
      document.documentElement.append(box,hint);
      const sensitive=el=>!!el.closest('input,textarea,select,[contenteditable="true"]') || !!el.querySelector('input,textarea,select,[contenteditable="true"]');
      const describe=el=>el.tagName.toLowerCase()+(el.id?'#'+el.id.slice(0,70):'')+' '+(sensitive(el)?'(form field; value omitted)':(el.innerText||el.getAttribute('alt')||'').trim().replace(/\s+/g,' ').slice(0,150));
      const selectorFor=el=>{
        const parts=[];
        for(let n=el;n&&n.nodeType===1;n=n.parentElement){
          if(n.id){const s='#'+CSS.escape(n.id);try{if(document.querySelectorAll(s).length===1){parts.unshift(s);break;}}catch{}}
          const siblings=n.parentElement?[...n.parentElement.children].filter(c=>c.tagName===n.tagName):[n];
          parts.unshift(n.tagName.toLowerCase()+':nth-of-type('+(siblings.indexOf(n)+1)+')');
          if(parts.join(' > ').length>1400)throw Error('Element selector is too deep; select its parent.');
        }
        const s=parts.join(' > ');if(document.querySelector(s)!==el)throw Error('Element could not be identified safely.');return s;
      };
      const send=(el,op,note)=>{const r=el.getBoundingClientRect();window.webkit.messageHandlers.relayPreview.postMessage({op,selector:selectorFor(el),element:describe(el).slice(0,300),href:location.href,sensitive:sensitive(el),note,rect:{x:r.left,y:r.top,w:r.width,h:r.height}});};
      const draw=()=>{scheduled=false;if(selected&&!selected.isConnected){selected=null;window.webkit.messageHandlers.relayPreview.postMessage({op:'missing'});}const el=selected||hover;if(!on||!visible||!el||!el.isConnected){box.style.display=hint.style.display='none';return;}const r=el.getBoundingClientRect();if(r.width<=0||r.height<=0){box.style.display=hint.style.display='none';return;}Object.assign(box.style,{display:'block',left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px',opacity:selected?'1':'.45'});hint.textContent=selected?describe(el):'Click to select';Object.assign(hint.style,{display:'block',left:Math.max(4,Math.min(r.left,innerWidth-220))+'px',top:Math.max(4,Math.min(r.top-26,innerHeight-28))+'px'});if(selected)send(selected,'select');};
      const schedule=()=>{if(!scheduled){scheduled=true;requestAnimationFrame(draw);}};
      document.addEventListener('mousemove',e=>{if(on&&!selected&&e.target instanceof Element&&!e.target.closest('[data-relay-preview-overlay]')){hover=e.target;schedule();}},true);
      document.addEventListener('click',e=>{if(!on||!(e.target instanceof Element)||e.target.closest('[data-relay-preview-overlay]'))return;e.preventDefault();e.stopImmediatePropagation();if(!locked){selected=e.target;hover=null;schedule();}},true);
      document.addEventListener('keydown',e=>{if(!on||e.key!=='Escape')return;e.preventDefault();e.stopImmediatePropagation();selected=hover=null;window.webkit.messageHandlers.relayPreview.postMessage({op:'clear'});schedule();},true);
      for(const type of ['pointerdown','pointerup','mousedown','mouseup','dblclick','submit'])document.addEventListener(type,e=>{if(on){e.preventDefault();e.stopImmediatePropagation();}},true);
      new MutationObserver(records=>{if(records.some(r=>!(r.target instanceof Element)||!r.target.closest('[data-relay-preview-overlay]')))schedule();}).observe(document.documentElement,{childList:true,subtree:true});
      addEventListener('scroll',schedule,true);addEventListener('resize',schedule);new ResizeObserver(schedule).observe(document.documentElement);
      window.__relaySetSelectionLocked=v=>{locked=!!v;};
      window.__relayFocusRequest=(selector,page)=>{locked=true;selected=hover=null;if(page===decodeURIComponent(location.pathname)||page===decodeURIComponent(location.pathname)+location.hash){try{selected=document.querySelector(selector);}catch{}}if(!selected)window.webkit.messageHandlers.relayPreview.postMessage({op:'missing'});schedule();};
      window.__relaySetCommentMode=v=>{on=!!v;document.documentElement.style.cursor=on?'crosshair':'';schedule();};
      window.__relaySelectionVisible=v=>{visible=!!v;draw();};
      window.__relayCommentOn=(selector,note)=>{const el=document.querySelector(selector);if(!el)throw Error('No element '+selector);send(el,'comment',note);};
    })();
    """#
}

private extension URL {
    var deletingFragment: URL { var parts=URLComponents(url:self,resolvingAgainstBaseURL:false); parts?.fragment=nil; return parts?.url ?? self }
}

/// A successful provider turn alone cannot mark visual requests as applied.
enum PreviewChanges {
    static func requireWritable(_ permission: String) throws {
        guard ["edit", "full"].contains(permission) else { throw BridgeError("Read only: choose Edit files explicitly before applying preview changes.") }
    }
    static func confirmed(_ run: Run) -> Bool {
        run.status == "done" && run.steps.contains { $0.status == "done" && $0.outcome == "completed" && !($0.files ?? []).isEmpty }
    }
}
