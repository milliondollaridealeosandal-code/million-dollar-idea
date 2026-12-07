import Foundation
import Security

/// Secrets the user gives Relay (today only a Manus API key) live in the macOS Keychain, never in Relay's files.
/// The self-test uses a file in /tmp/relay-test instead, so it never touches the real Keychain.
enum Keychain {
    static let service = "online.milliondollaridea.relay"
    private static var testFile: URL? {
        guard Bridge.testMode, let path = ProcessInfo.processInfo.environment["RELAY_TEST_KEYCHAIN"] else { return nil }
        return URL(fileURLWithPath: path)
    }

    static func set(_ value: String, account: String) throws {
        if let file = testFile {
            var all = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: String] ?? [:]
            all[account] = value
            try JSONSerialization.data(withJSONObject: all).write(to: file, options: .atomic)
            return
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
        SecItemDelete(query as CFDictionary)
        var add = query
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        guard status == errSecSuccess else { throw BridgeError("Relay couldn't save the key in your Keychain (error \(status)).") }
    }

    static func get(_ account: String) -> String? {
        if let file = testFile {
            return ((try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: String])?[account]
        }
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                    kSecAttrAccount as String: account, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete(_ account: String) {
        if let file = testFile {
            var all = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: String] ?? [:]
            all[account] = nil
            try? JSONSerialization.data(withJSONObject: all).write(to: file, options: .atomic)
            return
        }
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] as CFDictionary)
    }
}

/// Manus through its official v2 REST API (https://open.manus.ai/docs), authenticated with the user's own API key.
/// Tasks run in Manus's cloud and use the user's Manus credits.
enum ManusAPI {
    static let keychainAccount = "manus-api-key"
    static var base: URL {
        if Bridge.testMode, let override = ProcessInfo.processInfo.environment["RELAY_MANUS_BASE"], let url = URL(string: override) { return url }
        return URL(string: "https://api.manus.ai")!
    }
    static var key: String? { Keychain.get(keychainAccount) }

    /// One API call. Manus wraps every response as {"ok": true, …} or {"ok": false, "error": {"code", "message"}}.
    static func call(_ method: String, _ path: String, key: String, query: [String: String] = [:], body: [String: Any]? = nil, timeout: Double = 30) async throws -> [String: Any] {
        var components = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { components.queryItems = query.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var request = URLRequest(url: components.url!, timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue(key, forHTTPHeaderField: "x-manus-api-key")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 || status == 403 { throw AgentFailure("Manus didn't accept the API key. Create a new one in Manus → Settings → Developers and connect again.") }
        if status == 429 { throw AgentFailure("Manus is rate-limiting requests. Wait a minute and try again.") }
        guard (200..<300).contains(status), obj["ok"] as? Bool != false else {
            let message = (obj["error"] as? [String: Any])?["message"] as? String ?? "HTTP \(status)"
            throw AgentFailure("Manus: \(message)")
        }
        return obj
    }

    /// Checks a key with the read-only user.me endpoint (no task, no credits). Returns the account's name and email.
    static func whoAmI(key: String) async throws -> (name: String?, email: String?) {
        let me = try await call("GET", "/v2/user.me", key: key, timeout: 15)
        return (me["name"] as? String, me["email"] as? String)
    }
}

final class ManusAdapter: AgentAdapter {
    private var cancelled = false
    private var taskId: String?
    private var key: String?

    func run(_ request: AgentRequest, onEvent: @escaping (AgentEvent) -> Void) async throws -> AgentResult {
        if cancelled { throw CancelledByUser() }
        guard let key = ManusAPI.key else { throw AgentFailure("Manus isn't connected. Connect it with your API key in Connected agents.") }
        self.key = key
        let content = "<relay_instructions>\n\(request.systemPrompt)\n</relay_instructions>\n\n\(request.prompt)"
        let created = try await ManusAPI.call("POST", "/v2/task.create", key: key, body: ["message": ["content": content]])
        guard let id = created["task_id"] as? String else { throw AgentFailure("Manus didn't return a task.") }
        taskId = id
        let url = created["task_url"] as? String ?? "https://manus.im/app/\(id)"
        onEvent(.session(id))
        onEvent(.note("Manus task started: \(url)"))
        if cancelled { await stop(); throw CancelledByUser() }

        let deadline = Date().addingTimeInterval(request.timeoutSeconds)
        var text = "", lastEvent: String?, seen = Set<String>()
        var files: [String] = []
        while true {
            try? await Task.sleep(nanoseconds: Bridge.testMode ? 300_000_000 : 4_000_000_000)
            if cancelled { await stop(); throw CancelledByUser() }
            if Date() > deadline {
                await stop()
                throw AgentRunFailure(message: "Manus didn't finish within \(Int(request.timeoutSeconds / 60)) minutes, so Relay stopped the task. It's still in Manus: \(url)", partial: text)
            }
            var query = ["task_id": id, "order": "asc", "limit": "100"]
            if let lastEvent { query["start_event_id"] = lastEvent }
            let page = try await ManusAPI.call("GET", "/v2/task.listMessages", key: key, query: query)
            for event in page["messages"] as? [[String: Any]] ?? [] {
                guard let eid = event["id"] as? String, seen.insert(eid).inserted else { continue }
                lastEvent = eid
                switch event["type"] as? String {
                case "assistant_message":
                    let message = event["assistant_message"] as? [String: Any] ?? [:]
                    if let chunk = message["content"] as? String, !chunk.isEmpty {
                        text += (text.isEmpty ? "" : "\n\n") + chunk
                        onEvent(.replaceText(text))
                    }
                    for a in message["attachments"] as? [[String: Any]] ?? [] {
                        if let name = a["filename"] as? String, let link = a["url"] as? String, link.hasPrefix("https://") { files.append("- [\(name)](\(link))") }
                    }
                case "error_message":
                    let message = (event["error_message"] as? [String: Any])?["content"] as? String ?? "Manus reported an error."
                    throw AgentRunFailure(message: "Manus: \(message)", partial: text)
                case "status_update":
                    let update = event["status_update"] as? [String: Any] ?? [:]
                    switch update["agent_status"] as? String {
                    case "stopped":
                        let result = text.trimmingCharacters(in: .whitespacesAndNewlines) + (files.isEmpty ? "" : "\n\n**Files from Manus** (links expire):\n" + files.joined(separator: "\n"))
                        return AgentResult(text: result + "\n\n[Open this task in Manus](\(url))", sessionId: id, model: "Manus", costUsd: nil)
                    case "error":
                        throw AgentRunFailure(message: "Manus stopped with an error. See \(url)", partial: text)
                    case "waiting":
                        // Manus wants an answer or a confirmation. That's the user's decision, never Relay's.
                        let detail = update["status_detail"] as? [String: Any] ?? [:]
                        let what = detail["waiting_description"] as? String ?? "an answer or a confirmation"
                        throw AgentRunFailure(message: "Manus is waiting for you: \(what). Answer it in Manus (\(url)), then retry this step or carry on.", partial: text)
                    default: break
                    }
                case "tool_used":
                    if let brief = (event["tool_used"] as? [String: Any])?["brief"] as? String { onEvent(.tool(String(brief.prefix(90)))) }
                default: break
                }
            }
        }
    }

    private func stop() async {
        guard let id = taskId, let key else { return }
        _ = try? await ManusAPI.call("POST", "/v2/task.stop", key: key, body: ["task_id": id], timeout: 10)
    }

    func cancel() {
        cancelled = true
        Task { await self.stop() }
    }
}
