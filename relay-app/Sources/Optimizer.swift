import Foundation

/// Prompt optimizer: an agent the user has connected (Codex on their ChatGPT plan, or Manus on their Manus credits)
/// rewrites the prompt to say the same thing in fewer tokens. The user picks which agent optimizes and decides whether
/// to send the original or the shorter version. Optimizing is itself a paid call, so its own usage is reported.
@MainActor
enum PromptOptimizer {
    static let agents = ["relay", "codex", "manus"]   // relay: free rules, no AI call

    struct Choice: Encodable {
        let id: String          // codex · manus
        let model: String?
        let name: String
        let ready: Bool
        let detail: String
    }

    struct Result: Encodable {
        let original: String
        let optimized: String
        let optimizer: String
        let model: String?
        let originalTokens: Int
        let optimizedTokens: Int
        let savedTokens: Int
        let savedPercent: Int
        let tokenSource: String       // how the counts were made (an estimate until a provider reports real usage)
        let optimizerTokens: Int?     // tokens the optimizing call itself used, as the provider reported them (nil: not reported)
        let optimizerUsage: ProviderUsage?
        let ms: Int
        let recommended: Bool         // false: Relay suggests keeping the original
        let note: String?
        let missing: [String]         // names, numbers, paths, links or code from the original the rewrite dropped
    }

    static let instructions = """
    You shorten prompts that will be sent to an AI agent, so they cost fewer tokens.
    Rules:
    - Keep every requirement, constraint, preference, name, number, date, file path, URL, code snippet and quoted text exactly as written.
    - Keep what the user wants back: the format, length, and any explanation, example or summary they ask for (even "maybe" or "short" ones).
    - Remove greetings, politeness, filler, hedging, repetition and backstory the agent doesn't need.
    - Use short imperative sentences or a compact list. Keep the same language as the prompt.
    - Do not answer or carry out the prompt. Do not add new requirements, examples or explanations.
    Reply with only the rewritten prompt, nothing before or after it.
    """

    // MARK: Choices

    static func choices(registry: AgentRegistry) async -> [Choice] {
        let statuses = await registry.freshStatuses()
        return agents.map { id in
            if id == "relay" { return Choice(id: id, model: nil, name: "Relay rules (free)", ready: true, detail: "No AI call, 0 tokens · removes greetings, politeness and filler; never touches code, links, numbers or quotes") }
            let status = statuses.first { $0.id == id }
            let ready = status?.ready == true
            let cost = id == "codex" ? "Uses your ChatGPT plan · each optimization is one Codex call (about 21,000 tokens with Codex's own instructions)"
                                     : "Runs as a task in Manus's cloud"
            return Choice(id: id, model: nil, name: id == "codex" ? "Codex (ChatGPT)" : "Manus", ready: ready,
                          detail: ready ? cost : (status?.detail ?? "Not connected"))
        }
    }

    // MARK: Token estimate

    /// A tokenizer-free estimate close to the BPE tokenizers Claude, GPT and Gemini use for English:
    /// short words are one token, longer ones split every ~6 letters; digits go in groups of three; each symbol is one.
    nonisolated static func estimateTokens(_ text: String) -> Int {
        var count = 0
        var letters = 0, digits = 0
        func flush() {
            if letters > 0 { count += max(1, Int((Double(letters) / 6.0).rounded(.up))); letters = 0 }
            if digits > 0 { count += Int((Double(digits) / 3.0).rounded(.up)); digits = 0 }
        }
        for ch in text.unicodeScalars {
            if CharacterSet.letters.contains(ch) {
                if digits > 0 { flush() }
                letters += ch.isASCII ? 1 : 3     // non-Latin scripts take more tokens per character
            } else if CharacterSet.decimalDigits.contains(ch) {
                if letters > 0 { flush() }
                digits += 1
            } else {
                flush()
                if ch == "\n" { count += 1 }
                else if !CharacterSet.whitespaces.contains(ch) { count += 1 }
            }
        }
        flush()
        return count
    }

    // MARK: What must survive

    /// Things a rewrite may never drop: links, file paths, inline and fenced code, quoted text, numbers.
    static func protected(_ text: String) -> [String] {
        let patterns = [
            #"https?://[^\s)\]>"']+"#,                  // links
            #"```[\s\S]*?```"#,                         // fenced code
            #"`[^`\n]+`"#,                              // inline code
            #"(?:~|\.{1,2})?/[\w.\-]+(?:/[\w.\-]+)+"#,  // paths
            #"\b[\w\-]+\.(?:swift|js|ts|tsx|py|html|css|json|md|txt|pdf|png|jpg|mov|mp4|csv|yml|yaml|sh)\b"#,  // file names
            #""[^"\n]{2,80}""#, #"“[^”\n]{2,80}”"#,     // quoted text
            #"\b\d+(?:[.,:]\d+)*%?"#                    // numbers, versions, times, percentages
        ]
        var found: [String] = []
        for p in patterns {
            guard let re = try? NSRegularExpression(pattern: p) else { continue }
            for m in re.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                guard let r = Range(m.range, in: text) else { continue }
                var s = String(text[r]).trimmingCharacters(in: .whitespaces)
                while let last = s.last, ".,;:!?".contains(last), !s.hasPrefix("`"), !s.hasPrefix("\"") { s.removeLast() }
                if !s.isEmpty, !found.contains(s), !found.contains(where: { $0.contains(s) }) { found.append(s) }
            }
        }
        return found
    }

    static func missing(from original: String, in rewrite: String) -> [String] {
        let squash = { (s: String) in s.lowercased().replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression) }
        let target = squash(rewrite)
        return protected(original).filter { item in
            let needle = item.hasPrefix("\"") || item.hasPrefix("“") ? String(item.dropFirst().dropLast()) : item
            return !target.contains(squash(needle))
        }
    }

    /// Small models sometimes wrap their answer ("Here is the optimized prompt:", tags, code fences). Strip that.
    static func clean(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        for tag in ["prompt", "optimized_prompt", "rewritten_prompt"] {
            if s.hasPrefix("<\(tag)>"), s.hasSuffix("</\(tag)>") { s = String(s.dropFirst(tag.count + 2).dropLast(tag.count + 3)) }
        }
        if let re = try? NSRegularExpression(pattern: #"^(?:here(?:'s| is)[^\n:]*:|(?:optimi[sz]ed|rewritten|shortened|compressed) prompt:)\s*"#, options: [.caseInsensitive]) {
            s = re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: "")
        }
        s = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("```"), s.hasSuffix("```"), s.components(separatedBy: "```").count == 3 {
            s = String(s.dropFirst(3).dropLast(3))
            if let nl = s.firstIndex(of: "\n"), !s[..<nl].contains(" ") { s = String(s[s.index(after: nl)...]) }   // language tag
        }
        if s.count > 1, (s.hasPrefix("\"") && s.hasSuffix("\"")) || (s.hasPrefix("“") && s.hasSuffix("”")) { s = String(s.dropFirst().dropLast()) }
        return s.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: Optimize

    /// Relay's own rules: instant, free, deterministic.
    static func compactResult(_ original: String) -> Result {
        let started = Date()
        let compacted = TokenSaver.compact(original)
        let before = estimateTokens(original), after = estimateTokens(compacted.text)
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        guard after < before, !compacted.text.isEmpty else {
            return Result(original: original, optimized: original, optimizer: "Relay rules", model: nil, originalTokens: before, optimizedTokens: before, savedTokens: 0, savedPercent: 0,
                          tokenSource: "estimate", optimizerTokens: 0, optimizerUsage: nil, ms: ms, recommended: false, note: "Nothing to remove: your prompt has no filler Relay's rules recognise.", missing: [])
        }
        let lost = missing(from: original, in: compacted.text)
        let saved = before - after, percent = Int((Double(saved) / Double(before) * 100).rounded())
        return Result(original: original, optimized: compacted.text, optimizer: "Relay rules", model: nil, originalTokens: before, optimizedTokens: after, savedTokens: saved, savedPercent: percent,
                      tokenSource: "estimate", optimizerTokens: 0, optimizerUsage: nil, ms: ms, recommended: lost.isEmpty,
                      note: lost.isEmpty ? "Free: no AI call. Removed \(compacted.removed.count) filler phrase\(compacted.removed.count == 1 ? "" : "s")." : "The rules dropped details; check before sending.", missing: lost)
    }

    static func optimize(prompt: String, optimizer: String, model: String?, registry: AgentRegistry) async throws -> Result {
        let original = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !original.isEmpty else { throw BridgeError("Write a prompt first.") }
        guard agents.contains(optimizer) else { throw BridgeError("Pick Relay rules, Codex or Manus to optimize the prompt.") }
        if optimizer == "relay" { return compactResult(original) }
        let name = optimizer == "codex" ? "Codex" : "Manus"
        if let status = await registry.freshStatuses().first(where: { $0.id == optimizer }), HandoffPolicy.blocked(status) {
            throw BridgeError("Automatic handoff unavailable for \(name). \(status.handoffNote ?? "")")
        }
        guard let status = await registry.freshStatuses().first(where: { $0.id == optimizer }), status.ready else {
            throw BridgeError("\(name) isn't connected. Connect it in Connected agents first.")
        }
        let before = estimateTokens(original)
        let adapter: AgentAdapter
        do { adapter = try registry.makeAdapter(optimizer) } catch let error as AgentFailure { throw BridgeError(error.message) }
        // An empty, read-only folder: the optimizer only rewrites text and must not look at or touch the user's files.
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("relay-optimize-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }

        let started = Date()
        let request = AgentRequest(systemPrompt: instructions,
                                   prompt: "Rewrite this prompt:\n<prompt>\n\(original)\n</prompt>",
                                   cwd: folder, permission: "read",
                                   model: model, timeoutSeconds: optimizer == "manus" ? 900 : 180,
                                   effort: optimizer == "codex" ? "low" : nil)
        let output: AgentResult
        do { output = try await adapter.run(request) { _ in } }
        catch let error as AgentFailure { throw BridgeError(error.message) }
        let ms = Int(Date().timeIntervalSince(started) * 1000)
        // Manus adds a link to its task and any files; neither belongs in the prompt.
        let text = output.text.components(separatedBy: "\n").filter { !$0.hasPrefix("[Open this task in Manus](") }.joined(separator: "\n")
            .components(separatedBy: "\n\n**Files from Manus**")[0]
        let rewrite = clean(text)
        let after = estimateTokens(rewrite)
        let spent = output.usage.map { ($0.inputTokens ?? 0) + ($0.outputTokens ?? 0) }
        let costNote = spent.map { "Optimizing used \($0) tokens on \(name)." }

        func keepOriginal(_ why: String) -> Result {
            Result(original: original, optimized: original, optimizer: name, model: output.model, originalTokens: before, optimizedTokens: before,
                   savedTokens: 0, savedPercent: 0, tokenSource: "estimate", optimizerTokens: spent, optimizerUsage: output.usage, ms: ms, recommended: false,
                   note: [why, costNote].compactMap { $0 }.joined(separator: " "), missing: [])
        }
        if rewrite.isEmpty { return keepOriginal("The optimizer returned nothing, so Relay kept your prompt.") }
        if after >= before { return keepOriginal("Your prompt is already concise; the rewrite wasn't shorter.") }
        let lost = missing(from: original, in: rewrite)
        let saved = before - after
        let percent = Int((Double(saved) / Double(before) * 100).rounded())
        var notes: [String] = []
        if !lost.isEmpty { notes.append("The rewrite dropped details from your prompt. Check it before you send it, or send the original.") }
        else if percent < 10 { notes.append("Small saving: your prompt was already short.") }
        if let spent, spent > saved { notes.append("Optimizing used \(spent) tokens on \(name) to save about \(saved) per send, so it pays off only for long prompts or briefs sent many times.") }
        else if let costNote { notes.append(costNote) }
        let note: String? = notes.isEmpty ? nil : notes.joined(separator: " ")
        return Result(original: original, optimized: rewrite, optimizer: name, model: output.model, originalTokens: before, optimizedTokens: after,
                      savedTokens: saved, savedPercent: percent, tokenSource: "estimate", optimizerTokens: spent, optimizerUsage: output.usage, ms: ms,
                      recommended: lost.isEmpty && percent >= 5, note: note, missing: lost)
    }
}

/// Kept on the run (in its config) when the user sent an optimized prompt, so its real usage can be compared later.
struct PromptOptimization: Codable {
    var original: String
    var optimizer: String
    var originalTokens: Int
    var optimizedTokens: Int
}
