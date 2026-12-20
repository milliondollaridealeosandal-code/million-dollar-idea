import Foundation

/// Cooper: Relay's hands-free voice agent, used like a call. Speech-to-text and text-to-speech come from VoiceEngine
/// (on-device when the Mac supports it). Cooper's own "brain" is deterministic Swift: no model, no network.
///
/// Offline (default): app commands, the current Relay task's status, and notes the user explicitly saved on this Mac.
/// Online: a question Cooper can't answer locally may go to ONE already-connected AI the user picked, after the user says
/// yes to sending it. Only the question is sent (never notes or other local data). The AI runs read-only, in an empty
/// private workspace, with no delegation. Nothing here signs up for a provider or uses a per-request API key.
/// No audio is ever stored: only the text of notes the user asked Cooper to keep.

struct CooperNote: Codable {
    var id: String
    var kind: String        // fact · note
    var text: String
    var createdAt: Double
    var updatedAt: Double
}

/// Saved notes, as text, in Relay's data folder (cooper/notes.json, readable only by this user).
final class CooperNotes {
    let file: URL
    init(root: URL) { file = root.appendingPathComponent("cooper/notes.json") }

    func all() -> [CooperNote] {
        guard let data = try? Data(contentsOf: file), let list = try? JSONDecoder().decode([CooperNote].self, from: data) else { return [] }
        return list
    }
    private func save(_ list: [CooperNote]) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try JSONEncoder().encode(list).write(to: file, options: [.atomic])
        _ = chmod(file.path, 0o600)
    }
    static func clean(_ text: String) throws -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
        guard !t.isEmpty else { throw BridgeError("The note is empty.") }
        guard t.count <= 1000 else { throw BridgeError("Keep a note under 1,000 characters.") }
        return t
    }
    @discardableResult
    func add(kind: String, text: String) throws -> CooperNote {
        var list = all()
        guard list.count < 500 else { throw BridgeError("Cooper keeps up to 500 notes. Remove some first.") }
        let note = CooperNote(id: newId("note"), kind: kind == "fact" ? "fact" : "note", text: try CooperNotes.clean(text), createdAt: now(), updatedAt: now())
        list.append(note); try save(list)
        return note
    }
    func update(id: String, text: String) throws {
        var list = all()
        guard let i = list.firstIndex(where: { $0.id == id }) else { throw BridgeError("That note is gone.") }
        list[i].text = try CooperNotes.clean(text); list[i].updatedAt = now()
        try save(list)
    }
    func delete(id: String) throws {
        var list = all()
        guard list.contains(where: { $0.id == id }) else { throw BridgeError("That note is gone.") }
        list.removeAll { $0.id == id }; try save(list)
    }
}

/// What Cooper can read about Relay right now: the task on screen and any runs in progress.
struct CooperContext {
    var title: String?
    var status: String?
    var steps: [(role: String, agent: String, status: String)] = []
    var running: [(title: String, runId: String)] = []
    var recent: [(title: String, status: String)] = []
}

enum CooperIntent: Equatable {
    case help, status, running, time, listNotes, endCall, stopTask, yes, no, unknown
    case remember(String), note(String), recall(String), correct(Int, String), delete(Int)
}

enum CooperBrain {
    /// Words to a deterministic command. Unknown stays unknown: Cooper never guesses at a consequential action.
    static func parse(_ raw: String) -> CooperIntent {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased()
            .replacingOccurrences(of: #"^(?:hey |ok |okay )?cooper[, ]*"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: "’", with: "'")
        let original = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        func after(_ pattern: String) -> String? {
            guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
                  let m = re.firstMatch(in: original, range: NSRange(original.startIndex..., in: original)),
                  let r = Range(m.range(at: 1), in: original) else { return nil }
            return String(original[r]).trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".!?")))
        }
        func number(_ word: String) -> Int? {
            Int(word) ?? ["one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "first": 1, "second": 2, "third": 3, "last": -1][word]
        }
        if ["yes", "yeah", "yep", "yes please", "confirm", "do it", "go ahead", "send it", "sure"].contains(t) { return .yes }
        if ["no", "nope", "cancel", "never mind", "nevermind", "don't", "do not", "stop that"].contains(t) { return .no }
        if t.range(of: #"^(?:end|hang up|stop)(?: the)? (?:call|conversation|listening)$|^(?:goodbye|bye|bye cooper|that's all|thats all|hang up)$"#, options: .regularExpression) != nil { return .endCall }
        if t.range(of: #"^(?:help|what can you do|what can i say)$"#, options: .regularExpression) != nil { return .help }
        if t.range(of: #"^(?:stop|cancel)(?: the| this| my)? (?:task|run)$"#, options: .regularExpression) != nil { return .stopTask }
        if t.range(of: #"^what(?:'s| is) running|^(?:is )?anything running|^what tasks are running"#, options: .regularExpression) != nil { return .running }
        if t.range(of: #"^(?:what(?:'s| is) the )?status|^how(?:'s| is) (?:the |my )?(?:task|run) going|^(?:what's|what is) (?:the |my )?(?:task|run) doing|^task status"#, options: .regularExpression) != nil { return .status }
        if t.range(of: #"^what time is it|^what's the time|^time$"#, options: .regularExpression) != nil { return .time }
        if t.range(of: #"^(?:list|read|show)(?: me)?(?: my| the)? (?:notes|facts)|^what (?:notes|facts) do (?:you|i) have|^what do you remember$"#, options: .regularExpression) != nil { return .listNotes }
        if let s = after(#"^(?:hey |ok |okay )?(?:cooper[, ]+)?remember(?: that)?\s+(.+)$"#), !s.isEmpty { return .remember(s) }
        if let s = after(#"^(?:hey |ok |okay )?(?:cooper[, ]+)?(?:take a note|make a note|note|add a note)(?: that)?[:, ]\s*(.+)$"#), !s.isEmpty { return .note(s) }
        if let m = t.range(of: #"^(?:correct|change|update|edit|fix) note (\w+) to "#, options: .regularExpression) {
            let word = t[m].split(separator: " ")[2]
            if let n = number(String(word)), let text = after(#"^.*? note \w+ to\s+(.+)$"#), !text.isEmpty { return .correct(n, text) }
        }
        if t.range(of: #"^(?:delete|remove|forget) note (\w+)$"#, options: .regularExpression) != nil, let n = number(String(t.split(separator: " ").last ?? "")) { return .delete(n) }
        if let s = after(#"^(?:what do you know about|what did i (?:say|save) about|recall|look up|find (?:my )?notes? about)\s+(.+)$"#), !s.isEmpty { return .recall(s) }
        return .unknown
    }
}

@MainActor
final class CooperSession {
    enum Pending { case delete(id: String, text: String), stopTask(runId: String, title: String), handoff(question: String, agent: String) }

    struct Reply: Encodable {
        var say: String
        var kind: String              // answer · confirm · handoff · end · offline · error
        var handoff: Handoff? = nil
        var notesChanged = false
        struct Handoff: Encodable { let agent: String; let agentName: String; let sent: String; let threadId: String; let runId: String }
    }

    var mode = "offline"              // offline · online
    var agent: String?                // the connected AI the user picked for online questions
    var pending: Pending?
    var threadId: String?             // Cooper's handoff thread, reused for the call

    /// Connected AIs Cooper may hand a question to: subscription or ChatGPT sign-ins only, never per-request API keys.
    static func eligible(_ statuses: [AgentStatus]) -> [AgentStatus] {
        statuses.filter { s in
            guard s.ready, s.canRun, s.handoff == "ready" else { return false }
            switch s.id {
            case "claude": return s.authMethod == "Claude subscription sign-in"
            case "codex": return s.authMethod == "Codex via ChatGPT"
            default: return false
            }
        }
    }

    static let helpText = "You can say: what's the status, what's running, remember that…, take a note…, list my notes, what do you know about…, correct note 2 to…, delete note 2, stop the task, or end call."

    func handle(_ text: String, context: CooperContext, notes: CooperNotes, statuses: [AgentStatus],
                startHandoff: (String, String) throws -> (threadId: String, runId: String), stopRun: (String) -> Void) -> Reply {
        let intent = CooperBrain.parse(text)
        // A pending confirmation only ever completes with an explicit yes; anything else cancels it.
        if let p = pending {
            pending = nil
            guard intent == .yes else {
                if intent == .no { return Reply(say: "Okay, I won't.", kind: "answer") }
                return handle(text, context: context, notes: notes, statuses: statuses, startHandoff: startHandoff, stopRun: stopRun)
            }
            switch p {
            case let .delete(id, noteText):
                do { try notes.delete(id: id); return Reply(say: "Deleted the note: \(noteText).", kind: "answer", notesChanged: true) }
                catch { return Reply(say: error.localizedDescription, kind: "error") }
            case let .stopTask(runId, title):
                stopRun(runId); return Reply(say: "Stopping \(title).", kind: "answer")
            case let .handoff(question, agent):
                guard mode == "online", Self.eligible(statuses).contains(where: { $0.id == agent }) else {
                    return Reply(say: "\(AgentRegistry.displayName(agent)) isn't connected any more, so I didn't send anything.", kind: "error")
                }
                do {
                    let ids = try startHandoff(question, agent)
                    threadId = ids.threadId
                    return Reply(say: "Asking \(AgentRegistry.displayName(agent)).", kind: "handoff",
                                 handoff: .init(agent: agent, agentName: AgentRegistry.displayName(agent), sent: question, threadId: ids.threadId, runId: ids.runId))
                } catch { return Reply(say: "I couldn't ask \(AgentRegistry.displayName(agent)): \(error.localizedDescription)", kind: "error") }
            }
        }
        let list = notes.all()
        func numbered(_ n: Int) -> CooperNote? { n == -1 ? list.last : (n >= 1 && n <= list.count ? list[n - 1] : nil) }
        switch intent {
        case .yes, .no: return Reply(say: "There's nothing waiting for a yes or no.", kind: "answer")
        case .help: return Reply(say: Self.helpText, kind: "answer")
        case .endCall: return Reply(say: "Ending the call. Bye.", kind: "end")
        case .time:
            let f = DateFormatter(); f.timeStyle = .short; f.dateStyle = .none
            return Reply(say: "It's \(f.string(from: Date())).", kind: "answer")
        case .status:
            guard let title = context.title else {
                if let r = context.recent.first { return Reply(say: "No task is open. Your latest task, \(r.title), is \(Self.spoken(r.status)).", kind: "answer") }
                return Reply(say: "No task is open, and there are no tasks yet.", kind: "answer")
            }
            var say = "\(title) is \(Self.spoken(context.status ?? "not started"))."
            let done = context.steps.filter { $0.status == "done" }.count
            if !context.steps.isEmpty { say += " \(done) of \(context.steps.count) step\(context.steps.count == 1 ? "" : "s") done." }
            if let active = context.steps.first(where: { $0.status == "running" }) { say += " \(AgentRegistry.displayName(active.agent)) is working on \(active.role)." }
            return Reply(say: say, kind: "answer")
        case .running:
            if context.running.isEmpty { return Reply(say: "Nothing is running right now.", kind: "answer") }
            return Reply(say: "\(context.running.count) running: \(context.running.map(\.title).joined(separator: ", ")).", kind: "answer")
        case .stopTask:
            guard let run = context.running.first(where: { $0.title == context.title }) ?? (context.running.count == 1 ? context.running.first : nil) else {
                return Reply(say: context.running.isEmpty ? "Nothing is running." : "More than one task is running. Open the one to stop, then ask again.", kind: "answer")
            }
            pending = .stopTask(runId: run.runId, title: run.title)
            return Reply(say: "Stop \(run.title)? Say yes to stop it.", kind: "confirm")
        case .listNotes:
            if list.isEmpty { return Reply(say: "You haven't saved any notes yet. Say: remember that…", kind: "answer") }
            let items = list.prefix(10).enumerated().map { "\($0.offset + 1): \($0.element.text)" }.joined(separator: ". ")
            return Reply(say: "You have \(list.count) note\(list.count == 1 ? "" : "s"). \(items).", kind: "answer")
        case let .remember(text), let .note(text):
            let kind: String = { if case .remember = intent { return "fact" }; return "note" }()
            do {
                let note = try notes.add(kind: kind, text: text)
                return Reply(say: "Saved on this Mac as note \(notes.all().count): \(note.text).", kind: "answer", notesChanged: true)
            } catch { return Reply(say: error.localizedDescription, kind: "error") }
        case let .recall(topic):
            let words = Set(topic.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init).filter { $0.count > 2 && !["the", "and", "about", "my"].contains($0) })
            let hits = list.filter { note in let lower = note.text.lowercased(); return words.contains { lower.contains($0) } }
            if hits.isEmpty { return Reply(say: "I don't have a saved note about \(topic).", kind: "answer") }
            return Reply(say: hits.prefix(3).map(\.text).joined(separator: ". ") + ".", kind: "answer")
        case let .correct(n, text):
            guard let note = numbered(n) else { return Reply(say: "There's no note \(n). Say list my notes to hear their numbers.", kind: "answer") }
            do { try notes.update(id: note.id, text: text); return Reply(say: "Note \(n) now says: \(try CooperNotes.clean(text)).", kind: "answer", notesChanged: true) }
            catch { return Reply(say: error.localizedDescription, kind: "error") }
        case let .delete(n):
            guard let note = numbered(n) else { return Reply(say: "There's no note \(n).", kind: "answer") }
            pending = .delete(id: note.id, text: note.text)
            return Reply(say: "Delete note \(n): \(note.text)? Say yes to delete it.", kind: "confirm")
        case .unknown:
            guard mode == "online" else {
                return Reply(say: "I can't answer that offline. Offline I can read task status and your saved notes. To ask an AI, switch me to online and pick a connected one.", kind: "offline")
            }
            guard let agent, Self.eligible(statuses).contains(where: { $0.id == agent }) else {
                return Reply(say: "I can't answer that on my own, and no connected AI is chosen for questions. Pick one in Cooper's settings.", kind: "offline")
            }
            let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
            pending = .handoff(question: question, agent: agent)
            return Reply(say: "That needs \(AgentRegistry.displayName(agent)). I'll send only your question. Say yes to send it.", kind: "confirm")
        }
    }

    static func spoken(_ status: String) -> String {
        ["done": "done", "running": "running", "planning": "planning", "awaiting_approval": "waiting for your approval", "failed": "failed",
         "cancelled": "cancelled", "blocked": "blocked", "needs_attention": "waiting for you to check it", "interrupted": "interrupted"][status] ?? status.replacingOccurrences(of: "_", with: " ")
    }

    /// The brief an AI gets for a handed-off question: the user's words and how to answer, nothing else.
    static func handoffBrief(_ question: String) -> String {
        "Answer this spoken question in two or three short sentences suitable for reading aloud. Don't use files or tools.\n\nQuestion: \(question)"
    }
}
