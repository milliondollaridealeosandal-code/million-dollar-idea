import Foundation
import Network

/// What an agent needs to hand work to other agents through Relay.
struct DelegationInfo {
    let relayPath: String   // this app's executable, started by the agent as an MCP server with --mcp
    let port: UInt16        // DelegationServer's local port
    let token: String       // identifies the step that may delegate; random per step
    var mode: String = "delegate"   // delegate: hand work to agents · build: Local Build's file/command tools

    var mcpEnv: [String: String] { ["RELAY_DELEGATE_PORT": String(port), "RELAY_DELEGATE_TOKEN": token, "RELAY_MCP_MODE": mode] }

    /// Claude Code `--mcp-config` value.
    var claudeConfigJSON: String {
        let config: [String: Any] = ["mcpServers": ["relay": ["type": "stdio", "command": relayPath, "args": ["--mcp"], "env": mcpEnv]]]
        let data = try! JSONSerialization.data(withJSONObject: config)
        return String(data: data, encoding: .utf8)!
    }

    /// Codex `-c` overrides (values are TOML; JSON string escaping is valid TOML for these).
    var codexOverrides: [String] {
        func q(_ s: String) -> String { String(data: try! JSONSerialization.data(withJSONObject: [s]), encoding: .utf8)!.dropFirst().dropLast().description }
        let env = mcpEnv.map { "\($0.key) = \(q($0.value))" }.sorted().joined(separator: ", ")
        return ["-c", "mcp_servers.relay.command=\(q(relayPath))",
                "-c", "mcp_servers.relay.args=[\"--mcp\"]",
                "-c", "mcp_servers.relay.env={ \(env) }",
                "-c", "mcp_servers.relay.tool_timeout_sec=3600"]
    }
}

// MARK: - Inside Relay.app: a loopback server the MCP helper talks to

/// Listens on 127.0.0.1 only. Each connection sends one JSON line and gets one JSON line back.
/// Every request must carry a token Relay issued to a running step, so nothing else on the Mac can use it.
final class DelegationServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "relay.delegation")
    private(set) var port: UInt16 = 0
    var handler: (@MainActor ([String: Any]) async -> [String: Any])?

    func start() {
        do {
            let params = NWParameters.tcp
            params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
            params.acceptLocalOnly = true
            let listener = try NWListener(using: params)
            let ready = DispatchSemaphore(value: 0)
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready, .failed, .cancelled: ready.signal()
                default: break
                }
            }
            listener.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
            listener.start(queue: queue)
            _ = ready.wait(timeout: .now() + 3)
            self.listener = listener
            port = listener.port?.rawValue ?? 0
        } catch {
            port = 0
        }
    }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        var buffer = Data()
        func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, done, error in
                if let data { buffer.append(data) }
                if buffer.count > 2_000_000 || error != nil { connection.cancel(); return }
                if let newline = buffer.firstIndex(of: 10) {
                    let line = buffer[buffer.startIndex..<newline]
                    self?.respond(to: Data(line), on: connection)
                } else if done {
                    connection.cancel()
                } else {
                    receive()
                }
            }
        }
        receive()
    }

    private func respond(to line: Data, on connection: NWConnection) {
        guard let request = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let handler else {
            send(["ok": false, "error": "Relay couldn't read that request."], on: connection)
            return
        }
        Task { @MainActor in
            let reply = await handler(request)
            self.send(reply, on: connection)
        }
    }

    private func send(_ reply: [String: Any], on connection: NWConnection) {
        var data = (try? JSONSerialization.data(withJSONObject: reply)) ?? Data("{\"ok\":false}".utf8)
        data.append(10)
        connection.send(content: data, completion: .contentProcessed { _ in connection.cancel() })
    }
}

// MARK: - `Relay --mcp`: the MCP server an agent starts to reach Relay

/// Speaks MCP over stdin/stdout (newline-delimited JSON-RPC) and forwards tool calls to the running Relay app.
enum MCPHelper {
    private static let writeLock = NSLock()

    static func run() -> Never {
        let env = ProcessInfo.processInfo.environment
        let port = UInt16(env["RELAY_DELEGATE_PORT"] ?? "") ?? 0
        let token = env["RELAY_DELEGATE_TOKEN"] ?? ""
        let group = DispatchGroup()

        while let line = readLine(strippingNewline: true) {
            guard let data = line.data(using: .utf8),
                  let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let method = message["method"] as? String else { continue }
            guard let id = message["id"] else { continue }   // notifications need no reply
            let params = message["params"] as? [String: Any] ?? [:]
            switch method {
            case "initialize":
                reply(id, result: ["protocolVersion": params["protocolVersion"] as? String ?? "2024-11-05",
                                   "capabilities": ["tools": [:]],
                                   "serverInfo": ["name": "relay", "version": "1.0"]])
            case "ping":
                reply(id, result: [:])
            case "tools/list":
                reply(id, result: ["tools": env["RELAY_MCP_MODE"] == "build" ? buildTools : tools])
            case "tools/call":
                // Delegated work can take minutes, so answer on another thread and keep reading.
                group.enter()
                DispatchQueue.global().async {
                    defer { group.leave() }
                    let name = params["name"] as? String ?? ""
                    let args = params["arguments"] as? [String: Any] ?? [:]
                    let (text, isError) = env["RELAY_MCP_MODE"] == "build" ? buildCall(name, args, port: port, token: token) : call(name, args, port: port, token: token)
                    reply(id, result: ["content": [["type": "text", "text": text]], "isError": isError])
                }
            default:
                write(["jsonrpc": "2.0", "id": id, "error": ["code": -32601, "message": "Unknown method \(method)"]])
            }
        }
        group.wait()
        exit(0)
    }

    static let tools: [[String: Any]] = [
        ["name": "list_agents",
         "description": "List the other AI agents on this Mac that you can hand work to through Relay, with what each is good at.",
         "inputSchema": ["type": "object", "properties": [:]]],
        ["name": "delegate",
         "description": "Hand a self-contained task to another AI agent on this Mac (for example Codex, Gemini CLI, a local model, or a desktop app like ChatGPT) and wait for its full answer. Use it when another agent is better suited to part of the work, or when the user asks for a specific agent. The other agent can't see your conversation, so put every detail it needs in the task. It works in the same folder as you.",
         "inputSchema": ["type": "object",
                         "properties": ["agent": ["type": "string", "description": "Agent id from list_agents, e.g. \"codex\""],
                                        "task": ["type": "string", "description": "Complete instructions for the other agent, including what to hand back"]],
                         "required": ["agent", "task"]]],
    ]

    /// Local Build's tools (the list is the app's own, so the helper and the app always agree).
    static var buildTools: [[String: Any]] { MainActor.assumeIsolated { BuildLoops.mcpTools } }

    private static func buildCall(_ name: String, _ args: [String: Any], port: UInt16, token: String) -> (String, Bool) {
        guard port != 0, !token.isEmpty else { return ("Relay isn't reachable from here.", true) }
        guard let response = exchange(["op": "build", "token": token, "tool": name, "args": args], port: port) else { return ("Relay didn't answer. Is Relay still open?", true) }
        if response["ok"] as? Bool == true { return (response["text"] as? String ?? "", false) }
        return (response["error"] as? String ?? "That action failed.", true)
    }

    private static func call(_ name: String, _ args: [String: Any], port: UInt16, token: String) -> (String, Bool) {
        guard port != 0, !token.isEmpty else { return ("Relay isn't reachable from here. This tool only works for agents Relay started.", true) }
        let request: [String: Any]
        switch name {
        case "list_agents": request = ["op": "agents", "token": token]
        case "delegate":
            guard let agent = args["agent"] as? String, let task = args["task"] as? String, !task.isEmpty else { return ("Give both an agent id and a task.", true) }
            request = ["op": "delegate", "token": token, "agent": agent, "task": task]
        default: return ("Unknown tool \(name).", true)
        }
        guard let response = exchange(request, port: port) else { return ("Relay didn't answer. Is Relay still open?", true) }
        if response["ok"] as? Bool == true {
            if let agents = response["agents"] as? [[String: Any]] {
                let lines = agents.map { "- \($0["id"] ?? ""): \($0["name"] ?? "") — \($0["about"] ?? "")" }
                return (lines.isEmpty ? "No other agents are available in this run." : "Agents you can delegate to:\n" + lines.joined(separator: "\n"), false)
            }
            return (response["text"] as? String ?? "", false)
        }
        return (response["error"] as? String ?? "The delegated agent failed.", true)
    }

    /// One request/response over the loopback socket. Waits as long as the delegated work takes.
    private static func exchange(_ request: [String: Any], port: UInt16) -> [String: Any]? {
        guard var payload = try? JSONSerialization.data(withJSONObject: request), let nwPort = NWEndpoint.Port(rawValue: port) else { return nil }
        payload.append(10)
        let connection = NWConnection(host: "127.0.0.1", port: nwPort, using: .tcp)
        let queue = DispatchQueue(label: "relay.mcp.client")
        let done = DispatchSemaphore(value: 0)
        var buffer = Data()
        var result: [String: Any]?
        func receive() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
                if let data { buffer.append(data) }
                if let newline = buffer.firstIndex(of: 10) {
                    result = (try? JSONSerialization.jsonObject(with: buffer[buffer.startIndex..<newline])) as? [String: Any]
                    done.signal()
                } else if isComplete || error != nil {
                    done.signal()
                } else {
                    receive()
                }
            }
        }
        connection.stateUpdateHandler = { state in
            switch state {
            case .ready: connection.send(content: payload, completion: .contentProcessed { _ in receive() })
            case .failed, .cancelled, .waiting: done.signal()
            default: break
            }
        }
        connection.start(queue: queue)
        done.wait()
        connection.cancel()
        return result
    }

    private static func reply(_ id: Any, result: [String: Any]) {
        write(["jsonrpc": "2.0", "id": id, "result": result])
    }

    private static func write(_ message: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
        data.append(10)
        writeLock.lock(); defer { writeLock.unlock() }
        FileHandle.standardOutput.write(data)
    }
}
