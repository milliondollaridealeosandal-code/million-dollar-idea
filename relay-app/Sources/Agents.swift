import AppKit
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// MARK: - Adapter interface

struct AgentRequest {
    let systemPrompt: String
    let prompt: String
    let cwd: URL
    let permission: String      // read · edit · full
    let model: String?
    let timeoutSeconds: Double
}

struct AgentResult {
    var text: String
    var sessionId: String?
    var model: String?
    var costUsd: Double?
}

enum AgentEvent {
    case text(String)              // streamed text delta
    case replaceText(String)       // whole text so far (models that stream snapshots)
    case tool(String)              // human-readable tool activity
    case note(String)
    case session(String)
    case model(String)
}

protocol AgentAdapter: AnyObject {
    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult
    func cancel()
}

struct AgentFailure: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct CancelledByUser: LocalizedError { var errorDescription: String? { "Stopped." } }

// MARK: - Finding executables

enum Executables {
    static let home = FileManager.default.homeDirectoryForCurrentUser.path

    static var searchDirs: [String] {
        var dirs = ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin",
                    "\(home)/.npm-global/bin", "\(home)/.bun/bin", "\(home)/.volta/bin", "\(home)/.cargo/bin",
                    "\(home)/Library/pnpm", "\(home)/.yarn/bin", "/usr/bin", "/bin"]
        let nvm = "\(home)/.nvm/versions/node"
        if let versions = try? FileManager.default.contentsOfDirectory(atPath: nvm) {
            dirs += versions.sorted().reversed().map { "\(nvm)/\($0)/bin" }
        }
        return dirs
    }

    /// PATH for child processes: the usual tool folders, so CLIs that are Node scripts can find `node`.
    static var childPath: String { (searchDirs + ["/usr/sbin", "/sbin"]).joined(separator: ":") }

    static func find(_ name: String) -> String? {
        let override = ProcessInfo.processInfo.environment["RELAY_\(name.uppercased())_PATH"]
        if let override = override, FileManager.default.isExecutableFile(atPath: override) { return override }
        for dir in searchDirs {
            let path = "\(dir)/\(name)"
            if FileManager.default.isExecutableFile(atPath: path) { return path }
        }
        return nil
    }

    /// A clean environment: no variables inherited from whatever launched Relay that could redirect an agent's login.
    static func cleanEnvironment() -> [String: String] {
        let inherited = ProcessInfo.processInfo.environment
        var env: [String: String] = [:]
        for key in ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", "LC_ALL", "SSH_AUTH_SOCK", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"] {
            if let value = inherited[key] { env[key] = value }
        }
        env["HOME"] = env["HOME"] ?? home
        env["LANG"] = env["LANG"] ?? "en_US.UTF-8"
        env["PATH"] = childPath
        env["TERM"] = "dumb"
        env["NO_COLOR"] = "1"
        return env
    }
}

// MARK: - Running a child process and reading its output line by line

final class ProcessRunner {
    private var process: Process?
    private(set) var cancelled = false
    private(set) var timedOut = false

    struct Outcome { let status: Int32; let stderr: String; let stdoutTail: String }

    func run(_ executable: String, _ args: [String], cwd: URL, stdin: String?, timeout: Double, onLine: @escaping (String) -> Void) async throws -> Outcome {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = args
        process.currentDirectoryURL = cwd
        process.environment = Executables.cleanEnvironment()
        let outPipe = Pipe(), errPipe = Pipe(), inPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe
        process.standardInput = inPipe
        self.process = process

        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async {
                do { try process.run() } catch {
                    DispatchQueue.main.async { continuation.resume(throwing: AgentFailure("Couldn't start \(executable): \(error.localizedDescription)")) }
                    return
                }
                if let stdin = stdin, let data = stdin.data(using: .utf8) {
                    try? inPipe.fileHandleForWriting.write(contentsOf: data)
                }
                try? inPipe.fileHandleForWriting.close()

                let timer = DispatchWorkItem { [weak self] in
                    guard process.isRunning else { return }
                    self?.timedOut = true
                    process.terminate()
                }
                DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)

                var stderrData = Data()
                let errGroup = DispatchGroup()
                errGroup.enter()
                DispatchQueue.global().async {
                    stderrData = errPipe.fileHandleForReading.readDataToEndOfFile()
                    errGroup.leave()
                }

                var buffer = Data()
                var tail = ""
                let reader = outPipe.fileHandleForReading
                while true {
                    let chunk = reader.availableData
                    if chunk.isEmpty { break }
                    buffer.append(chunk)
                    while let newline = buffer.firstIndex(of: 10) {
                        let line = String(decoding: buffer[buffer.startIndex..<newline], as: UTF8.self)
                        buffer = Data(buffer[buffer.index(after: newline)...])
                        if line.isEmpty { continue }
                        tail = String((tail + line + "\n").suffix(4000))
                        DispatchQueue.main.async { onLine(line) }
                    }
                }
                if !buffer.isEmpty {
                    let line = String(decoding: buffer, as: UTF8.self)
                    tail = String((tail + line).suffix(4000))
                    DispatchQueue.main.async { onLine(line) }
                }
                process.waitUntilExit()
                timer.cancel()
                errGroup.wait()
                let stderr = String(String(decoding: stderrData, as: UTF8.self).suffix(4000))
                let outcome = Outcome(status: process.terminationStatus, stderr: stderr, stdoutTail: tail)
                DispatchQueue.main.async { continuation.resume(returning: outcome) }
            }
        }
    }

    func cancel() {
        cancelled = true
        guard let process = process, process.isRunning else { return }
        process.terminate()
        let pid = process.processIdentifier
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
            if process.isRunning { kill(pid, SIGKILL) }
        }
    }

    /// Short helper for version / status checks.
    static func quick(_ executable: String, _ args: [String], timeout: Double = 8) async -> (status: Int32, output: String)? {
        let runner = ProcessRunner()
        var lines: [String] = []
        guard let outcome = try? await runner.run(executable, args, cwd: FileManager.default.homeDirectoryForCurrentUser, stdin: nil, timeout: timeout, onLine: { lines.append($0) }) else { return nil }
        if runner.timedOut { return nil }
        return (outcome.status, (lines.joined(separator: "\n") + "\n" + outcome.stderr).trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

func parseJSON(_ line: String) -> [String: Any]? {
    guard line.first == "{", let data = line.data(using: .utf8) else { return nil }
    return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

func failureMessage(agent: String, outcome: ProcessRunner.Outcome, runner: ProcessRunner, timeout: Double) -> String {
    if runner.timedOut { return "\(agent) didn't finish within \(Int(timeout / 60)) minutes, so Relay stopped it." }
    let detail = (outcome.stderr.isEmpty ? outcome.stdoutTail : outcome.stderr)
        .split(separator: "\n").suffix(6).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    return detail.isEmpty ? "\(agent) stopped with exit code \(outcome.status)." : "\(agent) stopped: \(detail)"
}

// MARK: - Claude Code

final class ClaudeCodeAdapter: AgentAdapter {
    private let runner = ProcessRunner()
    let path: String
    init(path: String) { self.path = path }

    static func toolLabel(_ name: String, _ input: [String: Any]) -> String {
        func s(_ key: String) -> String { (input[key] as? String) ?? "" }
        func file(_ key: String) -> String { (s(key) as NSString).lastPathComponent }
        switch name {
        case "Read": return "Read \(file("file_path"))"
        case "Edit", "MultiEdit": return "Edited \(file("file_path"))"
        case "Write": return "Wrote \(file("file_path"))"
        case "Bash": return "Ran \(String(s("command").prefix(90)))"
        case "Grep": return "Searched for “\(String(s("pattern").prefix(60)))”"
        case "Glob": return "Listed \(s("pattern"))"
        case "WebSearch": return "Web search: \(String(s("query").prefix(80)))"
        case "WebFetch": return "Opened \(String(s("url").prefix(90)))"
        case "Task", "Agent": return "Started a helper: \(String(s("description").prefix(60)))"
        case "TodoWrite": return "Updated its to-do list"
        default: return name.replacingOccurrences(of: "mcp__", with: "")
        }
    }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        var args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
                    "--append-system-prompt", request.systemPrompt]
        let readTools = "Read,Grep,Glob,WebSearch,WebFetch,TodoWrite"
        switch request.permission {
        case "full":
            args += ["--permission-mode", "acceptEdits", "--allowedTools", "\(readTools),Edit,MultiEdit,Write,NotebookEdit,Bash"]
        case "edit":
            args += ["--permission-mode", "acceptEdits", "--allowedTools", "\(readTools),Edit,MultiEdit,Write,NotebookEdit", "--disallowedTools", "Bash"]
        default:
            args += ["--permission-mode", "default", "--allowedTools", readTools, "--disallowedTools", "Bash,Edit,MultiEdit,Write,NotebookEdit"]
        }
        if let model = request.model, !model.isEmpty { args += ["--model", model] }

        var streamed = ""
        var sawDeltas = false
        var final: String?
        var resultError: String?
        var session: String?
        var model: String?
        var cost: Double?

        let outcome = try await runner.run(path, args, cwd: request.cwd, stdin: request.prompt, timeout: request.timeoutSeconds) { line in
            guard let obj = parseJSON(line), let type = obj["type"] as? String else { return }
            switch type {
            case "system":
                if obj["subtype"] as? String == "init" {
                    if let id = obj["session_id"] as? String { session = id; onEvent(.session(id)) }
                    if let m = obj["model"] as? String { model = m; onEvent(.model(m)) }
                }
            case "stream_event":
                if let event = obj["event"] as? [String: Any], event["type"] as? String == "content_block_delta",
                   let delta = event["delta"] as? [String: Any], delta["type"] as? String == "text_delta",
                   let text = delta["text"] as? String {
                    sawDeltas = true
                    streamed += text
                    onEvent(.text(text))
                }
            case "assistant":
                guard let message = obj["message"] as? [String: Any], let content = message["content"] as? [[String: Any]] else { return }
                for block in content {
                    if block["type"] as? String == "tool_use", let name = block["name"] as? String {
                        onEvent(.tool(ClaudeCodeAdapter.toolLabel(name, block["input"] as? [String: Any] ?? [:])))
                    } else if block["type"] as? String == "text", !sawDeltas, let text = block["text"] as? String {
                        streamed += text + "\n\n"
                        onEvent(.text(text + "\n\n"))
                    }
                }
                if sawDeltas, !streamed.hasSuffix("\n\n") { streamed += "\n\n"; onEvent(.text("\n\n")) }
            case "result":
                if let id = obj["session_id"] as? String { session = id }
                cost = obj["total_cost_usd"] as? Double
                let text = obj["result"] as? String
                if obj["is_error"] as? Bool == true {
                    resultError = text ?? (obj["subtype"] as? String) ?? "Claude Code reported an error."
                } else {
                    final = text
                }
            default: break
            }
        }
        if runner.cancelled { throw CancelledByUser() }
        if let error = resultError {
            if error.localizedCaseInsensitiveContains("not logged in") || error.contains("/login") {
                throw AgentFailure("Claude Code isn't signed in. Open Terminal, run `claude`, and sign in, then retry this step.")
            }
            throw AgentFailure("Claude Code: \(error)")
        }
        if outcome.status != 0 && final == nil {
            throw AgentFailure(failureMessage(agent: "Claude Code", outcome: outcome, runner: runner, timeout: request.timeoutSeconds))
        }
        let text = (final?.isEmpty == false ? final! : streamed).trimmingCharacters(in: .whitespacesAndNewlines)
        return AgentResult(text: text, sessionId: session, model: model, costUsd: cost)
    }

    func cancel() { runner.cancel() }
}

// MARK: - Codex CLI

final class CodexAdapter: AgentAdapter {
    private let runner = ProcessRunner()
    let path: String
    init(path: String) { self.path = path }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let lastMessage = FileManager.default.temporaryDirectory.appendingPathComponent("relay-codex-\(UUID().uuidString).txt")
        defer { try? FileManager.default.removeItem(at: lastMessage) }
        let sandbox = request.permission == "full" ? "danger-full-access" : request.permission == "edit" ? "workspace-write" : "read-only"
        var args = ["exec", "--json", "--skip-git-repo-check", "--sandbox", sandbox, "-C", request.cwd.path, "--output-last-message", lastMessage.path]
        if let model = request.model, !model.isEmpty { args += ["-m", model] }
        args.append("-")
        let prompt = "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"

        var streamed = ""
        var errorText: String?
        var session: String?
        let outcome = try await runner.run(path, args, cwd: request.cwd, stdin: prompt, timeout: request.timeoutSeconds) { line in
            guard let obj = parseJSON(line) else { return }
            let type = obj["type"] as? String ?? ""
            if type == "thread.started", let id = obj["thread_id"] as? String { session = id; onEvent(.session(id)) }
            if type == "error" || type == "turn.failed" {
                errorText = (obj["message"] as? String) ?? ((obj["error"] as? [String: Any])?["message"] as? String) ?? errorText
            }
            var item = obj["item"] as? [String: Any]
            if item == nil, let msg = obj["msg"] as? [String: Any] { item = msg }    // older Codex event shape
            guard let item = item, type.hasPrefix("item.completed") || obj["msg"] != nil else { return }
            let kind = (item["type"] as? String) ?? (item["item_type"] as? String) ?? ""
            switch kind {
            case "agent_message", "assistant_message":
                let text = (item["text"] as? String) ?? (item["message"] as? String) ?? ""
                if !text.isEmpty { streamed += text + "\n\n"; onEvent(.text(text + "\n\n")) }
            case "command_execution", "exec_command_begin":
                let command = (item["command"] as? String) ?? ((item["command"] as? [String])?.joined(separator: " ") ?? "a command")
                onEvent(.tool("Ran \(String(command.prefix(90)))"))
            case "file_change", "patch_apply_begin":
                let changes = (item["changes"] as? [[String: Any]])?.compactMap { ($0["path"] as? String).map { ($0 as NSString).lastPathComponent } } ?? []
                onEvent(.tool(changes.isEmpty ? "Edited files" : "Edited \(changes.joined(separator: ", "))"))
            case "web_search":
                onEvent(.tool("Web search: \((item["query"] as? String) ?? "")"))
            case "mcp_tool_call":
                onEvent(.tool("Used \((item["tool"] as? String) ?? "a tool")"))
            default: break
            }
        }
        if runner.cancelled { throw CancelledByUser() }
        let final = (try? String(contentsOf: lastMessage, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
        if let error = errorText, final?.isEmpty ?? true { throw AgentFailure("Codex: \(error)") }
        if outcome.status != 0 && (final?.isEmpty ?? true) {
            throw AgentFailure(failureMessage(agent: "Codex", outcome: outcome, runner: runner, timeout: request.timeoutSeconds))
        }
        return AgentResult(text: final?.isEmpty == false ? final! : streamed.trimmingCharacters(in: .whitespacesAndNewlines), sessionId: session, model: request.model, costUsd: nil)
    }

    func cancel() { runner.cancel() }
}

// MARK: - Gemini CLI

final class GeminiAdapter: AgentAdapter {
    private let runner = ProcessRunner()
    let path: String
    init(path: String) { self.path = path }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let approval = request.permission == "full" ? "yolo" : request.permission == "edit" ? "auto_edit" : "default"
        var args = ["--output-format", "stream-json", "--approval-mode", approval]
        if let model = request.model, !model.isEmpty { args += ["-m", model] }
        args += ["-p", "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"]

        var streamed = ""
        var plain = ""
        var errorText: String?
        let outcome = try await runner.run(path, args, cwd: request.cwd, stdin: nil, timeout: request.timeoutSeconds) { line in
            guard let obj = parseJSON(line) else { plain += line + "\n"; return }
            switch obj["type"] as? String ?? "" {
            case "init":
                if let id = obj["session_id"] as? String { onEvent(.session(id)) }
                if let m = obj["model"] as? String { onEvent(.model(m)) }
            case "message":
                if obj["role"] as? String == "assistant", let text = obj["content"] as? String {
                    streamed += text
                    onEvent(.text(text))
                }
            case "tool_use":
                let name = (obj["tool_name"] as? String) ?? "a tool"
                let params = obj["parameters"] as? [String: Any] ?? [:]
                let hint = (params["file_path"] as? String).map { ($0 as NSString).lastPathComponent } ?? (params["query"] as? String) ?? (params["command"] as? String) ?? ""
                onEvent(.tool(hint.isEmpty ? "Used \(name)" : "\(name): \(String(hint.prefix(80)))"))
            case "result":
                if obj["status"] as? String == "error" {
                    errorText = ((obj["error"] as? [String: Any])?["message"] as? String) ?? "Gemini reported an error."
                }
            case "error":
                errorText = (obj["message"] as? String) ?? errorText
            default: break
            }
        }
        if runner.cancelled { throw CancelledByUser() }
        let text = (streamed.isEmpty ? plain : streamed).trimmingCharacters(in: .whitespacesAndNewlines)
        if let error = errorText, text.isEmpty { throw AgentFailure("Gemini: \(error)") }
        if outcome.status != 0 && text.isEmpty {
            throw AgentFailure(failureMessage(agent: "Gemini CLI", outcome: outcome, runner: runner, timeout: request.timeoutSeconds))
        }
        if streamed.isEmpty && !plain.isEmpty { onEvent(.replaceText(text)) }
        return AgentResult(text: text, sessionId: nil, model: request.model, costUsd: nil)
    }

    func cancel() { runner.cancel() }
}

// MARK: - Ollama (local models)

final class OllamaAdapter: AgentAdapter {
    static let base = URL(string: "http://127.0.0.1:11434")!
    private var task: Task<AgentResult, Error>?

    static func models() async -> [String]? {
        var request = URLRequest(url: base.appendingPathComponent("api/tags"))
        request.timeoutInterval = 2
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let list = obj["models"] as? [[String: Any]] else { return nil }
        return list.compactMap { $0["name"] as? String }
    }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let work = Task { () throws -> AgentResult in
            var model = request.model ?? ""
            if model.isEmpty {
                guard let first = await OllamaAdapter.models()?.first else { throw AgentFailure("Ollama has no models yet. Run `ollama pull llama3.2` in Terminal.") }
                model = first
            }
            onEvent(.model(model))
            var http = URLRequest(url: OllamaAdapter.base.appendingPathComponent("api/chat"))
            http.httpMethod = "POST"
            http.timeoutInterval = request.timeoutSeconds
            http.setValue("application/json", forHTTPHeaderField: "Content-Type")
            http.httpBody = try JSONSerialization.data(withJSONObject: [
                "model": model, "stream": true,
                "messages": [["role": "system", "content": request.systemPrompt], ["role": "user", "content": request.prompt]]
            ])
            let (bytes, response) = try await URLSession.shared.bytes(for: http)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw AgentFailure("Ollama returned an error for model \(model).") }
            var text = ""
            for try await line in bytes.lines {
                guard let obj = parseJSON(line) else { continue }
                if let error = obj["error"] as? String { throw AgentFailure("Ollama: \(error)") }
                if let piece = (obj["message"] as? [String: Any])?["content"] as? String, !piece.isEmpty {
                    text += piece
                    await MainActor.run { onEvent(.text(piece)) }
                }
            }
            return AgentResult(text: text.trimmingCharacters(in: .whitespacesAndNewlines), sessionId: nil, model: model, costUsd: nil)
        }
        task = work
        do { return try await work.value }
        catch is CancellationError { throw CancelledByUser() }
        catch let error as URLError where error.code == .cancelled { throw CancelledByUser() }
    }

    func cancel() { task?.cancel() }
}

// MARK: - Apple on-device model

final class AppleOnDeviceAdapter: AgentAdapter {
    private var task: Task<AgentResult, Error>?

    static func availability() -> (ready: Bool, detail: String) {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return (true, "Ready · free, private and offline")
            case .unavailable(let reason):
                switch reason {
                case .appleIntelligenceNotEnabled: return (false, "Turn on Apple Intelligence in System Settings to use it")
                case .modelNotReady: return (false, "Apple's model is still downloading")
                case .deviceNotEligible: return (false, "This Mac doesn't support Apple Intelligence")
                @unknown default: return (false, "Not available on this Mac right now")
                }
            }
        }
        #endif
        return (false, "Needs macOS 26 or later")
    }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        #if canImport(FoundationModels)
        if #available(macOS 26.0, *) {
            guard AppleOnDeviceAdapter.availability().ready else { throw AgentFailure(AppleOnDeviceAdapter.availability().detail) }
            // The on-device model has a small context window, so keep the handoff short.
            let prompt = request.prompt.count > 9000 ? String(request.prompt.prefix(4500)) + "\n…\n" + String(request.prompt.suffix(4500)) : request.prompt
            let work = Task { @MainActor () throws -> AgentResult in
                let session = LanguageModelSession(instructions: request.systemPrompt)
                var last = ""
                for try await snapshot in session.streamResponse(to: prompt) {
                    let text = snapshot.content
                    if text.hasPrefix(last) { onEvent(.text(String(text.dropFirst(last.count)))) } else { onEvent(.replaceText(text)) }
                    last = text
                }
                return AgentResult(text: last.trimmingCharacters(in: .whitespacesAndNewlines), sessionId: nil, model: "Apple on-device", costUsd: nil)
            }
            task = work
            do { return try await work.value }
            catch is CancellationError { throw CancelledByUser() }
            catch let error as AgentFailure { throw error }
            catch { throw AgentFailure("Apple's model couldn't answer: \(error.localizedDescription)") }
        }
        #endif
        throw AgentFailure("Apple's on-device model needs macOS 26 or later.")
    }

    func cancel() { task?.cancel() }
}

// MARK: - Handoff to apps that have no command line

final class HandoffAdapter: AgentAdapter {
    let appId: String
    private var continuation: CheckedContinuation<String, Error>?
    init(appId: String) { self.appId = appId }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let brief = "\(request.systemPrompt)\n\n\(request.prompt)"
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(brief, forType: .string)
        let name = AgentRegistry.apps.first { $0.id == appId }?.name ?? "the app"
        do {
            try AgentRegistry.shared.openApp(appId)
            onEvent(.note("Copied the brief and opened \(name). Paste it there, then paste the answer back here."))
        } catch {
            onEvent(.note("Copied the brief. Open \(name), paste it, then paste the answer back here."))
        }
        let text = try await withCheckedThrowingContinuation { (c: CheckedContinuation<String, Error>) in continuation = c }
        return AgentResult(text: text, sessionId: nil, model: name, costUsd: nil)
    }

    func complete(_ text: String) { continuation?.resume(returning: text); continuation = nil }
    func cancel() { continuation?.resume(throwing: CancelledByUser()); continuation = nil }
}

// MARK: - Registry

final class AgentRegistry {
    static var shared: AgentRegistry!

    struct AppInfo { let id: String; let name: String; let maker: String; let bundleIds: [String]; let paths: [String]; let detail: String; let url: String }
    static let apps: [AppInfo] = [
        AppInfo(id: "handoff:chatgpt", name: "ChatGPT", maker: "OpenAI", bundleIds: ["com.openai.chat"], paths: ["/Applications/ChatGPT.app"], detail: "Desktop app · handoff", url: "https://openai.com/chatgpt/download/"),
        AppInfo(id: "handoff:claude", name: "Claude", maker: "Anthropic", bundleIds: ["com.anthropic.claudefordesktop"], paths: ["/Applications/Claude.app"], detail: "Desktop app · handoff", url: "https://claude.ai/download"),
        AppInfo(id: "handoff:manus", name: "Manus", maker: "Manus", bundleIds: [], paths: ["/Applications/Manus Studio.app", "/Applications/Manus.app"], detail: "Desktop app · handoff", url: "https://manus.im"),
        AppInfo(id: "handoff:cardboard", name: "Cardboard", maker: "Cardboard", bundleIds: [], paths: ["/Applications/Cardboard.app"], detail: "Video editor · handoff", url: "https://cardboard.video"),
        AppInfo(id: "handoff:freebuff", name: "Freebuff", maker: "Freebuff", bundleIds: [], paths: ["/Applications/Freebuff.app"], detail: "Opens with the brief copied", url: "https://freebuff.com"),
    ]

    init() { AgentRegistry.shared = self }

    func appURL(_ app: AppInfo) -> URL? {
        for id in app.bundleIds { if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return url } }
        let home = Executables.home
        for path in app.paths + app.paths.map({ "\(home)\($0)" }) where FileManager.default.fileExists(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return nil
    }

    func openApp(_ id: String) throws {
        guard let app = AgentRegistry.apps.first(where: { $0.id == id }) else { throw AgentFailure("Unknown app.") }
        guard let url = appURL(app) else { throw AgentFailure("\(app.name) isn't installed.") }
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
    }

    private func version(_ path: String) async -> String? {
        guard let result = await ProcessRunner.quick(path, ["--version"], timeout: 6), result.status == 0 else { return nil }
        return result.output.split(separator: "\n").first.map { String($0.prefix(40)) }
    }

    func detectAll() async -> [AgentStatus] {
        var list: [AgentStatus] = []

        // Claude Code
        if let path = Executables.find("claude") {
            let version = await version(path)
            var ready = true
            var detail = "Signed in · uses your Claude plan"
            if let status = await ProcessRunner.quick(path, ["auth", "status"], timeout: 8),
               let start = status.output.firstIndex(of: "{"),
               let obj = parseJSON(String(status.output[start...]).replacingOccurrences(of: "\n", with: " ")) {
                ready = obj["loggedIn"] as? Bool ?? true
                if !ready { detail = "Installed · run `claude` in Terminal and sign in" }
            }
            list.append(AgentStatus(id: "claude", name: "Claude Code", maker: "Anthropic", kind: "cli", installed: true, ready: ready, canRun: true, path: path, version: version, detail: detail, installHint: nil, installURL: nil))
        } else {
            list.append(AgentStatus(id: "claude", name: "Claude Code", maker: "Anthropic", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "curl -fsSL https://claude.ai/install.sh | bash", installURL: "https://docs.claude.com/en/docs/claude-code/setup"))
        }

        // Codex CLI
        if let path = Executables.find("codex") {
            let version = await version(path)
            var ready = true
            if let status = await ProcessRunner.quick(path, ["login", "status"], timeout: 8) { ready = status.status == 0 }
            list.append(AgentStatus(id: "codex", name: "Codex", maker: "OpenAI", kind: "cli", installed: true, ready: ready, canRun: true, path: path, version: version, detail: ready ? "Signed in · uses your ChatGPT plan" : "Installed · run `codex login` in Terminal", installHint: nil, installURL: nil))
        } else {
            list.append(AgentStatus(id: "codex", name: "Codex", maker: "OpenAI", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "brew install --cask codex", installURL: "https://developers.openai.com/codex/cli"))
        }

        // Gemini CLI
        if let path = Executables.find("gemini") {
            let version = await version(path)
            list.append(AgentStatus(id: "gemini", name: "Gemini CLI", maker: "Google", kind: "cli", installed: true, ready: true, canRun: true, path: path, version: version, detail: "Installed · uses your Google sign-in", installHint: nil, installURL: nil))
        } else {
            list.append(AgentStatus(id: "gemini", name: "Gemini CLI", maker: "Google", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "brew install gemini-cli", installURL: "https://github.com/google-gemini/gemini-cli"))
        }

        // Apple on-device
        let apple = AppleOnDeviceAdapter.availability()
        list.append(AgentStatus(id: "apple", name: "Apple on-device", maker: "Apple", kind: "builtin", installed: apple.ready || !apple.detail.contains("macOS 26"), ready: apple.ready, canRun: true, path: nil, version: nil, detail: apple.detail, installHint: nil, installURL: nil))

        // Ollama
        if let models = await OllamaAdapter.models() {
            list.append(AgentStatus(id: "ollama", name: "Ollama", maker: "Local models", kind: "local-server", installed: true, ready: !models.isEmpty, canRun: true, path: nil, version: nil, detail: models.isEmpty ? "Running · pull a model first" : "Running · \(models.prefix(3).joined(separator: ", "))", installHint: models.isEmpty ? "ollama pull llama3.2" : nil, installURL: nil))
        } else {
            let installed = Executables.find("ollama") != nil || FileManager.default.fileExists(atPath: "/Applications/Ollama.app")
            list.append(AgentStatus(id: "ollama", name: "Ollama", maker: "Local models", kind: "local-server", installed: installed, ready: false, canRun: true, path: nil, version: nil, detail: installed ? "Installed · open Ollama to start it" : "Not installed", installHint: nil, installURL: "https://ollama.com/download"))
        }

        // Desktop apps (handoff)
        for app in AgentRegistry.apps {
            let url = appURL(app)
            list.append(AgentStatus(id: app.id, name: app.name, maker: app.maker, kind: "app", installed: url != nil, ready: url != nil, canRun: false, path: url?.path, version: nil, detail: url != nil ? app.detail : "Not installed", installHint: nil, installURL: app.url))
        }
        return list
    }

    func makeAdapter(_ id: String) throws -> AgentAdapter {
        switch id {
        case "claude":
            guard let path = Executables.find("claude") else { throw AgentFailure("Claude Code isn't installed.") }
            return ClaudeCodeAdapter(path: path)
        case "codex":
            guard let path = Executables.find("codex") else { throw AgentFailure("Codex isn't installed.") }
            return CodexAdapter(path: path)
        case "gemini":
            guard let path = Executables.find("gemini") else { throw AgentFailure("Gemini CLI isn't installed.") }
            return GeminiAdapter(path: path)
        case "ollama": return OllamaAdapter()
        case "apple": return AppleOnDeviceAdapter()
        default:
            if id.hasPrefix("handoff:") { return HandoffAdapter(appId: id) }
            throw AgentFailure("Relay doesn't know the agent “\(id)”.")
        }
    }

    static func displayName(_ id: String) -> String {
        switch id {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "gemini": return "Gemini CLI"
        case "ollama": return "Ollama"
        case "apple": return "Apple on-device"
        default: return apps.first { $0.id == id }?.name ?? id
        }
    }
}
