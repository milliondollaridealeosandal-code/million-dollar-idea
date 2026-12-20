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
        // API-key-only or unsupported sign-ins: no setup is offered here (never "Connect API" or a key field).
        if HandoffPolicy.blocked(a) { return nil }
        let provider = HandoffPolicy.providers[a.id]
        let brew = Executables.find("brew")
        switch a.id {
        case "claude":
            return a.installed
                ? Action(kind: "signin", label: "Sign in to \(provider ?? "Anthropic")", command: "\(quoted(a.path ?? "claude")) auth login --claudeai", url: nil)
                : Action(kind: "install", label: "Install", command: "curl -fsSL https://claude.ai/install.sh | bash", url: nil)
        case "codex":
            if a.installed { return Action(kind: "signin", label: "Sign in to \(provider ?? "OpenAI")", command: "\(quoted(a.path ?? "codex")) login", url: nil) }
            if let brew { return Action(kind: "install", label: "Install", command: "\(quoted(brew)) install --cask codex && codex login", url: nil) }
            return Action(kind: "install", label: "Install", command: installer("install-codex", Installers.codex), url: nil)
        case "gemini":
            // Gemini CLI has no separate login command: starting it asks to sign in with Google the first time.
            if a.installed { return Action(kind: "signin", label: "Sign in to \(provider ?? "Google")", command: quoted(a.path ?? "gemini"), url: nil) }
            return Action(kind: "install", label: "Install", command: installer("install-gemini", Installers.gemini), url: nil)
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
        case "connect":
            throw BridgeError("Paste your Manus API key into the Connect Manus form.")
        case "download":
            guard let raw = action.url, let url = URL(string: raw), url.scheme == "https" else { throw BridgeError("There's no download page for \(status.name).") }
            NSWorkspace.shared.open(url)
            return "Opened the \(status.name) download page."
        default:
            guard let command = action.command else { throw BridgeError("Nothing to run for \(status.name).") }
            let title = "\(action.label) · \(status.name)"
            try openInTerminal(command: command, title: title, name: "\(action.kind)-\(id.replacingOccurrences(of: ":", with: "-"))")
            if action.kind == "signin" && id == "gemini" { return "Terminal opened Gemini CLI. Choose “Sign in with Google” and finish in your browser. Gemini has no sign-in check, so then press Test connection here: it sends one small real request." }
            return action.kind == "signin"
                ? "Terminal opened to sign in to \(status.name). Finish there — Relay connects it as soon as you're signed in."
                : "Terminal opened to \(action.label.lowercased()) \(status.name). When it finishes, press Check again."
        }
    }

    /// Sends a tiny prompt and reports whether a real answer came back.
    func test(_ id: String) async throws -> [String: Any] {
        guard !id.hasPrefix("handoff:") else { throw BridgeError("Desktop apps are used by hand, so there's nothing to test.") }
        // A test request through an API key would be a paid call: refuse it for key-only and unsupported sign-ins.
        if let s = await registry.detectAll().first(where: { $0.id == id }), !HandoffPolicy.testAllowed(s) {
            throw BridgeError(HandoffPolicy.blocked(s) ? "Automatic handoff unavailable for \(s.name). \(s.handoffNote ?? "")"
                              : "Sign in to Google in Gemini CLI first (run gemini and choose “Sign in with Google”), then Test connection.")
        }
        if id == "manus" {
            // user.me checks the key without starting a task, so testing never spends Manus credits.
            guard let key = ManusAPI.key else { return ["ok": false, "seconds": 0, "error": "Manus isn't connected."] }
            let started = Date()
            do {
                let me = try await ManusAPI.whoAmI(key: key)
                ConnectionChecks.shared.setMeta("manus", ["name": me.name ?? "", "email": me.email ?? ""])
                return ["ok": true, "seconds": Date().timeIntervalSince(started), "reply": "Key accepted\(me.email.map { " for \($0)" } ?? "")", "model": "Manus API", "checkedAt": now()]
            } catch { return ["ok": false, "seconds": Date().timeIntervalSince(started), "error": error.localizedDescription] }
        }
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

    /// Writes an installer script into Relay's setup folder and returns the command that runs it.
    private func installer(_ name: String, _ body: String, args: String = "") -> String {
        let folder = store.root.appendingPathComponent("setup", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent("\(name).sh")
        try? body.write(to: file, atomically: true, encoding: .utf8)
        return "/bin/zsh \(quoted(file.path))\(args.isEmpty ? "" : " " + args)"
    }

    /// Installs every free command-line agent that's missing (Codex, Gemini CLI) in one Terminal window, then signs each in.
    /// Returns the ids it started installing, or a message when there's nothing to do.
    func installRecommended() async throws -> (ids: [String], message: String) {
        let statuses = await registry.detectAll()
        let missing = ["codex", "gemini"].filter { id in statuses.first { $0.id == id }?.installed == false }
        guard !missing.isEmpty else { return ([], "Codex and Gemini CLI are already installed.") }
        var steps: [String] = []
        if missing.contains("codex") { steps.append(installer("install-codex", Installers.codex, args: "--no-login")) }
        if missing.contains("gemini") { steps.append(installer("install-gemini", Installers.gemini, args: "--no-login")) }
        if missing.contains("codex") { steps.append("echo; echo '▸ Sign in to Codex with your ChatGPT account (a browser window opens)…'; \"$HOME/.local/bin/codex\" login") }
        if missing.contains("gemini") { steps.append("echo; echo '▸ Gemini CLI: choose “Sign in with Google”, finish in the browser, then type /quit.'; \"$HOME/.local/bin/gemini\"") }
        let names = missing.map { AgentRegistry.displayName($0) }.joined(separator: " and ")
        try openInTerminal(command: steps.joined(separator: " && "), title: "Install \(names)", name: "install-recommended")
        return (missing, "Terminal opened to install \(names) from the official sources, then sign in. Relay picks them up as soon as they're ready.")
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

    /// Non-secret account details (name, email) to show on a card.
    func meta(_ id: String) -> [String: String] {
        (entries["meta:" + id]?["values"] as? [String: String] ?? [:]).filter { !$0.value.isEmpty }
    }
    func setMeta(_ id: String, _ values: [String: String]) {
        entries["meta:" + id] = ["values": values, "at": now()]
        guard let file, let data = try? JSONSerialization.data(withJSONObject: entries, options: [.prettyPrinted]) else { return }
        try? data.write(to: file, options: [.atomic])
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
