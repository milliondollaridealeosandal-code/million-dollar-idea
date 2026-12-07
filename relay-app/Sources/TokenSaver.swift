import Foundation

/// Token saving that costs nothing to run: no AI call, no tokens. Methods (see BRIDGE_API.md → Token saver):
/// 1. Compact: rule-based removal of greetings, politeness and filler. Code, links, paths, numbers and quotes are never touched
///    (model-based token pruning such as LLMLingua is known to break code).
/// 2. Planner skip: a short, single-ask task goes straight to one agent instead of paying for a whole planning call first.
/// 3. Read on demand: agents that can open files get a short excerpt and a file path for long earlier results, not the full text.
/// 4. Cache-friendly order and 5. concise output are in Orchestrator.systemPrompt.
enum TokenSaver {

    // MARK: 1. Compact

    struct Compacted { let text: String; let removed: [String] }

    /// Whole sentences that carry no instruction.
    private static let pleasantries = [
        #"(?:hi|hello|hey|dear)(?: there| team| claude| codex| chatgpt| gemini)?\s*[!,.]"#,
        #"i hope (?:you(?:'re| are)|this finds you)[^.!?\n]*[.!?]"#,
        #"(?:many |a lot of )?thanks?(?: you)?(?: so much| very much| a lot)?(?: in advance)?[^.!?\n]{0,60}[.!?]"#,
        #"i (?:really |truly )?appreciate (?:it|this|that|your help|any help)[^.!?\n]*[.!?]"#,
        #"(?:best|kind) regards[^\n]*"#, #"cheers\s*[!.]"#,
        #"i was wondering if you could (?:please )?help me(?: out)?(?: with (?:something|this|a thing)(?: small| quick)?)?\s*[.!?]"#,
        #"(?:could|can|would) you (?:please )?help me(?: out)?(?: with (?:something|this)(?: small| quick)?)?\s*[.!?]"#,
    ]

    /// Filler phrases inside sentences, with their shorter form.
    private static let phrases: [(String, String)] = [
        (#"\bi was wondering if you could (?:please )?"#, ""),
        (#"\b(?:could|can|would) you (?:please |kindly )?"#, ""),
        (#"\bi would (?:really |very much )?(?:like|love) (?:for )?you to "#, ""),
        (#"\bi(?:'d| would) (?:really )?(?:like|want) (?:it )?if you (?:could )?"#, ""),
        (#"\bi (?:really )?(?:need|want) you to "#, ""),
        (#"\bit would be (?:really |very )?(?:great|nice|helpful|awesome) if (?:you could |the [a-z]+ could )?"#, ""),
        (#"\bif (?:it's|it is) not too much trouble,?\s*"#, ""),
        (#"\bplease\s+"#, ""), (#",?\s*please(?=[.!?])"#, ""),
        (#"\b(?:basically|actually|literally|honestly|essentially),?\s+"#, ""),
        (#"\b(?:kind of|sort of)\s+"#, ""),
        (#"\breally\s+"#, ""),
        (#"\bin order to\b"#, "to"), (#"\bdue to the fact that\b"#, "because"), (#"\bat this point in time\b"#, "now"),
        (#"\bis able to\b"#, "can"), (#"\bare able to\b"#, "can"), (#"\bas well as\b"#, "and"),
        (#"\ba (?:lot|number) of\b"#, "many"), (#"\bmake sure (?:that )?"#, "ensure "),
        (#"\bfor the purpose of\b"#, "for"), (#"\bin the event that\b"#, "if"), (#"\bwith regard to\b"#, "about"),
    ]

    static func compact(_ input: String) -> Compacted {
        // Protect what must survive byte for byte: code, links, quoted text.
        var vault: [String] = []
        var text = input
        for pattern in [#"```[\s\S]*?```"#, #"`[^`\n]+`"#, #"https?://[^\s)\]>"']*[^\s)\]>"'.,;:!?]"#, #""[^"\n]*""#, #"“[^”\n]*”"#] {
            guard let re = try? NSRegularExpression(pattern: pattern) else { continue }
            for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
                guard let r = Range(m.range, in: text) else { continue }
                vault.append(String(text[r]))
                text.replaceSubrange(r, with: "\u{E000}\(vault.count - 1)\u{E001}")
            }
        }
        var removed: [String] = []
        func apply(_ pattern: String, _ template: String, record: Bool) {
            guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return }
            let range = NSRange(text.startIndex..., in: text)
            if record { for m in re.matches(in: text, range: range) { if let r = Range(m.range, in: text) { removed.append(String(text[r]).trimmingCharacters(in: .whitespacesAndNewlines)) } } }
            text = re.stringByReplacingMatches(in: text, range: range, withTemplate: template)
        }
        for p in pleasantries { apply(#"(?:(?<=^)|(?<=[.!?\n]))\s*"# + p, " ", record: true) }
        for (p, r) in phrases { apply(p, r, record: true) }
        // Tidy: spaces, blank lines, repeated lines, capitals at sentence starts.
        apply(#"[ \t]+"#, " ", record: false)
        apply(#" +([,.!?;:])"#, "$1", record: false)
        apply(#"\n{3,}"#, "\n\n", record: false)
        apply(#"(?m)^ +| +$"#, "", record: false)
        var seen = Set<String>()
        text = text.components(separatedBy: "\n").filter { line in
            let key = line.trimmingCharacters(in: .whitespaces).lowercased()
            return key.count < 20 || seen.insert(key).inserted
        }.joined(separator: "\n")
        if let re = try? NSRegularExpression(pattern: #"(^|[.!?]\s+|\n)([a-z])"#) {
            for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
                if let r = Range(m.range(at: 2), in: text) { text.replaceSubrange(r, with: text[r].uppercased()) }
            }
        }
        text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for (i, original) in vault.enumerated().reversed() { text = text.replacingOccurrences(of: "\u{E000}\(i)\u{E001}", with: original) }
        return Compacted(text: text, removed: removed.filter { !$0.isEmpty })
    }

    // MARK: 2. Planner skip

    /// A task simple enough for one agent: short, one ask, no list of parts, no agents named, no attachments.
    static func isSimple(_ brief: String, hasUploads: Bool) -> Bool {
        if hasUploads { return false }
        if PromptOptimizer.estimateTokens(brief) > 120 { return false }
        let lower = brief.lowercased()
        if lower.range(of: #"(?m)^\s*(?:\d+[.)]|[-*•])\s"#, options: .regularExpression) != nil { return false }   // a list of parts
        let multi = ["then ", "after that", "afterwards", "first,", "first ", "finally", "step 1", "steps", "review", "and also", "plus ",
                     "claude", "codex", "gemini", "manus", "chatgpt", "cardboard", "ollama", "agent"]
        if multi.contains(where: { lower.contains($0) }) { return false }
        let asks = lower.components(separatedBy: CharacterSet(charactersIn: ".?!\n")).filter { $0.trimmingCharacters(in: .whitespaces).count > 3 }
        return asks.count <= 2
    }

    // MARK: 3. Read on demand

    static let excerptChars = 1500

    /// Writes an earlier step's full result to Relay's handoffs folder and returns its path, so a capable agent can
    /// read it if it needs more than the excerpt.
    static func saveResult(root: URL, runId: String, index: Int, role: String, text: String) -> String? {
        let folder = root.appendingPathComponent("handoffs/\(runId)", isDirectory: true)
        let safeRole = role.lowercased().replacingOccurrences(of: #"[^a-z0-9]+"#, with: "-", options: .regularExpression)
        let file = folder.appendingPathComponent("step-\(index + 1)-\(safeRole.prefix(30)).md")
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try text.write(to: file, atomically: true, encoding: .utf8)
            return file.path
        } catch { return nil }
    }
}
