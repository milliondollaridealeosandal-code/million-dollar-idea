import Foundation

// MARK: - Agents the user adds: any command-line AI, or any OpenAI-compatible local server

struct CustomAgent: Codable {
    var id: String            // "custom:<slug>"
    var name: String
    var kind: String          // cli · server
    var command: String?      // cli: full command line; "{prompt}" marks where the prompt goes, otherwise it's sent on stdin
    var baseURL: String?      // server: e.g. http://127.0.0.1:1234/v1
    var model: String?        // server: model name; empty = the server's first model
    var about: String         // what it's good at, shown to the planner and to agents that delegate
}

/// Saved in agents.json in Relay's data folder.
final class CustomAgents {
    static var shared = CustomAgents(file: nil)
    private let file: URL?
    private(set) var list: [CustomAgent] = []

    init(file: URL?) {
        self.file = file
        if let file, let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode([CustomAgent].self, from: data) { list = saved }
    }

    func find(_ id: String) -> CustomAgent? { list.first { $0.id == id } }

    func save(_ agent: CustomAgent) throws -> CustomAgent {
        var a = agent
        a.name = a.name.trimmingCharacters(in: .whitespacesAndNewlines)
        a.about = String(a.about.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        guard !a.name.isEmpty else { throw BridgeError("Give the agent a name.") }
        switch a.kind {
        case "cli":
            let command = (a.command ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let first = CommandLineSplit.split(command).first else { throw BridgeError("Enter the command that runs the agent, e.g. opencode run {prompt}.") }
            guard CLIPresets.resolve(first) != nil else { throw BridgeError("Relay can't find “\(first)” on this Mac. Use the full path, e.g. /opt/homebrew/bin/\(first).") }
            a.command = command; a.baseURL = nil; a.model = nil
        case "server":
            let raw = (a.baseURL ?? "").trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "/+$", with: "", options: .regularExpression)
            guard let url = URL(string: raw), ["http", "https"].contains(url.scheme ?? ""), url.host != nil else { throw BridgeError("Enter the server address, e.g. http://127.0.0.1:1234/v1.") }
            a.baseURL = raw; a.command = nil
            a.model = a.model?.trimmingCharacters(in: .whitespacesAndNewlines)
        default:
            throw BridgeError("Choose a command-line agent or a local server.")
        }
        if find(a.id) == nil {   // new agent: make an id from its name
            var slug = a.name.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
            if slug.isEmpty { slug = "agent" }
            var id = "custom:\(slug)", n = 2
            while find(id) != nil { id = "custom:\(slug)-\(n)"; n += 1 }
            a.id = id
        }
        if let i = list.firstIndex(where: { $0.id == a.id }) { list[i] = a } else { list.append(a) }
        try persist()
        return a
    }

    func delete(_ id: String) throws {
        list.removeAll { $0.id == id }
        try persist()
    }

    func deleteAll() { list = []; if let file { try? FileManager.default.removeItem(at: file) } }

    private func persist() throws {
        guard let file else { return }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(list).write(to: file, options: .atomic)
    }
}

/// Well-known command-line agents with a non-interactive mode. Detected automatically when installed.
struct CLIPreset {
    let id: String, name: String, maker: String, executable: String, args: [String], about: String, installHint: String?, url: String

    static let all: [CLIPreset] = [
        CLIPreset(id: "opencode", name: "opencode", maker: "SST", executable: "opencode", args: ["run", "{prompt}"],
                  about: "open-source coding agent; works with many model providers", installHint: "brew install sst/tap/opencode", url: "https://opencode.ai"),
        CLIPreset(id: "cursor", name: "Cursor Agent", maker: "Cursor", executable: "cursor-agent", args: ["-p", "{prompt}", "--output-format", "text"],
                  about: "Cursor's coding agent; strong at editing code in a project", installHint: "curl https://cursor.com/install -fsS | bash", url: "https://cursor.com/cli"),
        CLIPreset(id: "qwen", name: "Qwen Code", maker: "Alibaba", executable: "qwen", args: ["-p", "{prompt}"],
                  about: "Qwen's coding agent; good at code and long files", installHint: "npm install -g @qwen-code/qwen-code", url: "https://github.com/QwenLM/qwen-code"),
        CLIPreset(id: "copilot", name: "GitHub Copilot CLI", maker: "GitHub", executable: "copilot", args: ["-p", "{prompt}"],
                  about: "GitHub Copilot's agent; good at code and GitHub tasks", installHint: "npm install -g @github/copilot", url: "https://github.com/github/copilot-cli"),
        CLIPreset(id: "goose", name: "Goose", maker: "Block", executable: "goose", args: ["run", "-t", "{prompt}"],
                  about: "open-source agent that can use many tools and models", installHint: "brew install block-goose-cli", url: "https://block.github.io/goose/"),
        CLIPreset(id: "aider", name: "Aider", maker: "Aider", executable: "aider", args: ["--message", "{prompt}", "--yes-always", "--no-auto-commits", "--no-pretty"],
                  about: "pair-programming agent that edits files in a git project", installHint: "brew install aider", url: "https://aider.chat"),
        CLIPreset(id: "amp", name: "Amp", maker: "Sourcegraph", executable: "amp", args: ["-x", "{prompt}"],
                  about: "coding agent for large codebases", installHint: "npm install -g @sourcegraph/amp", url: "https://ampcode.com"),
        CLIPreset(id: "crush", name: "Crush", maker: "Charm", executable: "crush", args: ["run", "{prompt}"],
                  about: "terminal coding agent that works with many models", installHint: "brew install charmbracelet/tap/crush", url: "https://github.com/charmbracelet/crush"),
        CLIPreset(id: "llm", name: "llm", maker: "Simon Willison", executable: "llm", args: ["{prompt}"],
                  about: "runs whichever model you've set up in the llm tool, including local ones", installHint: "brew install llm", url: "https://llm.datasette.io"),
    ]

    /// Finds an executable by name or path.
    static func resolve(_ nameOrPath: String) -> String? {
        let expanded = (nameOrPath as NSString).expandingTildeInPath
        if expanded.contains("/") { return FileManager.default.isExecutableFile(atPath: expanded) ? expanded : nil }
        return Executables.find(expanded)
    }
}
typealias CLIPresets = CLIPreset

/// Local model servers that speak the OpenAI API, detected when running.
struct LocalServer { let id: String, name: String, maker: String, baseURL: String, about: String, url: String
    static let known: [LocalServer] = [
        LocalServer(id: "lmstudio", name: "LM Studio", maker: "Local models", baseURL: "http://127.0.0.1:1234/v1", about: "a local model in LM Studio: private and free; fine for drafting and summaries", url: "https://lmstudio.ai"),
        LocalServer(id: "jan", name: "Jan", maker: "Local models", baseURL: "http://127.0.0.1:1337/v1", about: "a local model in Jan: private and free; fine for drafting and summaries", url: "https://jan.ai"),
    ]
}

/// Splits a command line like a shell would for quotes and backslashes (no variables, globs or pipes).
enum CommandLineSplit {
    static func split(_ line: String) -> [String] {
        var parts: [String] = [], current = "", quote: Character? = nil, escaping = false, started = false
        for ch in line {
            if escaping { current.append(ch); escaping = false; continue }
            if ch == "\\" && quote != "'" { escaping = true; started = true; continue }
            if let q = quote { if ch == q { quote = nil } else { current.append(ch) }; continue }
            if ch == "\"" || ch == "'" { quote = ch; started = true; continue }
            if ch == " " || ch == "\t" || ch == "\n" { if started { parts.append(current); current = ""; started = false }; continue }
            current.append(ch); started = true
        }
        if started { parts.append(current) }
        return parts
    }
}

// MARK: - Adapters

/// Runs any command-line agent: the prompt replaces "{prompt}" in the arguments, or goes in on stdin. Output is plain text.
final class GenericCLIAdapter: AgentAdapter {
    private let runner = ProcessRunner()
    let name: String, path: String, args: [String]
    init(name: String, path: String, args: [String]) { self.name = name; self.path = path; self.args = args }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let prompt = "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"
        let usesArg = args.contains { $0.contains("{prompt}") }
        let finalArgs = args.map { $0.replacingOccurrences(of: "{prompt}", with: prompt) }
        var text = ""
        let ansi = try! NSRegularExpression(pattern: "\u{1B}\\[[0-9;?]*[ -/]*[@-~]")
        let outcome = try await runner.run(path, finalArgs, cwd: request.cwd, stdin: usesArg ? nil : prompt, timeout: request.timeoutSeconds) { line in
            let clean = ansi.stringByReplacingMatches(in: line, range: NSRange(line.startIndex..., in: line), withTemplate: "")
            text += clean + "\n"
            onEvent(.text(clean + "\n"))
        }
        if runner.cancelled { throw CancelledByUser() }
        let result = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if outcome.status != 0 || runner.timedOut {
            throw AgentRunFailure(message: failureMessage(agent: name, outcome: outcome, runner: runner, timeout: request.timeoutSeconds), partial: result)
        }
        return AgentResult(text: result, sessionId: nil, model: nil, costUsd: nil)
    }

    func cancel() { runner.cancel() }
}

/// Streams from any OpenAI-compatible chat server (LM Studio, Jan, llama.cpp, vLLM, LocalAI…).
final class OpenAICompatibleAdapter: AgentAdapter {
    private var cancelledBeforeStart = false
    let name: String, baseURL: String, model: String?
    private var task: Task<AgentResult, Error>?
    init(name: String, baseURL: String, model: String?) { self.name = name; self.baseURL = baseURL; self.model = model }

    static func models(_ baseURL: String, timeout: Double = 2) async -> [String]? {
        guard let url = URL(string: "\(baseURL)/models") else { return nil }
        var request = URLRequest(url: url); request.timeoutInterval = timeout
        guard let (data, response) = try? await URLSession.shared.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200,
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let list = obj["data"] as? [[String: Any]] else { return nil }
        return list.compactMap { $0["id"] as? String }
    }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        if cancelledBeforeStart { throw CancelledByUser() }
        let name = self.name, baseURL = self.baseURL, preferred = request.model?.isEmpty == false ? request.model : model
        let work = Task { () throws -> AgentResult in
            var chosen = preferred ?? ""
            if chosen.isEmpty {
                guard let first = await OpenAICompatibleAdapter.models(baseURL, timeout: 5)?.first else {
                    throw AgentFailure("\(name) isn't answering at \(baseURL), or has no model loaded.")
                }
                chosen = first
            }
            await MainActor.run { onEvent(.model(chosen)) }
            guard let url = URL(string: "\(baseURL)/chat/completions") else { throw AgentFailure("\(name)'s address isn't valid.") }
            var http = URLRequest(url: url)
            http.httpMethod = "POST"
            http.timeoutInterval = request.timeoutSeconds
            http.setValue("application/json", forHTTPHeaderField: "Content-Type")
            http.httpBody = try JSONSerialization.data(withJSONObject: [
                "model": chosen, "stream": true, "stream_options": ["include_usage": true],
                "messages": [["role": "system", "content": request.systemPrompt], ["role": "user", "content": request.prompt]]])
            let (bytes, response) = try await URLSession.shared.bytes(for: http)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else {
                throw AgentFailure("\(name) returned an error (HTTP \((response as? HTTPURLResponse)?.statusCode ?? 0)) for model \(chosen).")
            }
            var text = ""
            var usage: ProviderUsage?
            for try await line in bytes.lines {
                guard line.hasPrefix("data:") else { continue }
                let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                if payload == "[DONE]" { break }
                guard let obj = parseJSON(payload) else { continue }
                if let u = obj["usage"] as? [String: Any] {
                    usage = ProviderUsage(inputTokens: u["prompt_tokens"] as? Int, outputTokens: u["completion_tokens"] as? Int, totalTokens: u["total_tokens"] as? Int, source: "\(name) usage")
                }
                if let piece = ((obj["choices"] as? [[String: Any]])?.first?["delta"] as? [String: Any])?["content"] as? String, !piece.isEmpty {
                    text += piece
                    await MainActor.run { onEvent(.text(piece)) }
                }
            }
            return AgentResult(text: text.trimmingCharacters(in: .whitespacesAndNewlines), sessionId: nil, model: chosen, costUsd: nil, usage: usage)
        }
        task = work
        do { return try await work.value }
        catch is CancellationError { throw CancelledByUser() }
        catch let error as URLError where error.code == .cancelled { throw CancelledByUser() }
        catch let error as AgentFailure { throw error }
        catch { throw AgentFailure("\(name): \(error.localizedDescription)") }
    }

    func cancel() { cancelledBeforeStart = true; task?.cancel() }
}

// MARK: - Detection and adapters for these agents

extension AgentRegistry {
    func detectExtra() async -> [AgentStatus] {
        var list: [AgentStatus] = []
        for p in CLIPreset.all {
            guard let path = CLIPreset.resolve(p.executable) else { continue }   // only list the ones installed
            list.append(AgentStatus(id: p.id, name: p.name, maker: p.maker, kind: "cli", installed: true, ready: true, canRun: true, path: path, version: nil,
                                    detail: "Installed · uses its own sign-in and settings", installHint: nil, installURL: p.url))
        }
        for s in LocalServer.known {
            guard let models = await OpenAICompatibleAdapter.models(s.baseURL, timeout: 1) else { continue }   // only when running
            list.append(AgentStatus(id: s.id, name: s.name, maker: s.maker, kind: "local-server", installed: true, ready: !models.isEmpty, canRun: true, path: nil, version: nil,
                                    detail: models.isEmpty ? "Running · load a model first" : "Running · \(models.prefix(3).joined(separator: ", "))", installHint: nil, installURL: s.url))
        }
        for c in CustomAgents.shared.list {
            var status: AgentStatus
            if c.kind == "server" {
                let models = await OpenAICompatibleAdapter.models(c.baseURL ?? "", timeout: 2)
                let ready = models.map { c.model?.isEmpty == false || !$0.isEmpty } ?? false
                status = AgentStatus(id: c.id, name: c.name, maker: "Added by you", kind: "local-server", installed: models != nil, ready: ready, canRun: true, path: c.baseURL, version: nil,
                                     detail: models == nil ? "Not answering at \(c.baseURL ?? "")" : ready ? "Answering · \(c.model?.isEmpty == false ? c.model! : models!.first ?? "")" : "Answering · no model loaded", installHint: nil, installURL: nil)
            } else {
                let exe = CommandLineSplit.split(c.command ?? "").first.flatMap(CLIPreset.resolve)
                status = AgentStatus(id: c.id, name: c.name, maker: "Added by you", kind: "cli", installed: exe != nil, ready: exe != nil, canRun: true, path: exe, version: nil,
                                     detail: exe == nil ? "Command not found: \(CommandLineSplit.split(c.command ?? "").first ?? "")" : "Command · \(String((c.command ?? "").prefix(60)))", installHint: nil, installURL: nil)
            }
            status.custom = c
            list.append(status)
        }
        return list
    }

    func makeExtraAdapter(_ id: String) throws -> AgentAdapter? {
        if let p = CLIPreset.all.first(where: { $0.id == id }) {
            guard let path = CLIPreset.resolve(p.executable) else { throw AgentFailure("\(p.name) isn't installed.") }
            return GenericCLIAdapter(name: p.name, path: path, args: p.args)
        }
        if let s = LocalServer.known.first(where: { $0.id == id }) { return OpenAICompatibleAdapter(name: s.name, baseURL: s.baseURL, model: nil) }
        if let c = CustomAgents.shared.find(id) {
            if c.kind == "server" { return OpenAICompatibleAdapter(name: c.name, baseURL: c.baseURL ?? "", model: c.model) }
            let parts = CommandLineSplit.split(c.command ?? "")
            guard let first = parts.first, let path = CLIPreset.resolve(first) else { throw AgentFailure("\(c.name)'s command can't be found on this Mac.") }
            return GenericCLIAdapter(name: c.name, path: path, args: Array(parts.dropFirst()))
        }
        return nil
    }

    static func extraName(_ id: String) -> String? {
        CLIPreset.all.first { $0.id == id }?.name ?? LocalServer.known.first { $0.id == id }?.name ?? CustomAgents.shared.find(id)?.name
    }
}
