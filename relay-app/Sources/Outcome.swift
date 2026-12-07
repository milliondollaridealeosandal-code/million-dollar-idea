import Foundation

/// Whether a step's requested work actually happened. A finished AI turn is not evidence by itself:
/// Relay uses the agent's structured outcome line, the files on disk, and tool failures.
enum Outcome {
    struct Reported { var status: String; var files: [String]; var reason: String? }

    static let marker = "RELAY_OUTCOME"

    /// What every agent is asked to end its reply with. Relay strips the line before showing the reply.
    static let instruction = """
    End your reply with one final line, exactly in this form (no code fence), so Relay can check your work:
    RELAY_OUTCOME {"status":"completed|partial|blocked","files":["paths you created or changed, relative to the working folder"],"reason":"one sentence if not completed"}
    Use "blocked" if you couldn't do the step (for example a tool failed or you lack access), and "partial" if you did only some of it. Only list files you really wrote.
    """

    /// Splits the outcome line off the reply.
    static func extract(_ text: String) -> (String, Reported?) {
        var lines = text.components(separatedBy: "\n")
        guard let index = lines.lastIndex(where: { $0.trimmingCharacters(in: .whitespaces).hasPrefix(marker) }) else { return (text, nil) }
        let line = lines[index].trimmingCharacters(in: .whitespaces)
        lines.remove(at: index)
        let clean = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let json = line.dropFirst(marker.count).trimmingCharacters(in: .whitespaces)
        guard let data = json.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let status = (obj["status"] as? String)?.lowercased(), ["completed", "partial", "blocked"].contains(status) else {
            return (clean, Reported(status: "unreadable", files: [], reason: nil))
        }
        let files = (obj["files"] as? [String] ?? []).filter { !$0.isEmpty }.prefix(100).map { String($0.prefix(500)) }
        return (clean, Reported(status: status, files: Array(files), reason: (obj["reason"] as? String).map { String($0.prefix(300)) }))
    }

    static func judge(reported: Reported?, needs: [String], permission: String, changed: [ArtifactFile],
                      toolErrors: [String], folder: URL) -> (outcome: String, reason: String?) {
        let needsFiles = needs.contains("files") && permission != "read"
        if let r = reported, r.status == "blocked" {
            return ("blocked", r.reason ?? "The agent reported it couldn't do this step.")
        }
        if !toolErrors.isEmpty && needsFiles && changed.isEmpty {
            return ("blocked", "\(toolErrors.count) tool\(toolErrors.count == 1 ? "" : "s") failed and no files changed. First: \(toolErrors[0])")
        }
        let missing = (reported?.files ?? []).filter { claimed in
            let url = claimed.hasPrefix("/") ? URL(fileURLWithPath: claimed) : folder.appendingPathComponent(claimed)
            return !FileManager.default.fileExists(atPath: url.path)
        }
        if !missing.isEmpty {
            return ("needs_verification", "Says it made \(missing.prefix(3).joined(separator: ", "))\(missing.count > 3 ? "…" : ""), but Relay can't find \(missing.count == 1 ? "that file" : "those files") in the working folder.")
        }
        if needsFiles && changed.isEmpty {
            return ("needs_verification", "This step was meant to change files, but nothing changed in the working folder.")
        }
        if reported?.status == "partial" {
            return ("needs_verification", reported?.reason ?? "The agent said it only partly finished.")
        }
        if reported?.status == "unreadable" {
            return ("needs_verification", "The agent's outcome line couldn't be read, so Relay can't confirm the step.")
        }
        if !toolErrors.isEmpty {
            return ("needs_verification", "\(toolErrors.count) tool\(toolErrors.count == 1 ? "" : "s") failed during this step. First: \(toolErrors[0])")
        }
        return ("completed", nil)
    }
}

extension AgentRegistry {
    /// What an agent can do besides writing text. Text-only models can review text they're given, nothing more.
    static func capabilities(_ id: String) -> Set<String> {
        switch id {
        case "claude", "codex", "gemini": return ["files", "web", "commands"]
        case "apple", "ollama": return []
        case "manus": return ["web"]   // works in its own cloud computer: browses and builds there, can't open files on this Mac
        default:
            if id.hasPrefix("handoff:") { return ["files", "web", "commands"] }   // a person does it by hand
            if let custom = CustomAgents.shared.find(id) { return custom.kind == "server" ? [] : ["files", "commands"] }
            if LocalServer.known.contains(where: { $0.id == id }) { return [] }
            return ["files", "commands"]   // other command-line agents
        }
    }
}
