import AppKit
import Foundation

/// Gets an agent ready: install it, sign it in, start it or fetch a model, and check that it really answers.
/// Commands come only from this file, never from the web page.
@MainActor
final class AgentSetup {
    struct Action { let kind: String; let label: String; let command: String?; let url: String? }

    private let store: Store
    private let registry: AgentRegistry
    private var tests: [String: AgentAdapter] = [:]

    init(store: Store, registry: AgentRegistry) {
        self.store = store
        self.registry = registry
    }

    /// The one next step that gets this agent working, if there is one.
    func action(for a: AgentStatus) -> Action? {
        if a.ready { return nil }
        let brew = Executables.find("brew"), npm = Executables.find("npm")
        switch a.id {
        case "claude":
            return a.installed
                ? Action(kind: "signin", label: "Sign in", command: "\(quoted(a.path ?? "claude")) auth login", url: nil)
                : Action(kind: "install", label: "Install", command: "curl -fsSL https://claude.ai/install.sh | bash", url: nil)
        case "codex":
            if a.installed { return Action(kind: "signin", label: "Sign in", command: "\(quoted(a.path ?? "codex")) login", url: nil) }
            if let brew { return Action(kind: "install", label: "Install", command: "\(quoted(brew)) install --cask codex", url: nil) }
            if let npm { return Action(kind: "install", label: "Install", command: "\(quoted(npm)) install -g @openai/codex", url: nil) }
            return Action(kind: "download", label: "Get it", command: nil, url: a.installURL)
        case "gemini":
            // Gemini CLI has no separate login command: starting it asks to sign in with Google the first time.
            if a.installed { return Action(kind: "signin", label: "Sign in", command: quoted(a.path ?? "gemini"), url: nil) }
            if let brew { return Action(kind: "install", label: "Install", command: "\(quoted(brew)) install gemini-cli", url: nil) }
            if let npm { return Action(kind: "install", label: "Install", command: "\(quoted(npm)) install -g @google/gemini-cli", url: nil) }
            return Action(kind: "download", label: "Get it", command: nil, url: a.installURL)
        case "ollama":
            if a.installed && a.detail.hasPrefix("Running") {
                let ollama = Executables.find("ollama") ?? "ollama"
                return Action(kind: "model", label: "Get a model", command: "\(quoted(ollama)) pull llama3.2", url: nil)
            }
            if a.installed { return Action(kind: "start", label: "Start Ollama", command: nil, url: nil) }
            return Action(kind: "download", label: "Get it", command: nil, url: a.installURL ?? "https://ollama.com/download")
        default:
            if a.kind == "app", !a.installed, let url = a.installURL { return Action(kind: "download", label: "Get it", command: nil, url: url) }
            return nil
        }
    }

    /// Runs the agent's next setup step. Returns a sentence for the user.
    func perform(_ id: String) async throws -> String {
        guard let status = await registry.detectAll().first(where: { $0.id == id }) else { throw BridgeError("Relay doesn't know that agent.") }
        if status.ready { return "\(status.name) is already ready." }
        guard let action = action(for: status) else { throw BridgeError("\(status.name) can't be set up from Relay on this Mac. \(status.detail)") }
        switch action.kind {
        case "start":
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.electron.ollama")
                    ?? ["/Applications/Ollama.app"].map({ URL(fileURLWithPath: $0) }).first(where: { FileManager.default.fileExists(atPath: $0.path) }) else {
                throw BridgeError("Ollama's app wasn't found. Start it with `ollama serve` in Terminal.")
            }
            _ = try await NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration())
            return "Starting Ollama. Press Check again in a few seconds."
        case "download":
            guard let raw = action.url, let url = URL(string: raw), url.scheme == "https" else { throw BridgeError("There's no download page for \(status.name).") }
            NSWorkspace.shared.open(url)
            return "Opened the \(status.name) download page."
        default:
            guard let command = action.command else { throw BridgeError("Nothing to run for \(status.name).") }
            let title = "\(action.label) · \(status.name)"
            try openInTerminal(command: command, title: title, name: "\(action.kind)-\(id.replacingOccurrences(of: ":", with: "-"))")
            if action.kind == "signin" && id == "gemini" { return "Terminal opened Gemini CLI. Choose “Sign in with Google”, finish in your browser, then come back — Relay notices on its own." }
            return action.kind == "signin"
                ? "Terminal opened to sign in to \(status.name). Finish there — Relay connects it as soon as you're signed in."
                : "Terminal opened to \(action.label.lowercased()) \(status.name). When it finishes, press Check again."
        }
    }

    /// Sends a tiny prompt and reports whether a real answer came back.
    func test(_ id: String) async throws -> [String: Any] {
        guard !id.hasPrefix("handoff:") else { throw BridgeError("Desktop apps are used by hand, so there's nothing to test.") }
        guard tests[id] == nil else { throw BridgeError("A test for this agent is already running.") }
        let adapter = try registry.makeAdapter(id)
        tests[id] = adapter
        defer { tests.removeValue(forKey: id) }
        let folder = store.root.appendingPathComponent("workspace/_agent-check", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let request = AgentRequest(systemPrompt: "You are being checked by Relay. Answer in one short line.",
                                   prompt: "Reply with exactly: Relay check OK",
                                   cwd: folder, permission: "read", model: id == "claude" ? Orchestrator.defaultClaudeModel : nil, timeoutSeconds: 90)
        let started = Date()
        do {
            let result = try await adapter.run(request) { _ in }
            let reply = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
            var out: [String: Any] = ["ok": !reply.isEmpty, "seconds": Date().timeIntervalSince(started), "reply": String(reply.prefix(200))]
            if let model = result.model { out["model"] = model }
            if reply.isEmpty { out["error"] = "\(AgentRegistry.displayName(id)) ran but sent back no text." }
            else { ConnectionChecks.shared.record(id: id, path: Executables.find(id)) }
            out["checkedAt"] = now()
            return out
        } catch {
            return ["ok": false, "seconds": Date().timeIntervalSince(started), "error": error.localizedDescription]
        }
    }

    func cancelTests() { tests.values.forEach { $0.cancel() } }

    private func openInTerminal(command: String, title: String, name: String) throws {
        let folder = store.root.appendingPathComponent("setup", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let script = folder.appendingPathComponent("\(name).command")
        let body = """
        #!/bin/zsh -l
        clear
        echo "Relay · \(title.replacingOccurrences(of: "\"", with: ""))"
        echo
        echo "Running: \(command.replacingOccurrences(of: "\"", with: "\\\""))"
        echo
        \(command)
        code=$?
        echo
        if [ $code -eq 0 ]; then echo "Done. You can close this window and go back to Relay."; else echo "That stopped with an error (exit $code). The message above says why."; fi
        echo "You can close this window."

        """
        try body.write(to: script, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        let config = NSWorkspace.OpenConfiguration()
        if let terminal = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Terminal") {
            NSWorkspace.shared.open([script], withApplicationAt: terminal, configuration: config, completionHandler: nil)
        } else if !NSWorkspace.shared.open(script) {
            throw BridgeError("Relay couldn't open Terminal. Run this yourself: \(command)")
        }
    }

    private func quoted(_ path: String) -> String {
        path.contains(" ") ? "'\(path.replacingOccurrences(of: "'", with: "'\\''"))'" : path
    }
}


/// Successful user-run connection tests. Only metadata (agent, executable path, time) is kept; never credentials.
/// Used where an agent has no status command (Gemini CLI): a real answer within the last day counts as connected.
final class ConnectionChecks {
    static var shared = ConnectionChecks(file: nil)
    private let file: URL?
    private var entries: [String: [String: Any]] = [:]
    static let validFor: Double = 24 * 3600 * 1000

    init(file: URL?) {
        self.file = file
        if let file, let data = try? Data(contentsOf: file),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: Any]] { entries = obj }
    }

    func record(id: String, path: String?) {
        entries[id] = ["at": now(), "path": path ?? ""]
        guard let file, let data = try? JSONSerialization.data(withJSONObject: entries, options: [.prettyPrinted]) else { return }
        try? data.write(to: file, options: [.atomic])
    }

    /// When this agent last answered a test, if that was recent and from the same executable.
    func verified(path: String, id: String) -> Double? {
        guard let entry = entries[id], let at = entry["at"] as? Double, entry["path"] as? String == path,
              now() - at < ConnectionChecks.validFor else { return nil }
        return at
    }

    func clear() {
        entries = [:]
        if let file { try? FileManager.default.removeItem(at: file) }
    }

    static func ago(_ at: Double) -> String {
        let minutes = Int((now() - at) / 60000)
        return minutes < 1 ? "just now" : minutes < 60 ? "\(minutes) min ago" : "\(minutes / 60) h ago"
    }
}
