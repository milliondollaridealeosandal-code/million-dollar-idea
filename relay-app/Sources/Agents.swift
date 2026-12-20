import AppKit
import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

// MARK: - Adapter interface

struct AgentRequest {
    var systemPrompt: String
    var prompt: String
    let cwd: URL
    let permission: String      // read · edit · full
    let model: String?
    let timeoutSeconds: Double
    var delegation: DelegationInfo? = nil   // set when this agent may hand work to other agents
    var effort: String? = nil               // reasoning effort, only for agents that support it
    var resumeSession: String? = nil        // continue this provider session instead of starting a new one
    var images: [String] = []               // screenshots and uploaded images the agent should look at
    var readDirs: [String] = []             // extra folders the agent may read (uploads), never write
    var mcpServers: [MCPServer] = []        // app tools to attach (e.g. Cardboard's `cb mcp`)
    var stallSeconds: Double = Double(ProcessInfo.processInfo.environment["RELAY_STALL_SECONDS"] ?? "") ?? 90   // give up if the agent's API sends nothing back for this long (env: self-test only)
}

/// An app's own MCP server, started by the agent (stdio).
struct MCPServer { let name: String; let command: String; let args: [String] }

/// Whether an agent has heard anything back from its model API yet.
final class StallWatch { var heard = false; var stalled = false; var done = false }

/// Reads only the endpoint setting from Claude Code's user settings — never its tokens.
enum ClaudeSettings {
    struct Endpoint { let url: URL; let display: String }

    static func customEndpoint() -> Endpoint? {
        let file = ProcessInfo.processInfo.environment["RELAY_CLAUDE_SETTINGS"].map { URL(fileURLWithPath: $0) }   // self-test only
            ?? URL(fileURLWithPath: Executables.home).appendingPathComponent(".claude/settings.json")
        guard let data = try? Data(contentsOf: file),
              let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let env = obj["env"] as? [String: Any],
              let raw = (env["ANTHROPIC_BASE_URL"] as? String)?.trimmingCharacters(in: .whitespaces), !raw.isEmpty,
              let url = URL(string: raw), let host = url.host else { return nil }
        if host == "api.anthropic.com" { return nil }
        return Endpoint(url: url, display: url.port.map { "\(host):\($0)" } ?? host)
    }

    /// Any HTTP answer at all counts; a refused or timed-out connection doesn't.
    static func reachable(_ url: URL) async -> Bool {
        var request = URLRequest(url: url, timeoutInterval: 3)
        request.httpMethod = "HEAD"
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 4
        do { _ = try await URLSession(configuration: config).data(for: request); return true }
        catch { return false }
    }
}

struct AgentResult {
    var text: String
    var sessionId: String?
    var model: String?
    var costUsd: Double?
    var usage: ProviderUsage? = nil
    var toolErrors: [String] = []   // tools that failed during the turn (e.g. a command that couldn't run)
}

enum AgentEvent {
    case text(String)              // streamed text delta
    case replaceText(String)       // whole text so far (models that stream snapshots)
    case tool(String)              // human-readable tool activity
    case toolError(String)         // a tool the agent used failed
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

/// The provider couldn't continue the saved session; the caller may start a new one.
struct ResumeFailed: LocalizedError { let message: String; var errorDescription: String? { "Couldn't continue the earlier session: \(message)" } }

/// A run that ended in failure: the provider reported an error, exited unsuccessfully or timed out.
/// Whatever it printed first, and any usage it reported, are kept for the user — but it is never treated as finished.
struct AgentRunFailure: LocalizedError {
    let message: String
    var partial: String = ""
    var usage: ProviderUsage? = nil
    var costUsd: Double? = nil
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
        if let override = ProcessInfo.processInfo.environment["RELAY_\(name.uppercased())_PATH"] {
            // Set but not executable (e.g. /nonexistent) hides the agent — the self-test uses this so it never calls real agents.
            return FileManager.default.isExecutableFile(atPath: override) ? override : nil
        }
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
    private let lock = NSLock()
    private var _cancelled = false
    private(set) var timedOut = false
    var cancelled: Bool { lock.lock(); defer { lock.unlock() }; return _cancelled }

    struct Outcome { let status: Int32; let stderr: String; let stdoutTail: String }

    /// Writing to a child that already exited must not kill Relay.
    private static let ignoreSigpipe: Void = { signal(SIGPIPE, SIG_IGN) }()

    /// Runs a child process. Output is read while input is written (so a child that writes before reading can't
    /// deadlock), the timeout starts the moment the child launches, and a runner cancelled before launch never launches.
    func run(_ executable: String, _ args: [String], cwd: URL, stdin: String?, timeout: Double, env extraEnv: [String: String] = [:], onLine: @escaping (String) -> Void) async throws -> Outcome {
        _ = ProcessRunner.ignoreSigpipe
        let process = Process()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = args
        process.currentDirectoryURL = cwd
        process.environment = Executables.cleanEnvironment().merging(extraEnv) { _, new in new }
        let outPipe = Pipe(), errPipe = Pipe(), inPipe = Pipe()
        process.standardOutput = outPipe
        process.standardError = errPipe
        process.standardInput = inPipe

        return try await withCheckedThrowingContinuation { continuation in
            DispatchQueue.global(qos: .userInitiated).async { [self] in
                // Launch and cancellation are one decision: Stop before this point means the child never starts.
                lock.lock()
                if _cancelled {
                    lock.unlock()
                    DispatchQueue.main.async { continuation.resume(throwing: CancelledByUser()) }
                    return
                }
                do { try process.run() } catch {
                    lock.unlock()
                    DispatchQueue.main.async { continuation.resume(throwing: AgentFailure("Couldn't start \(executable): \(error.localizedDescription)")) }
                    return
                }
                self.process = process
                lock.unlock()

                let timer = DispatchWorkItem { [weak self] in
                    guard process.isRunning else { return }
                    self?.timedOut = true
                    ProcessTree.stop(process.processIdentifier)
                }
                DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: timer)

                let finished = Flag()
                let readers = DispatchGroup()
                var stderrTail = Data()
                var tail = ""

                // stderr: keep only the last 64 KB.
                readers.enter()
                DispatchQueue.global().async {
                    ProcessRunner.drain(errPipe.fileHandleForReading.fileDescriptor, until: finished) { chunk in
                        stderrTail.append(chunk)
                        if stderrTail.count > 65_536 { stderrTail = stderrTail.suffix(65_536) }
                    }
                    readers.leave()
                }

                // stdout: split into lines; a line longer than 16 MB is cut so one runaway event can't exhaust memory.
                readers.enter()
                DispatchQueue.global().async {
                    var buffer = Data()
                    ProcessRunner.drain(outPipe.fileHandleForReading.fileDescriptor, until: finished) { chunk in
                        buffer.append(chunk)
                        if buffer.count > 16_000_000, buffer.firstIndex(of: 10) == nil {
                            let line = String(decoding: buffer.prefix(16_000_000), as: UTF8.self)
                            buffer = Data()
                            DispatchQueue.main.async { onLine(line) }
                            return
                        }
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
                    readers.leave()
                }

                // stdin: written on its own thread, so a child that never reads can't block anything.
                DispatchQueue.global().async {
                    if let stdin, let data = stdin.data(using: .utf8) {
                        try? inPipe.fileHandleForWriting.write(contentsOf: data)
                    }
                    try? inPipe.fileHandleForWriting.close()
                }

                process.waitUntilExit()
                timer.cancel()
                // Something the child started may still hold the output pipes open. Give the readers a moment, then stop reading.
                if readers.wait(timeout: .now() + 2) == .timedOut { finished.set() }
                readers.wait()
                try? outPipe.fileHandleForReading.close()
                try? errPipe.fileHandleForReading.close()
                let stderr = String(String(decoding: stderrTail, as: UTF8.self).suffix(4000))
                let outcome = Outcome(status: process.terminationStatus, stderr: stderr, stdoutTail: tail)
                DispatchQueue.main.async { continuation.resume(returning: outcome) }
            }
        }
    }

    final class Flag { private let lock = NSLock(); private var value = false
        func set() { lock.lock(); value = true; lock.unlock() }
        var isSet: Bool { lock.lock(); defer { lock.unlock() }; return value } }

    /// Reads a file descriptor until end of file, or until `finished` is set (checked every 200 ms).
    static func drain(_ fd: Int32, until finished: Flag, _ onChunk: (Data) -> Void) {
        var buf = [UInt8](repeating: 0, count: 65_536)
        while !finished.isSet {
            var p = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let ready = poll(&p, 1, 200)
            if ready < 0 { if errno == EINTR { continue } else { break } }
            if ready == 0 { continue }
            let n = read(fd, &buf, buf.count)
            if n > 0 { onChunk(Data(buf[0..<n])) }
            else if n == 0 { break }
            else if errno != EINTR && errno != EAGAIN { break }
        }
    }

    /// Stops the agent and everything it started (shells, MCP servers, helpers), so nothing keeps changing files.
    /// Before launch, it makes sure the agent never starts.
    func cancel() {
        lock.lock()
        _cancelled = true
        let running = process?.isRunning == true ? process : nil
        lock.unlock()
        if let running { ProcessTree.stop(running.processIdentifier) }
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

/// A process and all of its descendants, found through the kernel's process table.
enum ProcessTree {
    static func descendants(of root: pid_t) -> [pid_t] {
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0]
        var size = 0
        guard sysctl(&mib, 4, nil, &size, nil, 0) == 0, size > 0 else { return [] }
        var procs = [kinfo_proc](repeating: kinfo_proc(), count: size / MemoryLayout<kinfo_proc>.stride + 16)
        size = procs.count * MemoryLayout<kinfo_proc>.stride
        guard sysctl(&mib, 4, &procs, &size, nil, 0) == 0 else { return [] }
        let count = size / MemoryLayout<kinfo_proc>.stride
        var children: [pid_t: [pid_t]] = [:]
        for p in procs.prefix(count) { children[p.kp_eproc.e_ppid, default: []].append(p.kp_proc.p_pid) }
        var out: [pid_t] = [], queue = [root]
        while let next = queue.popLast() {
            for child in children[next] ?? [] where child != root && !out.contains(child) { out.append(child); queue.append(child) }
        }
        return out
    }

    /// SIGTERM to the whole tree (found before anything is killed, so orphans aren't missed), SIGKILL after 3 seconds.
    static func stop(_ root: pid_t) {
        let tree = descendants(of: root) + [root]
        for pid in tree { kill(pid, SIGTERM) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 3) {
            for pid in tree where kill(pid, 0) == 0 { kill(pid, SIGKILL) }
        }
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
    static let efforts = ["low", "medium", "high", "xhigh", "max"]   // `claude --effort`, Claude Code 2.1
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
        case "mcp__relay__delegate": return "Handed work to \(AgentRegistry.displayName(s("agent")))"
        case "mcp__relay__list_agents": return "Checked which agents can help"
        default: return name.replacingOccurrences(of: "mcp__", with: "")
        }
    }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        var args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
                    "--append-system-prompt", request.systemPrompt]
        let readTools = "Read,Grep,Glob,WebSearch,WebFetch,TodoWrite"
        // Claude Code enforces these itself. dontAsk refuses anything not listed instead of waiting for an approval nobody can see.
        switch request.permission {
        case "full":
            args += ["--permission-mode", "acceptEdits", "--allowedTools", "\(readTools),Edit,MultiEdit,Write,NotebookEdit,Bash"]
        case "edit":
            args += ["--permission-mode", "acceptEdits", "--allowedTools", "\(readTools),Edit,MultiEdit,Write,NotebookEdit", "--disallowedTools", "Bash"]
        default:
            args += ["--permission-mode", "dontAsk", "--allowedTools", readTools, "--disallowedTools", "Bash,Edit,MultiEdit,Write,NotebookEdit"]
        }
        if let model = request.model, !model.isEmpty { args += ["--model", model] }
        if let effort = request.effort, ClaudeCodeAdapter.efforts.contains(effort) { args += ["--effort", effort] }
        if let session = request.resumeSession, !session.isEmpty { args += ["--resume", session] }
        // Screenshots and uploads live in Relay's data folder: let Claude Code's Read tool open them.
        for dir in Set(request.images.map { ($0 as NSString).deletingLastPathComponent } + request.readDirs) { args += ["--add-dir", dir] }
        var env: [String: String] = [:]
        if let delegation = request.delegation {
            // Relay's delegate tool, plus permission to call it. MCP_TOOL_TIMEOUT lets a delegated agent work for up to an hour.
            if let i = args.firstIndex(of: "--allowedTools") { args[i + 1] += ",mcp__relay__delegate,mcp__relay__list_agents" }
            args += ["--mcp-config", delegation.claudeConfigJSON]
            env["MCP_TOOL_TIMEOUT"] = "3600000"
        }
        // App tools (Cardboard): their own MCP server, and permission to use its tools.
        for server in request.mcpServers {
            let config: [String: Any] = ["mcpServers": [server.name: ["type": "stdio", "command": server.command, "args": server.args]]]
            if let data = try? JSONSerialization.data(withJSONObject: config), let json = String(data: data, encoding: .utf8) {
                args += ["--mcp-config", json]
                if let i = args.firstIndex(of: "--allowedTools") { args[i + 1] += ",mcp__\(server.name)" }
            }
        }

        // Claude Code retries a dead API connection for a long time without saying so. If nothing comes back from the
        // API within 90 seconds, stop and explain instead of leaving the step "working" forever.
        let watch = StallWatch()
        let stallSeconds = request.stallSeconds
        Task { @MainActor [runner] in
            try? await Task.sleep(nanoseconds: UInt64(stallSeconds * 1_000_000_000))
            if !watch.heard && !watch.done { watch.stalled = true; runner.cancel() }
        }
        defer { watch.done = true }

        var streamed = ""
        var sawDeltas = false
        var final: String?
        var resultError: String?
        var session: String?
        var model: String?
        var cost: Double?
        var usage: ProviderUsage?

        let outcome = try await runner.run(path, args, cwd: request.cwd, stdin: request.prompt, timeout: request.timeoutSeconds, env: env) { line in
            guard let obj = parseJSON(line), let type = obj["type"] as? String else { return }
            if ["stream_event", "assistant", "result", "user"].contains(type) { watch.heard = true }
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
                if let u = obj["usage"] as? [String: Any] {
                    usage = ProviderUsage(inputTokens: u["input_tokens"] as? Int, outputTokens: u["output_tokens"] as? Int, cachedInputTokens: u["cache_read_input_tokens"] as? Int, cacheWriteTokens: u["cache_creation_input_tokens"] as? Int, source: "Claude Code result")
                }
                let text = obj["result"] as? String
                if obj["is_error"] as? Bool == true {
                    resultError = text ?? (obj["subtype"] as? String) ?? "Claude Code reported an error."
                } else {
                    final = text
                }
            default: break
            }
        }
        if watch.stalled {
            let gateway = ClaudeSettings.customEndpoint()
            throw AgentFailure(gateway != nil
                ? "Claude Code got no reply from its API in \(Int(stallSeconds)) seconds. Your Claude Code settings send requests to \(gateway!.display); check that gateway is running."
                : "Claude Code got no reply from Anthropic's API in \(Int(stallSeconds)) seconds. Check your internet connection, then retry.")
        }
        if runner.cancelled { throw CancelledByUser() }
        let partial = streamed.trimmingCharacters(in: .whitespacesAndNewlines)
        if let error = resultError {
            if request.resumeSession != nil, ClaudeCodeAdapter.isResumeFailure(error) { throw ResumeFailed(message: error) }
            if error.localizedCaseInsensitiveContains("not logged in") || error.contains("/login") {
                throw AgentRunFailure(message: "Claude Code isn't signed in. Open Terminal, run `claude`, and sign in, then retry this step.", partial: partial, usage: usage, costUsd: cost)
            }
            throw AgentRunFailure(message: "Claude Code: \(error)", partial: partial, usage: usage, costUsd: cost)
        }
        if outcome.status != 0 || runner.timedOut || final == nil {
            if request.resumeSession != nil, ClaudeCodeAdapter.isResumeFailure(outcome.stderr + outcome.stdoutTail) { throw ResumeFailed(message: String(outcome.stderr.prefix(300))) }
            let message = final == nil && outcome.status == 0 && !runner.timedOut
                ? "Claude Code ended without a final result."
                : failureMessage(agent: "Claude Code", outcome: outcome, runner: runner, timeout: request.timeoutSeconds)
            throw AgentRunFailure(message: message, partial: partial, usage: usage, costUsd: cost)
        }
        let text = (final?.isEmpty == false ? final! : streamed).trimmingCharacters(in: .whitespacesAndNewlines)
        return AgentResult(text: text, sessionId: session, model: model, costUsd: cost, usage: usage)
    }

    static func isResumeFailure(_ text: String) -> Bool {
        text.localizedCaseInsensitiveContains("no conversation found") || text.localizedCaseInsensitiveContains("session not found")
    }

    func cancel() { runner.cancel() }
}

// MARK: - Codex CLI

final class CodexAdapter: AgentAdapter {
    static let efforts = ["minimal", "low", "medium", "high", "xhigh"]   // config key model_reasoning_effort
    private let runner = ProcessRunner()
    let path: String
    init(path: String) { self.path = path }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        let lastMessage = FileManager.default.temporaryDirectory.appendingPathComponent("relay-codex-\(UUID().uuidString).txt")
        defer { try? FileManager.default.removeItem(at: lastMessage) }
        // Codex's own sandbox enforces access. Relay never uses danger-full-access: "Run commands" stays inside the folder.
        let sandbox = request.permission == "read" ? "read-only" : "workspace-write"
        var args = ["exec", "--json", "--skip-git-repo-check", "--sandbox", sandbox, "-C", request.cwd.path, "--output-last-message", lastMessage.path]
        if request.permission == "full" { args += ["-c", "sandbox_workspace_write.network_access=true"] }
        if let delegation = request.delegation { args += delegation.codexOverrides }
        for server in request.mcpServers {
            func q(_ s: String) -> String { String(data: try! JSONSerialization.data(withJSONObject: [s]), encoding: .utf8)!.dropFirst().dropLast().description }
            args += ["-c", "mcp_servers.\(server.name).command=\(q(server.command))",
                     "-c", "mcp_servers.\(server.name).args=[\(server.args.map(q).joined(separator: ","))]"]
        }
        if let model = request.model, !model.isEmpty { args += ["-m", model] }
        if let effort = request.effort, CodexAdapter.efforts.contains(effort) { args += ["-c", "model_reasoning_effort=\"\(effort)\""] }
        for image in request.images { args.append("--image=\(image)") }   // `=` form so the list can't swallow the trailing "-"
        // `codex exec resume <id>`: -C and --sandbox must come before `resume`.
        if let session = request.resumeSession, !session.isEmpty { args += ["resume", session] }
        args.append("-")
        let prompt = "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"

        var streamed = ""
        var errorText: String?
        var session: String?
        var usage: ProviderUsage?
        var toolErrors: [String] = []
        let outcome = try await runner.run(path, args, cwd: request.cwd, stdin: prompt, timeout: request.timeoutSeconds) { line in
            guard let obj = parseJSON(line) else { return }
            let type = obj["type"] as? String ?? ""
            if type == "turn.completed", let u = obj["usage"] as? [String: Any] {
                usage = ProviderUsage(inputTokens: u["input_tokens"] as? Int, outputTokens: u["output_tokens"] as? Int, cachedInputTokens: u["cached_input_tokens"] as? Int, source: "Codex turn.completed")
            }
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
                let exit = item["exit_code"] as? Int
                if (item["status"] as? String) == "failed" || (exit != nil && exit != 0) {
                    let why = ((item["aggregated_output"] as? String) ?? "").split(separator: "\n").last.map(String.init) ?? "exit \(exit ?? -1)"
                    let label = "Command failed: \(String(command.prefix(70))) — \(String(why.prefix(120)))"
                    toolErrors.append(label)
                    onEvent(.toolError(label))
                } else {
                    onEvent(.tool("Ran \(String(command.prefix(90)))"))
                }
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
        let partial = (final?.isEmpty == false ? final! : streamed).trimmingCharacters(in: .whitespacesAndNewlines)
        if let error = errorText {
            if request.resumeSession != nil, error.localizedCaseInsensitiveContains("session") || error.localizedCaseInsensitiveContains("rollout") { throw ResumeFailed(message: error) }
            throw AgentRunFailure(message: "Codex: \(error)", partial: partial, usage: usage)
        }
        if outcome.status != 0 || runner.timedOut {
            throw AgentRunFailure(message: failureMessage(agent: "Codex", outcome: outcome, runner: runner, timeout: request.timeoutSeconds), partial: partial, usage: usage)
        }
        return AgentResult(text: partial, sessionId: session, model: request.model, costUsd: nil, usage: usage, toolErrors: toolErrors)
    }

    func cancel() { runner.cancel() }
}

// MARK: - Gemini CLI

final class GeminiAdapter: AgentAdapter {
    private let runner = ProcessRunner()
    let path: String
    init(path: String) { self.path = path }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        // Gemini CLI 0.71: "plan" is its read-only mode; auto_edit approves edits only (shell needs approval, refused headless).
        let approval = request.permission == "full" ? "yolo" : request.permission == "edit" ? "auto_edit" : "plan"
        var args = ["--output-format", "stream-json", "--approval-mode", approval]
        if let model = request.model, !model.isEmpty { args += ["-m", model] }
        for dir in Set(request.readDirs + request.images.map { ($0 as NSString).deletingLastPathComponent }) { args += ["--include-directories", dir] }
        args += ["-p", "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"]

        var streamed = ""
        var plain = ""
        var usage: ProviderUsage?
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
                if let stats = obj["stats"] as? [String: Any] {
                    usage = ProviderUsage(inputTokens: stats["input_tokens"] as? Int, outputTokens: stats["output_tokens"] as? Int, cachedInputTokens: stats["cached"] as? Int, totalTokens: stats["total_tokens"] as? Int, source: "Gemini result stats")
                }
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
        if let error = errorText { throw AgentRunFailure(message: "Gemini: \(error)", partial: text, usage: usage) }
        if outcome.status != 0 || runner.timedOut {
            throw AgentRunFailure(message: failureMessage(agent: "Gemini CLI", outcome: outcome, runner: runner, timeout: request.timeoutSeconds), partial: text, usage: usage)
        }
        if streamed.isEmpty && !plain.isEmpty { onEvent(.replaceText(text)) }
        return AgentResult(text: text, sessionId: nil, model: request.model, costUsd: nil, usage: usage)
    }

    func cancel() { runner.cancel() }
}

// MARK: - Ollama (local models)

final class OllamaAdapter: AgentAdapter {
    private var cancelledBeforeStart = false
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
        if cancelledBeforeStart { throw CancelledByUser() }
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
            var usage: ProviderUsage?
            for try await line in bytes.lines {
                guard let obj = parseJSON(line) else { continue }
                if let error = obj["error"] as? String { throw AgentFailure("Ollama: \(error)") }
                if obj["done"] as? Bool == true {
                    usage = ProviderUsage(inputTokens: obj["prompt_eval_count"] as? Int, outputTokens: obj["eval_count"] as? Int, source: "Ollama completion")
                }
                if let piece = (obj["message"] as? [String: Any])?["content"] as? String, !piece.isEmpty {
                    text += piece
                    await MainActor.run { onEvent(.text(piece)) }
                }
            }
            return AgentResult(text: text.trimmingCharacters(in: .whitespacesAndNewlines), sessionId: nil, model: model, costUsd: nil, usage: usage)
        }
        task = work
        do { return try await work.value }
        catch is CancellationError { throw CancelledByUser() }
        catch let error as URLError where error.code == .cancelled { throw CancelledByUser() }
    }

    func cancel() { cancelledBeforeStart = true; task?.cancel() }
}

// MARK: - Apple on-device model

final class AppleOnDeviceAdapter: AgentAdapter {
    private var cancelledBeforeStart = false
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
        if cancelledBeforeStart { throw CancelledByUser() }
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

    func cancel() { cancelledBeforeStart = true; task?.cancel() }
}

// MARK: - Handoff to apps that have no command line

final class HandoffAdapter: AgentAdapter {
    private var cancelledBeforeStart = false
    let appId: String
    private var continuation: CheckedContinuation<String, Error>?
    init(appId: String) { self.appId = appId }

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        if cancelledBeforeStart { throw CancelledByUser() }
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
    func cancel() { cancelledBeforeStart = true; continuation?.resume(throwing: CancelledByUser()); continuation = nil }
}

// MARK: - Registry

final class AgentRegistry {
    static var shared: AgentRegistry!
    private(set) var lastStatuses: [AgentStatus] = []
    private(set) var lastCheckedAt: Double = 0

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

        // Claude Code — connected only when `claude auth status` says so. Unreadable or missing status is "unknown", never ready.
        if let path = Executables.find("claude") {
            let version = await version(path)
            var s = AgentStatus(id: "claude", name: "Claude Code", maker: "Anthropic", kind: "cli", installed: true, ready: false, canRun: true, path: path, version: version, detail: "", installHint: nil, installURL: nil)
            s.provider = "Anthropic"
            let status = await ProcessRunner.quick(path, ["auth", "status"], timeout: 10)
            let obj = status.flatMap { st in st.output.firstIndex(of: "{").flatMap { parseJSON(String(st.output[$0...]).replacingOccurrences(of: "\n", with: " ")) } }
            let gateway = ClaudeSettings.customEndpoint()
            if let gateway {
                // Claude Code's own settings send every request to another server. Its sign-in status doesn't apply then;
                // what matters is whether that server answers.
                s.authMethod = "Custom gateway at \(gateway.display) (from ~/.claude/settings.json)"
                if await ClaudeSettings.reachable(gateway.url) {
                    s.ready = true; s.authState = "connected"
                    s.detail = "Uses the gateway set in your Claude Code settings · \(gateway.display)"
                } else {
                    s.authState = "needs_attention"
                    s.detail = "Claude Code is set to send requests to \(gateway.display), but nothing is answering there. Start that gateway, or remove ANTHROPIC_BASE_URL from ~/.claude/settings.json to use your Claude account."
                }
            } else if status == nil {
                s.authState = "unknown"; s.detail = "Couldn't check sign-in (the status check timed out). Check again or Test connection."
            } else if let obj, let loggedIn = obj["loggedIn"] as? Bool {
                if loggedIn {
                    s.ready = true; s.authState = "connected"
                    s.authMethod = AgentRegistry.claudeAuthLabel(obj)
                    let who = obj["email"] as? String
                    let plan = obj["subscriptionType"] as? String
                    s.account = [who, plan.map { "Claude \($0.capitalized)" }].compactMap { $0 }.joined(separator: " · ").nilIfEmpty
                    s.detail = "Signed in · \(s.authMethod ?? "sign-in method not reported")"
                } else {
                    s.authState = "signed_out"; s.detail = "Installed · not signed in"
                }
            } else {
                s.authState = "unknown"; s.detail = "Claude Code's status couldn't be read. Check again or Test connection."
            }
            list.append(s)
        } else {
            var s = AgentStatus(id: "claude", name: "Claude Code", maker: "Anthropic", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "curl -fsSL https://claude.ai/install.sh | bash", installURL: "https://docs.claude.com/en/docs/claude-code/setup")
            s.provider = "Anthropic"
            list.append(s)
        }

        // Codex CLI — `codex login status` names the method: ChatGPT sign-in or API key.
        if let path = Executables.find("codex") {
            let version = await version(path)
            var s = AgentStatus(id: "codex", name: "Codex", maker: "OpenAI", kind: "cli", installed: true, ready: false, canRun: true, path: path, version: version, detail: "", installHint: nil, installURL: nil)
            s.provider = "OpenAI"
            if let status = await ProcessRunner.quick(path, ["login", "status"], timeout: 10) {
                let text = status.output.lowercased()
                if text.contains("not logged in") {
                    s.authState = "signed_out"; s.detail = "Installed · not signed in"
                } else if status.status == 0 && text.contains("logged in") {
                    s.ready = true; s.authState = "connected"
                    s.authMethod = text.contains("chatgpt") ? "Codex via ChatGPT" : text.contains("api key") ? "Codex via API key (billed per use)" : "Authentication method unknown"
                    s.detail = "Signed in · \(s.authMethod!)"
                } else if status.status != 0 && !text.contains("logged in") && (text.contains("login") || text.contains("sign in")) {
                    s.authState = "signed_out"; s.detail = "Installed · not signed in"
                } else {
                    s.authState = "unknown"; s.detail = "Codex's sign-in status couldn't be read. Check again or Test connection."
                }
            } else {
                s.authState = "unknown"; s.detail = "Couldn't check sign-in (the status check timed out)."
            }
            list.append(s)
        } else {
            var s = AgentStatus(id: "codex", name: "Codex", maker: "OpenAI", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "brew install --cask codex", installURL: "https://developers.openai.com/codex/cli")
            s.provider = "OpenAI"
            list.append(s)
        }

        // Gemini CLI has no status command, so sign-in is unknown until a Test connection succeeds.
        if let path = Executables.find("gemini") {
            let version = await version(path)
            var s = AgentStatus(id: "gemini", name: "Gemini CLI", maker: "Google", kind: "cli", installed: true, ready: false, canRun: true, path: path, version: version, detail: "", installHint: nil, installURL: nil)
            s.provider = "Google"
            if let verified = ConnectionChecks.shared.verified(path: path, id: "gemini") {
                s.ready = true; s.authState = "connected"; s.authMethod = "Verified by a test request"
                s.detail = "Answered a test request \(ConnectionChecks.ago(verified))"
            } else {
                s.authState = "unknown"; s.detail = "Installed · sign-in can't be checked. Sign in, then Test connection."
            }
            list.append(s)
        } else {
            var s = AgentStatus(id: "gemini", name: "Gemini CLI", maker: "Google", kind: "cli", installed: false, ready: false, canRun: true, path: nil, version: nil, detail: "Not installed", installHint: "brew install gemini-cli", installURL: "https://github.com/google-gemini/gemini-cli")
            s.provider = "Google"
            list.append(s)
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

        // Manus through its API, with the user's own key (in the Keychain). Checked against Manus when connected or tested.
        var manus = AgentStatus(id: "manus", name: "Manus", maker: "Manus", kind: "api", installed: true, ready: false, canRun: true, path: nil, version: nil, detail: "", installHint: nil, installURL: "https://manus.im/app#settings/developers")
        manus.provider = "Manus"
        if ManusAPI.key != nil {
            let meta = ConnectionChecks.shared.meta("manus")
            manus.ready = true; manus.authState = "connected"
            manus.authMethod = "Manus API key (in your Keychain) · uses your Manus credits"
            manus.account = meta["email"] ?? meta["name"]
            manus.detail = "Connected · tasks run in Manus's cloud and use your Manus credits"
        } else {
            manus.authState = "signed_out"
            manus.detail = "Connect with an API key from Manus → Settings → Developers"
        }
        list.append(manus)

        // Desktop apps (handoff)
        for app in AgentRegistry.apps {
            let url = appURL(app)
            list.append(AgentStatus(id: app.id, name: app.name, maker: app.maker, kind: "app", installed: url != nil, ready: url != nil, canRun: false, path: url?.path, version: nil, detail: url != nil ? app.detail : "Not installed", installHint: nil, installURL: app.url))
        }
        // Other command-line agents, local model servers and agents the user added
        list += await detectExtra()
        // Self-test isolation: only the listed stand-ins and agents the test itself adds are visible.
        if let allowed = AgentRegistry.testAllowList { list = list.filter { allowed.contains($0.id) || $0.id.hasPrefix("custom:") } }
        let checked = now()
        let result = list.map { status -> AgentStatus in
            var s = status
            s.checkedAt = checked
            if s.authState == nil {
                s.authState = !s.installed ? "not_installed" : s.ready ? "connected" : "needs_attention"
            }
            if !s.installed { s.authState = "not_installed" }
            s.access = AgentRegistry.accessMatrix(for: s)
            s.efforts = s.id == "claude" ? ClaudeCodeAdapter.efforts : s.id == "codex" ? CodexAdapter.efforts : nil
            return s
        }
        let annotated = AgentRegistry.annotateVia(HandoffPolicy.apply(result))
        await MainActor.run { self.lastStatuses = annotated; self.lastCheckedAt = checked }
        return annotated
    }

    /// The latest detection, re-checked if it's older than a minute. Used to refuse runs with agents that aren't connected.
    func freshStatuses() async -> [AgentStatus] {
        if !lastStatuses.isEmpty, now() - lastCheckedAt < 60_000 { return lastStatuses }
        return await detectAll()
    }

    /// For each desktop app: which connected agent can run its steps on the same account, and whether it can right now.
    static func annotateVia(_ list: [AgentStatus]) -> [AgentStatus] {
        func ready(_ id: String) -> Bool { list.first { $0.id == id }?.ready == true }
        return list.map { status in
            var s = status
            switch s.id {
            case "handoff:chatgpt":
                s.runsVia = "codex"; s.runsViaReady = ready("codex")
                s.runsViaNote = ready("codex") ? "Runs automatically with Codex on your ChatGPT account" : "Connect Codex (it uses your ChatGPT account) to run this automatically"
            case "handoff:claude":
                s.runsVia = "claude"; s.runsViaReady = ready("claude")
                s.runsViaNote = ready("claude") ? "Runs automatically with Claude Code on your Claude account" : "Connect Claude Code (it uses your Claude account) to run this automatically"
            case "handoff:manus":
                s.runsVia = "manus"; s.runsViaReady = ready("manus")
                s.runsViaReady = false
                s.runsViaNote = "Automatic handoff unavailable: Manus only offers API-key access. Use the Manus app by hand."
            case "handoff:cardboard":
                let cb = Executables.find("cb") ?? Executables.find("cardboard")
                let driver = ready("claude") ? "claude" : ready("codex") ? "codex" : nil
                s.runsVia = driver ?? "claude"; s.runsViaReady = cb != nil && driver != nil
                s.runsViaNote = cb == nil ? "Install Cardboard's agent tools (in Cardboard: File › Install Agent Tools…) to run this automatically"
                    : driver == nil ? "Connect Claude Code or Codex to drive Cardboard's tools"
                    : "Runs automatically: \(displayName(driver!)) edits your project with Cardboard's own tools"
            default: break
            }
            return s
        }
    }

    /// What each access level really allows for an agent. "enforced" means the agent's own permission system or sandbox stops
    /// anything beyond it; a prompt instruction alone never counts.
    static func accessMatrix(for a: AgentStatus) -> [String: AccessInfo] {
        func info(_ supported: Bool, _ label: String, _ enforcement: String, _ note: String = "") -> AccessInfo {
            AccessInfo(supported: supported, label: label, enforcement: enforcement, note: note)
        }
        switch a.id {
        case "claude":
            return ["read": info(true, "Reads files and searches the web; can't edit files or run commands", "enforced", "Claude Code refuses tools outside the allowed list."),
                    "edit": info(true, "Reads and edits files; no shell commands", "enforced", "Claude Code auto-accepts edits only inside the working folder; Bash is blocked."),
                    "full": info(true, "Edits files and runs shell commands", "partial", "Commands run as your Mac user and aren't confined to the folder. Claude Code's permission rules still apply.")]
        case "codex":
            return ["read": info(true, "Read-only sandbox: reads files and may run read-only commands; no writes, no network", "enforced", "Enforced by Codex's macOS sandbox."),
                    "edit": info(true, "Edits files in the folder; Codex may also run commands inside its folder sandbox", "partial", "Codex can't turn commands off, so this level also allows sandboxed commands in the folder."),
                    "full": info(true, "Edits files and runs commands inside the folder sandbox, with network access", "enforced", "Relay never gives Codex full disk access.")]
        case "gemini":
            return ["read": info(true, "Plan (read-only) mode: reads and searches, no edits or commands", "enforced", "Gemini CLI's own read-only approval mode."),
                    "edit": info(true, "Edits files; shell commands need approval and are refused", "partial", "Gemini CLI auto-approves edits only."),
                    "full": info(true, "Runs any tool without asking (YOLO mode)", "none", "Not confined to the folder.")]
        case "ollama", "apple":
            let text = info(true, "Text only: can't read or change files", "enforced", "This model has no tools.")
            return ["read": text, "edit": text, "full": text]
        case "manus":
            let cloud = info(true, "Works in Manus's own cloud computer: can't read or change files on this Mac", "enforced", "Manus has no access to this Mac; results come back as text and download links.")
            return ["read": cloud, "edit": cloud, "full": cloud]
        default:
            if a.kind == "app" {
                let manual = info(true, "You do this step by hand in the app", "none", "Relay copies the task and waits for you to paste the result.")
                return ["read": manual, "edit": manual, "full": manual]
            }
            if a.custom?.kind == "server" || a.kind == "local-server" {
                let text = info(true, "Text only: can't read or change files", "enforced", "A model server has no tools.")
                return ["read": text, "edit": text, "full": text]
            }
            let open = info(true, "Runs with your Mac user's permissions in the folder", "none", "Relay can't limit what a command-line agent it doesn't know does.")
            return ["read": open, "edit": open, "full": open]
        }
    }

    /// How Claude Code says it's signed in, in words. Only uses what `claude auth status` reports.
    static func claudeAuthLabel(_ obj: [String: Any]) -> String {
        let method = (obj["authMethod"] as? String ?? "").lowercased()
        var label: String
        switch method {
        case "claude.ai", "claudeai", "oauth", "subscription": label = "Claude subscription sign-in"
        case "apikey", "api_key", "api-key", "console": label = "Anthropic API key (billed per use)"
        case "oauth_token", "token": label = "Long-lived sign-in token"
        case "": label = "Authentication method unknown"
        default: label = "Signed in with \(method)"
        }
        if let provider = obj["apiProvider"] as? String, !provider.isEmpty, provider != "firstParty" { label += " · through \(provider)" }
        return label
    }

    /// RELAY_TEST_AGENTS (self-test only): comma-separated agent ids Relay may see and run.
    static let testAllowList: Set<String>? = ProcessInfo.processInfo.environment["RELAY_TEST_AGENTS"].map { Set($0.split(separator: ",").map(String.init)) }

    func makeAdapter(_ id: String) throws -> AgentAdapter {
        if let allowed = AgentRegistry.testAllowList, !allowed.contains(id), !id.hasPrefix("custom:") {
            throw AgentFailure("\(id) is hidden in the self-test.")
        }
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
        case "manus": return ManusAdapter()
        case "apple": return AppleOnDeviceAdapter()
        default:
            if id.hasPrefix("handoff:") { return HandoffAdapter(appId: id) }
            if let adapter = try makeExtraAdapter(id) { return adapter }
            throw AgentFailure("Relay doesn't know the agent “\(id)”.")
        }
    }

    /// One line on what an agent is good at, for the planner and for agents choosing whom to delegate to.
    func about(_ id: String) -> String {
        if let custom = CustomAgents.shared.find(id) { return custom.about.isEmpty ? "an AI agent the user added" : custom.about }
        if let preset = CLIPresets.all.first(where: { $0.id == id }) { return preset.about }
        return Orchestrator.strengths[id] ?? (id.hasPrefix("handoff:") ? "a desktop app; the user does this step by hand there" : "an AI agent on this Mac")
    }

    static func displayName(_ id: String) -> String {
        switch id {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "gemini": return "Gemini CLI"
        case "ollama": return "Ollama"
        case "apple": return "Apple on-device"
        case "manus": return "Manus"
        case "local-build": return "Local Build"
        default: return apps.first { $0.id == id }?.name ?? extraName(id) ?? id
        }
    }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
