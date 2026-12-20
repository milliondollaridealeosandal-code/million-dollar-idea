import Foundation

/// Which agents Relay may hand work to automatically. Leo's rule: only an already-authorized, official, native
/// subscription sign-in. No API keys are set up or used for normal handoffs (runs, workflows, delegation, Cooper,
/// Local Build, the prompt optimizer). Nothing here scrapes, proxies, falls back to paid usage, or deletes a credential.
///
/// handoff states:
///   ready         signed in through the provider's own subscription sign-in
///   signed_out    installed, not signed in → "Sign in to <provider>"
///   key_only      only an API key is configured (or the service only offers keys) → automatic handoff unavailable
///   unsupported   a gateway/proxy, cloud-project credentials, or a sign-in Relay can't confirm → unavailable
///   unknown       the sign-in check didn't finish → not used until it does
///   not_installed
///   manual        a desktop app the user works in by hand (explicit, never a silent fallback)
///   local         an on-device engine with no account (Apple, Ollama, local model servers)
///   explicit_only an agent the user added or another CLI: usable when the user picks it, never chosen automatically
enum HandoffPolicy {
    static let providers = ["claude": "Anthropic", "codex": "OpenAI", "gemini": "Google", "manus": "Manus"]

    /// Gemini CLI's chosen sign-in method from its settings (`security.auth.selectedType`, or the older
    /// `selectedAuthType`). Only that field is read — never tokens or keys.
    static func geminiAuthType() -> String? {
        let env = ProcessInfo.processInfo.environment
        // The self-test never reads the real settings file.
        let path = Bridge.testMode ? (env["RELAY_GEMINI_SETTINGS"] ?? "/nonexistent") : FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".gemini/settings.json").path
        guard let data = FileManager.default.contents(atPath: path), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let t = ((obj["security"] as? [String: Any])?["auth"] as? [String: Any])?["selectedType"] as? String { return t }
        return obj["selectedAuthType"] as? String
    }

    static func cloudState(_ s: AgentStatus, geminiAuth: String?) -> (state: String, why: String?) {
        if !s.installed { return ("not_installed", nil) }
        let method = s.authMethod ?? ""
        switch s.id {
        case "manus":
            return ("key_only", "Manus only offers API-key access, so Relay doesn't hand work to it automatically. Use the Manus app yourself.")
        case "claude":
            if method.hasPrefix("Custom gateway") { return ("unsupported", "Claude Code is set to send requests through a gateway (\(method)). Relay only uses your Claude subscription sign-in.") }
            if s.authState == "signed_out" { return ("signed_out", nil) }
            if s.authState == "unknown" { return ("unknown", nil) }
            if method == "Claude subscription sign-in" || method == "Long-lived sign-in token" { return s.ready ? ("ready", nil) : ("unknown", nil) }
            if method.contains("API key") { return ("key_only", "Claude Code is signed in with an Anthropic API key (billed per use). Sign in with your Claude subscription instead.") }
            if method.contains(" through ") { return ("unsupported", "Claude Code is signed in through a cloud provider (\(method)). Relay only uses your Claude subscription sign-in.") }
            return ("unsupported", "Relay can't confirm Claude Code uses your Claude subscription (\(method.isEmpty ? "method not reported" : method)).")
        case "codex":
            if s.authState == "signed_out" { return ("signed_out", nil) }
            if s.authState == "unknown" { return ("unknown", nil) }
            if method == "Codex via ChatGPT" { return s.ready ? ("ready", nil) : ("unknown", nil) }
            if method.contains("API key") { return ("key_only", "Codex is signed in with an OpenAI API key (billed per use). Run `codex login` and choose ChatGPT instead.") }
            return ("unsupported", "Relay can't confirm Codex uses your ChatGPT sign-in.")
        case "gemini":
            switch geminiAuth {
            case "oauth-personal", "login_with_google": return s.ready ? ("ready", nil) : ("unknown", nil)
            case "gemini-api-key": return ("key_only", "Gemini CLI is set to use a Gemini API key. Choose “Sign in with Google” in Gemini CLI (/auth) instead.")
            case nil: return ("signed_out", nil)
            default: return ("unsupported", "Gemini CLI is set to “\(geminiAuth!)”. Relay only uses “Sign in with Google”.")
            }
        default: return ("unsupported", nil)
        }
    }

    /// Applies the rule to a detected agent. Unavailable cloud agents are not ready, so no run, workflow, delegation,
    /// Cooper question or Local Build can use them; their cards say why and never offer an API-key form.
    static func apply(_ list: [AgentStatus]) -> [AgentStatus] {
        let gemini = list.contains { $0.id == "gemini" && $0.installed } ? geminiAuthType() : nil
        return list.map { status in
            var s = status
            if let provider = providers[s.id] {
                let (state, why) = cloudState(s, geminiAuth: gemini)
                s.handoff = state
                s.autoRoute = state == "ready"
                if state != "ready" { s.ready = false }
                switch state {
                case "signed_out":
                    s.authState = "signed_out"
                    s.detail = "Not signed in · Sign in to \(provider) with your \(provider == "Google" ? "Google account" : provider == "OpenAI" ? "ChatGPT account" : "Claude subscription")"
                case "key_only", "unsupported":
                    s.authState = "needs_attention"
                    s.handoffNote = why
                    s.detail = "Automatic handoff unavailable · \(why ?? "")"
                    s.installHint = nil
                    s.installURL = nil   // e.g. Manus's API-key page: Relay never points to a key form
                case "unknown":
                    if s.id == "gemini" { s.detail = "Set to Sign in with Google · run Test connection to confirm" }
                case "ready":
                    if s.id == "gemini" { s.authMethod = "Google sign-in, verified by a test request" }
                default: break
                }
            } else if s.kind == "app" {
                s.handoff = "manual"; s.autoRoute = false
            } else if !s.id.hasPrefix("custom:"), ["apple", "ollama"].contains(s.id) || s.kind == "local-server" {
                s.handoff = "local"; s.autoRoute = s.ready
            } else {
                s.handoff = "explicit_only"; s.autoRoute = false
                s.handoffNote = "Relay can't confirm how this agent signs in, so it never picks it automatically. You can still choose it yourself."
            }
            return s
        }
    }

    /// Agents Relay may pick on its own (swap in for a missing agent, plan with, move a step to). The run's team only
    /// ever holds agents that passed RunValidation, so a cloud id here is already on a subscription sign-in.
    static let autoIds: Set<String> = ["claude", "codex", "gemini", "apple", "ollama", "lmstudio", "jan"]
    static func autoRoutable(_ id: String) -> Bool { autoIds.contains(id) }

    static func blocked(_ s: AgentStatus) -> Bool { ["key_only", "unsupported"].contains(s.handoff ?? "") }

    /// Sign in to the provider, or nothing: never "Connect API" or a key field.
    static func setupAllowed(_ s: AgentStatus) -> Bool { !blocked(s) }

    /// Test connection sends one real request. Only allowed where it can only use a subscription sign-in: for Gemini that
    /// means the settings say "Sign in with Google" (otherwise an API key in the environment could be billed).
    static func testAllowed(_ s: AgentStatus) -> Bool {
        if blocked(s) { return false }
        if s.id == "gemini" { return ["oauth-personal", "login_with_google"].contains(geminiAuthType() ?? "") }
        return true
    }
}
