import Foundation

/// Local Build's agent loop, on the model Freebuff uses (see FREEBUFF_ARCHITECTURE_FOR_CLAUDE.md): the AI only ever
/// asks for named actions (list, find, search, read, write, replace, run, finish); Relay checks each one, runs it in the
/// chosen folder, keeps before/after copies, and feeds the results back until the AI says it's finished.
///
/// The "brain" is either a free chat the user copies to and from (ChatGPT or Claude: Relay never drives or scrapes a chat
/// page) or Claude Code / Codex on a subscription sign-in, which reach the same actions through Relay's MCP tools with
/// their own tools switched off. Commands run in a macOS sandbox: writes only inside the folder, network off, and the
/// usual secret locations unreadable. No API keys, no proxy, no paid fallback.
enum BuildTools {
    static let names = ["list_directory", "glob", "code_search", "read_files", "write_file", "str_replace", "run_command", "finish"]
    static let maxActionsPerReply = 40
    static let maxRounds = 30
    static let maxWriteBytes = 2_000_000
    static let maxReadBytes = 120_000
    static let maxReadTotal = 240_000
    static let maxOutput = 12_000

    struct Action { var tool: String; var args: [String: Any]; var guessed: Bool = false }
    struct Parsed { var actions: [Action]; var done: Bool; var summary: String; var usedFormat: Bool }

    // MARK: Reading a chat reply

    /// A fenced code block: info string (language, maybe a file name) and its text.
    struct Fence { let info: String; let text: String; let start: Int; let end: Int; let before: String }

    static func fences(_ lines: [String]) -> [Fence] {
        var result: [Fence] = []
        var i = 0
        while i < lines.count {
            let line = lines[i].trimmingCharacters(in: .whitespaces)
            if let m = line.range(of: #"^(`{3,}|~{3,})"#, options: .regularExpression) {
                let marker = String(line[m])
                let info = String(line[m.upperBound...]).trimmingCharacters(in: .whitespaces)
                var j = i + 1
                var body: [String] = []
                while j < lines.count {
                    let t = lines[j].trimmingCharacters(in: .whitespaces)
                    if t.hasPrefix(String(repeating: marker.first!, count: marker.count)), t.allSatisfy({ $0 == marker.first! }) { break }
                    body.append(lines[j]); j += 1
                }
                let before = (max(0, i - 2)..<i).map { lines[$0] }.joined(separator: "\n")
                result.append(Fence(info: info, text: body.joined(separator: "\n"), start: i, end: min(j, lines.count - 1), before: before))
                i = j + 1
            } else { i += 1 }
        }
        return result
    }

    static func backticked(_ s: String) -> [String] {
        guard let re = try? NSRegularExpression(pattern: "`([^`\\n]+)`") else { return [] }
        return re.matches(in: s, range: NSRange(s.startIndex..., in: s)).compactMap { Range($0.range(at: 1), in: s).map { String(s[$0]) } }
    }

    static func argument(_ rest: String) -> String {
        let ticks = backticked(rest)
        if let first = ticks.first { return first }
        return rest.trimmingCharacters(in: CharacterSet(charactersIn: " :*\"'").union(.whitespaces))
    }

    /// Reads Relay's reply format (### WRITE `path` + fenced file, ### REPLACE `path` + find/replace fences, ### RUN + bash
    /// fence, ### READ / LIST / FIND / SEARCH, ### DONE summary). Anything else falls back to guessing from code blocks:
    /// a block named by a file path becomes a write, a shell block becomes a command. Guesses are labelled as such.
    static func parseReply(_ text: String) -> Parsed {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let blocks = fences(lines)
        func insideFence(_ i: Int) -> Bool { blocks.contains { i > $0.start && i < $0.end } }
        func nextFences(after i: Int, count: Int) -> [Fence] { Array(blocks.filter { $0.start > i }.prefix(count)) }
        var actions: [Action] = []
        var done = false
        var summary = ""
        var usedFormat = false
        let header = try! NSRegularExpression(pattern: #"^\s{0,3}#{2,4}\s*(WRITE|CREATE|REPLACE|EDIT|RUN|READ|LIST|FIND|GLOB|SEARCH|DONE|FINISH)\b(.*)$"#, options: [.caseInsensitive])
        for (i, line) in lines.enumerated() where !insideFence(i) {
            guard let m = header.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
                  let kr = Range(m.range(at: 1), in: line), let rr = Range(m.range(at: 2), in: line) else { continue }
            usedFormat = true
            let kind = line[kr].uppercased(), rest = String(line[rr])
            switch kind {
            case "WRITE", "CREATE":
                if let f = nextFences(after: i, count: 1).first { actions.append(Action(tool: "write_file", args: ["path": argument(rest), "content": f.text])) }
            case "REPLACE", "EDIT":
                let fs = nextFences(after: i, count: 2)
                if fs.count == 2 { actions.append(Action(tool: "str_replace", args: ["path": argument(rest), "find": fs[0].text, "replace": fs[1].text])) }
            case "RUN":
                if let f = nextFences(after: i, count: 1).first { actions.append(Action(tool: "run_command", args: ["command": stripPrompts(f.text)])) }
                else if !argument(rest).isEmpty { actions.append(Action(tool: "run_command", args: ["command": argument(rest)])) }
            case "READ":
                let paths = backticked(rest).isEmpty ? rest.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } : backticked(rest)
                actions.append(Action(tool: "read_files", args: ["paths": paths]))
            case "LIST": actions.append(Action(tool: "list_directory", args: ["path": argument(rest).isEmpty ? "." : argument(rest)]))
            case "FIND", "GLOB": actions.append(Action(tool: "glob", args: ["pattern": argument(rest)]))
            case "SEARCH": actions.append(Action(tool: "code_search", args: ["query": argument(rest)]))
            default:   // DONE / FINISH
                done = true
                let after = lines[(i + 1)...].prefix { l in header.firstMatch(in: l, range: NSRange(l.startIndex..., in: l)) == nil }
                summary = ([argument(rest)] + after).joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        if !usedFormat {
            // Fallback for a free-form answer: files named next to their code, and shell blocks.
            for f in blocks {
                let lang = f.info.split(separator: " ").first.map { $0.lowercased() } ?? ""
                if ["bash", "sh", "shell", "zsh", "console", "terminal", "cmd"].contains(lang) {
                    let cmd = stripPrompts(f.text)
                    if !cmd.isEmpty { actions.append(Action(tool: "run_command", args: ["command": cmd], guessed: true)) }
                } else if let path = guessPath(info: f.info, before: f.before) {
                    actions.append(Action(tool: "write_file", args: ["path": path, "content": f.text], guessed: true))
                }
            }
        }
        return Parsed(actions: Array(actions.prefix(maxActionsPerReply)), done: done, summary: summary, usedFormat: usedFormat)
    }

    static func stripPrompts(_ text: String) -> String {
        text.components(separatedBy: "\n").map { l -> String in
            let t = l.trimmingCharacters(in: .whitespaces)
            return t.hasPrefix("$ ") ? String(t.dropFirst(2)) : l
        }.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static let pathPattern = #"([A-Za-z0-9_\-./]+\.[A-Za-z0-9]{1,8})"#

    static func guessPath(info: String, before: String) -> String? {
        // ```html title="index.html"  or  ```js src/app.js
        if let r = info.range(of: #"(?:title|file|filename|path)\s*=\s*"?([^"\s]+)"?"#, options: .regularExpression) {
            let s = String(info[r]); if let p = s.range(of: #"[^="\s]+$"#, options: .regularExpression) { return String(s[p]).trimmingCharacters(in: CharacterSet(charactersIn: "\"")) }
        }
        let parts = info.split(separator: " ").map(String.init)
        if parts.count > 1, parts[1].range(of: "^" + pathPattern + "$", options: .regularExpression) != nil { return parts[1] }
        if parts.count == 1, parts[0].contains("."), parts[0].range(of: "^" + pathPattern + "$", options: .regularExpression) != nil { return parts[0] }
        // **index.html**, `src/app.js`:, File: index.html — on the line just before the block
        let last = before.components(separatedBy: "\n").last ?? ""
        if let t = backticked(last).first(where: { $0.range(of: "^" + pathPattern + "$", options: .regularExpression) != nil }) { return t }
        if let r = last.range(of: #"(?:^|\s|\*\*|:)"# + pathPattern + #"(?:\*\*)?\s*:?\s*$"#, options: .regularExpression) {
            let s = String(last[r]); if let p = s.range(of: pathPattern, options: .regularExpression) { return String(s[p]) }
        }
        return nil
    }

    // MARK: What the AI is told

    static let pasteInstructions = """
    You are a coding agent working on a project folder on my Mac through an app called Relay. You can't touch my computer yourself: \
    you ask for actions, Relay does them, and I paste the results back to you. Reply ONLY with actions in this exact format \
    (Markdown headings, file contents in fenced blocks; use four backticks ```` when a file itself contains ```):

    ### LIST `folder`            (show a folder; `.` is the project root)
    ### FIND `**/*.js`           (find files by pattern)
    ### SEARCH `text`            (search the code for text)
    ### READ `path/a.js`, `path/b.css`
    ### WRITE `path/to/file.ext`
    ```
    the complete new file content
    ```
    ### REPLACE `path/to/file.ext`
    ```
    exact text to find (must appear once)
    ```
    ```
    replacement text
    ```
    ### RUN
    ```bash
    a shell command, run in the project folder
    ```
    ### DONE
    One short summary of what you changed.

    Rules: paths are relative to the project folder. Commands run in a sandbox with no internet and can only write inside the \
    folder, so don't try to install from the internet. You may give several actions in one reply; they run in order. After a \
    WRITE or REPLACE, check your work with a RUN when there's something to run. Say ### DONE only when the request is complete \
    and works. Don't explain outside the actions.
    """

    static let agentInstructions = """
    You are a coding agent working in a project folder through Relay's tools (mcp__relay__*). Your own file and shell tools are \
    off: use list_directory, glob, code_search and read_files to look around, write_file and str_replace to change files, and \
    run_command to run commands (sandboxed: no internet, writes only inside the folder). Paths are relative to the project \
    folder. Check your changes by running them when there is something to run. When the request is complete and works, call \
    finish with a one-line summary.
    """
}

/// One project folder Relay works in for a Local Build session: runs each action with the checks, and remembers every
/// file's original bytes so the whole session can be undone.
final class BuildWorkspace {
    let root: URL               // canonical folder path
    let snapshotDir: URL        // <data>/localbuild/sessions/<id>/before
    private(set) var originals: [String: Bool] = [:]   // rel → existed before the session
    private var readHashes: [String: String] = [:]

    init(root: URL, snapshotDir: URL, originals: [String: Bool] = [:]) {
        self.root = URL(fileURLWithPath: Orchestrator.canonical(root.path), isDirectory: true)
        self.snapshotDir = snapshotDir
        self.originals = originals
    }

    struct Outcome { var ok: Bool; var forModel: String; var detail: String; var output: String = ""; var changed: [String] = [] }

    // MARK: Paths

    static func secret(_ rel: String) -> Bool { LocalBuild.blockedReason(rel)?.code == "secret" }

    /// A relative path inside the folder. Existing parts must not be links; the file itself may not exist yet (for writes).
    func path(_ rel: String, forWrite: Bool) throws -> URL {
        let rel = rel.hasPrefix("./") ? String(rel.dropFirst(2)) : rel
        guard !rel.isEmpty, rel.count <= 400, !rel.contains("\0"), !rel.contains("\\") else { throw LocalBuild.Rejected(code: "path", detail: "“\(rel.prefix(80))” isn't a usable path.") }
        guard !rel.hasPrefix("/"), !rel.hasPrefix("~") else { throw LocalBuild.Rejected(code: "traversal", detail: "“\(rel.prefix(80))” is absolute. Use a path inside the project folder.") }
        if rel == "." { return root }
        let parts = rel.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard !parts.contains("..") else { throw LocalBuild.Rejected(code: "traversal", detail: "“\(rel.prefix(80))” climbs out of the project folder.") }
        guard !parts.contains(where: { $0.isEmpty || $0 == "." }) else { throw LocalBuild.Rejected(code: "path", detail: "“\(rel.prefix(80))” has empty parts.") }
        if Self.secret(rel) { throw LocalBuild.Rejected(code: "secret", detail: "\(rel) looks like a secret or credential file; Relay keeps it away from the AI.") }
        if parts.contains(where: { $0.lowercased() == ".git" }) { throw LocalBuild.Rejected(code: "protected", detail: "Relay doesn't let the AI change .git directly. Use a RUN with git instead.") }
        var url = root
        for (i, part) in parts.enumerated() {
            url = url.appendingPathComponent(part)
            var st = stat()
            if lstat(url.path, &st) != 0 {
                guard forWrite else { throw LocalBuild.Rejected(code: "missing", detail: "\(rel) doesn't exist.") }
                for rest in parts[(i + 1)...] { url = url.appendingPathComponent(rest) }   // the rest is created on write
                break
            }
            if (st.st_mode & S_IFMT) == S_IFLNK { throw LocalBuild.Rejected(code: "symlink", detail: "\(rel) goes through a symbolic link; Relay won't follow it.") }
            if i < parts.count - 1, (st.st_mode & S_IFMT) != S_IFDIR { throw LocalBuild.Rejected(code: "path", detail: "\(rel): a parent isn't a folder.") }
            if i == parts.count - 1, forWrite, (st.st_mode & S_IFMT) == S_IFREG, st.st_nlink > 1 { throw LocalBuild.Rejected(code: "symlink", detail: "\(rel) has other hard links; Relay won't edit it.") }
        }
        guard Orchestrator.canonical(url.path).hasPrefix(root.path + "/") || url.path == root.path else { throw LocalBuild.Rejected(code: "outside", detail: "\(rel) is outside the project folder.") }
        return url
    }

    func relative(_ url: URL) -> String { String(url.path.dropFirst(root.path.count)).trimmingCharacters(in: CharacterSet(charactersIn: "/")) }

    // MARK: Snapshots (undo)

    private func remember(_ rel: String, _ url: URL) throws {
        guard originals[rel] == nil else { return }
        if let data = FileManager.default.contents(atPath: url.path) {
            let dest = snapshotDir.appendingPathComponent(rel)
            try FileManager.default.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            try data.write(to: dest)
            originals[rel] = true
        } else {
            originals[rel] = false
        }
    }

    /// Puts every file back as it was before the session (files the session created are removed). Returns what couldn't be restored.
    func undoAll() -> [String] {
        var failed: [String] = []
        for (rel, existed) in originals {
            do {
                let url = try path(rel, forWrite: true)
                if existed {
                    let data = try Data(contentsOf: snapshotDir.appendingPathComponent(rel))
                    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try write(data, to: url)
                } else if FileManager.default.fileExists(atPath: url.path) {
                    try FileManager.default.removeItem(at: url)
                }
            } catch { failed.append(rel) }
        }
        if failed.isEmpty { originals = [:] }
        return failed
    }

    private func write(_ data: Data, to url: URL) throws {
        let temp = url.deletingLastPathComponent().appendingPathComponent(".relay-build-\(UUID().uuidString.prefix(8))")
        let mode = (try? FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? NSNumber)?.int16Value ?? 0o644
        do {
            try data.write(to: temp, options: [.withoutOverwriting])
            _ = chmod(temp.path, mode_t(mode))
            guard rename(temp.path, url.path) == 0 else { throw LocalBuild.Rejected(code: "verify", detail: "Couldn't write \(url.lastPathComponent): \(String(cString: strerror(errno))).") }
        } catch { try? FileManager.default.removeItem(at: temp); throw error }
    }

    // MARK: Actions

    func execute(_ action: BuildTools.Action, runner: ProcessRunner) async -> Outcome {
        do {
            switch action.tool {
            case "list_directory": return try list(action.args["path"] as? String ?? ".")
            case "glob": return try glob(action.args["pattern"] as? String ?? "")
            case "code_search": return try search(action.args["query"] as? String ?? "")
            case "read_files": return try read((action.args["paths"] as? [String]) ?? [action.args["path"] as? String].compactMap { $0 })
            case "write_file":
                guard let rel = action.args["path"] as? String, let content = action.args["content"] as? String else { throw LocalBuild.Rejected(code: "schema", detail: "write_file needs path and content.") }
                return try writeFile(rel, content)
            case "str_replace":
                guard let rel = action.args["path"] as? String, let find = action.args["find"] as? String, let with = action.args["replace"] as? String else { throw LocalBuild.Rejected(code: "schema", detail: "str_replace needs path, find and replace.") }
                return try replace(rel, find, with)
            case "run_command":
                guard let command = action.args["command"] as? String, !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw LocalBuild.Rejected(code: "schema", detail: "run_command needs a command.") }
                let timeout = min(max((action.args["timeout_seconds"] as? Double) ?? Double(action.args["timeout_seconds"] as? Int ?? 120), 5), 600)
                return await run(command, timeout: timeout, runner: runner)
            default:
                throw LocalBuild.Rejected(code: "schema", detail: "Unknown action “\(action.tool)”. Use one of: \(BuildTools.names.joined(separator: ", ")).")
            }
        } catch let r as LocalBuild.Rejected {
            return Outcome(ok: false, forModel: "Refused (\(r.code)): \(r.detail)", detail: r.detail)
        } catch {
            return Outcome(ok: false, forModel: "Failed: \(error.localizedDescription)", detail: error.localizedDescription)
        }
    }

    private func walk(_ start: URL, limit: Int = 4000, _ visit: (URL, Bool) -> Bool) {
        guard let walker = FileManager.default.enumerator(at: start, includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey], options: [.skipsPackageDescendants]) else { return }
        var n = 0
        for case let url as URL in walker {
            let name = url.lastPathComponent.lowercased()
            let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            let isDir = values?.isDirectory == true && values?.isSymbolicLink != true
            if isDir, name == ".git" || LocalBuild.skippedDirs.contains(name) { walker.skipDescendants(); continue }
            if values?.isSymbolicLink == true { continue }
            n += 1
            if n > limit || !visit(url, isDir) { break }
        }
    }

    func list(_ rel: String) throws -> Outcome {
        let dir = try path(rel, forWrite: false)
        let items = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey, .fileSizeKey, .isSymbolicLinkKey])) ?? []
        let lines = items.sorted { $0.lastPathComponent < $1.lastPathComponent }.prefix(300).map { u -> String in
            let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .isSymbolicLinkKey])
            if v?.isSymbolicLink == true { return "\(u.lastPathComponent) (link, not followed)" }
            return v?.isDirectory == true ? u.lastPathComponent + "/" : "\(u.lastPathComponent) (\(v?.fileSize ?? 0) bytes)"
        }
        return Outcome(ok: true, forModel: lines.isEmpty ? "(empty folder)" : lines.joined(separator: "\n"), detail: "\(lines.count) item(s) in \(rel)")
    }

    /// Matches a glob (`**` any folders, `*` within a name, `?` one character) against relative paths.
    static func globRegex(_ pattern: String) -> NSRegularExpression? {
        var re = "^"
        var i = pattern.startIndex
        while i < pattern.endIndex {
            let c = pattern[i]
            if c == "*" {
                let next = pattern.index(after: i)
                if next < pattern.endIndex, pattern[next] == "*" {
                    let after = pattern.index(after: next)
                    if after < pattern.endIndex, pattern[after] == "/" { re += "(?:.*/)?"; i = pattern.index(after: after); continue }
                    re += ".*"; i = after; continue
                }
                re += "[^/]*"
            } else if c == "?" { re += "[^/]" }
            else { re += NSRegularExpression.escapedPattern(for: String(c)) }
            i = pattern.index(after: i)
        }
        return try? NSRegularExpression(pattern: re + "$")
    }

    func glob(_ pattern: String) throws -> Outcome {
        guard !pattern.isEmpty, let re = Self.globRegex(pattern.hasPrefix("./") ? String(pattern.dropFirst(2)) : pattern) else { throw LocalBuild.Rejected(code: "schema", detail: "Give a file pattern like **/*.js.") }
        var hits: [String] = []
        walk(root) { url, isDir in
            let rel = relative(url)
            if !isDir, re.firstMatch(in: rel, range: NSRange(rel.startIndex..., in: rel)) != nil { hits.append(rel) }
            return hits.count < 300
        }
        return Outcome(ok: true, forModel: hits.isEmpty ? "No files match \(pattern)." : hits.joined(separator: "\n"), detail: "\(hits.count) file(s) match \(pattern)")
    }

    func readable(_ url: URL) -> String? {
        guard let data = FileManager.default.contents(atPath: url.path), data.count <= LocalBuild.maxFileBytes, !data.prefix(8000).contains(0),
              let text = String(data: data, encoding: .utf8), !LocalBuild.looksSecret(text) else { return nil }
        return text
    }

    func search(_ query: String) throws -> Outcome {
        guard !query.isEmpty, query.count <= 200 else { throw LocalBuild.Rejected(code: "schema", detail: "Give text to search for.") }
        var hits: [String] = []
        walk(root) { url, isDir in
            guard !isDir, !Self.secret(relative(url)), let text = readable(url) else { return true }
            for (n, line) in text.components(separatedBy: "\n").enumerated() where line.localizedCaseInsensitiveContains(query) {
                hits.append("\(relative(url)):\(n + 1): \(line.trimmingCharacters(in: .whitespaces).prefix(200))")
                if hits.count >= 200 { return false }
            }
            return true
        }
        return Outcome(ok: true, forModel: hits.isEmpty ? "No matches for “\(query)”." : hits.joined(separator: "\n"), detail: "\(hits.count) match(es) for “\(query)”")
    }

    func read(_ rels: [String]) throws -> Outcome {
        guard !rels.isEmpty else { throw LocalBuild.Rejected(code: "schema", detail: "Name the files to read.") }
        var parts: [String] = [], total = 0, read = 0
        for rel in rels.prefix(20) {
            do {
                let url = try path(rel, forWrite: false)
                guard let text = readable(url) else { parts.append("=== \(rel) ===\n(not readable: binary, too large, or contains a secret)"); continue }
                var body = text
                if body.utf8.count > BuildTools.maxReadBytes { body = String(body.prefix(BuildTools.maxReadBytes)) + "\n… (cut at \(BuildTools.maxReadBytes / 1000) KB)" }
                if total + body.utf8.count > BuildTools.maxReadTotal { parts.append("=== \(rel) ===\n(skipped: this reply already holds enough file text; read it next time)"); continue }
                total += body.utf8.count; read += 1
                readHashes[rel] = LocalBuild.sha256(Data(text.utf8))
                parts.append("=== \(rel) ===\n\(body)")
            } catch let r as LocalBuild.Rejected { parts.append("=== \(rel) ===\n(refused: \(r.detail))") }
        }
        return Outcome(ok: read > 0, forModel: parts.joined(separator: "\n\n"), detail: "Read \(read) of \(min(rels.count, 20)) file(s): \(rels.prefix(6).joined(separator: ", "))")
    }

    func writeFile(_ rel: String, _ content: String) throws -> Outcome {
        guard content.utf8.count <= BuildTools.maxWriteBytes else { throw LocalBuild.Rejected(code: "too_large", detail: "\(rel) would be over \(BuildTools.maxWriteBytes / 1_000_000) MB.") }
        guard !LocalBuild.looksSecret(content) else { throw LocalBuild.Rejected(code: "secret", detail: "The content for \(rel) contains what looks like a key or credential, so Relay didn't write it.") }
        let url = try path(rel, forWrite: true)
        var isDir: ObjCBool = false
        if FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), isDir.boolValue { throw LocalBuild.Rejected(code: "path", detail: "\(rel) is a folder.") }
        let existed = FileManager.default.fileExists(atPath: url.path)
        try remember(relative(url), url)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        _ = try path(rel, forWrite: true)   // re-check after creating folders: nothing turned into a link
        let data = Data(content.utf8)
        try write(data, to: url)
        guard FileManager.default.contents(atPath: url.path) == data else { throw LocalBuild.Rejected(code: "verify", detail: "\(rel) doesn't read back as written.") }
        let lines = content.components(separatedBy: "\n").count
        return Outcome(ok: true, forModel: "\(existed ? "Replaced" : "Created") \(rel) (\(lines) lines).", detail: "\(existed ? "Replaced" : "Created") \(rel) · \(lines) lines", changed: [relative(url)])
    }

    func replace(_ rel: String, _ find: String, _ replacement: String) throws -> Outcome {
        guard !find.isEmpty else { throw LocalBuild.Rejected(code: "schema", detail: "The text to find is empty.") }
        let url = try path(rel, forWrite: false)
        guard let text = readable(url) else { throw LocalBuild.Rejected(code: "path", detail: "\(rel) isn't a readable text file.") }
        let count = text.components(separatedBy: find).count - 1
        guard !LocalBuild.looksSecret(replacement) else { throw LocalBuild.Rejected(code: "secret", detail: "The replacement contains what looks like a key or credential.") }
        var updated: String
        var note = ""
        if count == 1 {
            updated = text.replacingOccurrences(of: find, with: replacement)
        } else if count > 1 {
            throw LocalBuild.Rejected(code: "ambiguous", detail: "The text to find appears \(count) times in \(rel). Include more surrounding lines so it appears once.")
        } else if let fuzzy = Self.replaceIgnoringIndent(text, find, replacement) {
            // Chat answers often change indentation: matched line by line with leading/trailing spaces ignored.
            updated = fuzzy; note = " (matched ignoring indentation)"
        } else {
            throw LocalBuild.Rejected(code: "not_found", detail: "The text to find isn't in \(rel). READ the file and copy the exact text.")
        }
        try remember(relative(url), url)
        try write(Data(updated.utf8), to: url)
        return Outcome(ok: true, forModel: "Replaced 1 occurrence in \(rel)\(note).", detail: "Edited \(rel)\(note)", changed: [relative(url)])
    }

    /// Finds `find` as a run of whole lines, comparing each line without its surrounding spaces; replaces it only when it
    /// matches exactly once. The replacement is re-indented by the first matched line's indentation difference.
    static func replaceIgnoringIndent(_ text: String, _ find: String, _ replacement: String) -> String? {
        let lines = text.components(separatedBy: "\n")
        let want = find.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.drop { $0.isEmpty }.reversed().drop { $0.isEmpty }.reversed().map { $0 }
        guard !want.isEmpty, want.count <= lines.count else { return nil }
        var hits: [Int] = []
        for start in 0...(lines.count - want.count) where (0..<want.count).allSatisfy({ lines[start + $0].trimmingCharacters(in: .whitespaces) == want[$0] }) {
            hits.append(start)
        }
        guard hits.count == 1, let start = hits.first else { return nil }
        let indent = String(lines[start].prefix { $0 == " " || $0 == "\t" })
        let repl = replacement.components(separatedBy: "\n")
        let baseIndent = repl.first(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }).map { String($0.prefix { $0 == " " || $0 == "\t" }) } ?? ""
        let reindented = repl.map { line -> String in
            guard !line.trimmingCharacters(in: .whitespaces).isEmpty else { return line }
            return indent + (line.hasPrefix(baseIndent) ? String(line.dropFirst(baseIndent.count)) : line.trimmingCharacters(in: .whitespaces))
        }
        return (lines[..<start] + reindented + lines[(start + want.count)...]).joined(separator: "\n")
    }

    // MARK: Commands

    /// Network off; writes only in the folder, temp and tool caches; the usual secret and private-data locations unreadable
    /// (a later rule wins in a sandbox profile, so the project folder stays readable even if it lives under one of them).
    static let commandProfile = """
    (version 1)
    (allow default)
    (deny network*)
    (allow network* (local unix-socket))
    (deny file-write*)
    (allow file-write* (subpath (param "ROOT")) (subpath "/private/tmp") (subpath "/private/var/folders") (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (subpath (param "CACHE")) (subpath (param "NPMCACHE")) (subpath (param "XDGCACHE")))
    (deny file-read* (subpath (param "SSH")) (subpath (param "AWS")) (subpath (param "GNUPG")) (subpath (param "CONFIG")) (subpath (param "APPSUPPORT")) (subpath (param "KEYCHAINS")) (subpath (param "COOKIES")) (subpath (param "MAIL")) (subpath (param "MESSAGES")) (subpath (param "CONTAINERS")) (subpath (param "GROUPCONTAINERS")) (subpath (param "CLAUDEDIR")) (subpath (param "CODEXDIR")) (subpath (param "GEMINIDIR")) (subpath (param "DOCKER")) (subpath (param "KUBE")) (literal (param "NETRC")) (literal (param "NPMRC")) (literal (param "PYPIRC")) (literal (param "GITCREDS")))
    (allow file-read* (subpath (param "ROOT")))
    """

    func run(_ command: String, timeout: Double, runner: ProcessRunner) async -> Outcome {
        let sandbox = "/usr/bin/sandbox-exec"
        guard FileManager.default.isExecutableFile(atPath: sandbox) else {
            return Outcome(ok: false, forModel: "Refused: commands only run inside macOS's sandbox, which isn't available here.", detail: "Commands need macOS's sandbox (not available)")
        }
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let params: [(String, String)] = [
            ("ROOT", root.path), ("CACHE", home + "/Library/Caches"), ("NPMCACHE", home + "/.npm"), ("XDGCACHE", home + "/.cache"),
            ("SSH", home + "/.ssh"), ("AWS", home + "/.aws"), ("GNUPG", home + "/.gnupg"), ("CONFIG", home + "/.config"),
            ("APPSUPPORT", home + "/Library/Application Support"), ("KEYCHAINS", home + "/Library/Keychains"), ("COOKIES", home + "/Library/Cookies"),
            ("MAIL", home + "/Library/Mail"), ("MESSAGES", home + "/Library/Messages"), ("CONTAINERS", home + "/Library/Containers"),
            ("GROUPCONTAINERS", home + "/Library/Group Containers"), ("CLAUDEDIR", home + "/.claude"), ("CODEXDIR", home + "/.codex"),
            ("GEMINIDIR", home + "/.gemini"), ("DOCKER", home + "/.docker"), ("KUBE", home + "/.kube"), ("NETRC", home + "/.netrc"),
            ("NPMRC", home + "/.npmrc"), ("PYPIRC", home + "/.pypirc"), ("GITCREDS", home + "/.git-credentials"),
        ]
        var args: [String] = []
        for (k, v) in params { args += ["-D", "\(k)=\(v)"] }
        // Jobs the command starts in the background (`… &`) are stopped when its shell exits, so nothing keeps running.
        args += ["-p", Self.commandProfile, "/bin/bash", "-c", "trap 'kill $(jobs -p) 2>/dev/null' EXIT\n" + command]
        var out = ""
        let started = Date()
        do {
            let o = try await runner.run(sandbox, args, cwd: root, stdin: nil, timeout: timeout,
                                         env: ["CI": "1", "NO_COLOR": "1", "PYTHONDONTWRITEBYTECODE": "1", "npm_config_update_notifier": "false", "npm_config_fund": "false", "npm_config_audit": "false"]) { line in
                if out.utf8.count < 200_000 { out += line + "\n" }
            }
            if !o.stderr.isEmpty { out += o.stderr }
            let seconds = String(format: "%.1f", Date().timeIntervalSince(started))
            var tail = out.utf8.count > BuildTools.maxOutput ? "… (earlier output cut)\n" + String(out.suffix(BuildTools.maxOutput)) : out
            tail = tail.trimmingCharacters(in: .whitespacesAndNewlines)
            let head = command.components(separatedBy: "\n").first.map { String($0.prefix(80)) } ?? command
            if runner.timedOut {
                return Outcome(ok: false, forModel: "Command stopped after \(Int(timeout)) s (time limit).\n\(tail)", detail: "Timed out: \(head)", output: tail)
            }
            let ok = o.status == 0
            return Outcome(ok: ok, forModel: "Exit code \(o.status) after \(seconds) s.\n\(tail.isEmpty ? "(no output)" : tail)", detail: "\(ok ? "Ran" : "Failed (exit \(o.status))"): \(head)", output: tail)
        } catch is CancelledByUser {
            return Outcome(ok: false, forModel: "Stopped by the user.", detail: "Stopped")
        } catch {
            return Outcome(ok: false, forModel: "Couldn't run the command: \(error.localizedDescription)", detail: error.localizedDescription)
        }
    }

    // MARK: What the AI sees first

    func overview(maxEntries: Int = 250) -> String {
        var entries: [String] = []
        walk(root, limit: 6000) { url, isDir in
            let rel = relative(url)
            if url.lastPathComponent.hasPrefix(".") && url.lastPathComponent != ".gitignore" { return true }
            if Self.secret(rel) { return true }
            entries.append(isDir ? rel + "/" : rel)
            return entries.count < maxEntries
        }
        return entries.isEmpty ? "(the folder is empty)" : entries.sorted().joined(separator: "\n")
    }
}

// MARK: - Sessions

struct BuildEvent: Codable {
    var round: Int
    var tool: String
    var status: String          // ok · error · refused · note
    var detail: String
    var output: String?
    var guessed: Bool?
    var at: Double
}

struct BuildSession: Codable {
    var id: String
    var folder: String
    var request: String
    var transport: String       // paste-chatgpt · paste-claude · claude · codex
    var test: String            // a LocalBuild test preset, run when the AI says it's done
    var status: String          // waiting · running · done · stopped · failed
    var round: Int
    var message: String?        // paste mode: the next message for the chat
    var summary: String?
    var error: String?
    var events: [BuildEvent]
    var originals: [String: Bool]
    var createdAt: Double
    var updatedAt: Double
    var undone: Bool?

    var changedFiles: [String] { originals.keys.sorted() }
}

/// Runs and stores Local Build sessions. Lives on the main actor; commands run on the process runner's threads.
@MainActor
final class BuildLoops {
    let root: URL               // <data>/localbuild/sessions
    var emit: (([String: Any]) -> Void)?
    var registry: AgentRegistry?
    var delegationPort: UInt16 = 0
    private var sessions: [String: BuildSession] = [:]
    private var runners: [String: ProcessRunner] = [:]
    private var agentRunners: [String: ProcessRunner] = [:]
    private var tokens: [String: String] = [:]          // MCP token → session id
    private var lastCalls: [String: [String]] = [:]     // session → recent tool signatures (loop detection)
    private var toolCalls: [String: Int] = [:]
    static let maxAgentToolCalls = 200

    init(dataRoot: URL) {
        root = dataRoot.appendingPathComponent("localbuild/sessions", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        for url in (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] where url.pathExtension == "json" {
            if let data = try? Data(contentsOf: url), var s = try? JSONDecoder().decode(BuildSession.self, from: data) {
                if s.status == "running" { s.status = "stopped"; s.error = "Relay quit while this was running." }
                sessions[s.id] = s
            }
        }
    }

    static let transports = ["paste-chatgpt", "paste-claude", "claude", "codex"]

    func list() -> [BuildSession] { sessions.values.sorted { $0.updatedAt > $1.updatedAt } }
    func get(_ id: String) throws -> BuildSession { guard let s = sessions[id] else { throw BridgeError("That Local Build session doesn't exist.") }; return s }

    private func workspace(_ s: BuildSession) -> BuildWorkspace {
        BuildWorkspace(root: URL(fileURLWithPath: s.folder), snapshotDir: root.appendingPathComponent(s.id + "/before"), originals: s.originals)
    }

    private func save(_ s: BuildSession) {
        var s = s
        s.updatedAt = now()
        sessions[s.id] = s
        if let data = try? JSONEncoder().encode(s) { try? data.write(to: root.appendingPathComponent(s.id + ".json"), options: .atomic) }
        emit?(["type": "buildloop", "id": s.id, "status": s.status, "round": s.round])
    }

    private func log(_ id: String, _ e: BuildEvent) {
        guard var s = sessions[id] else { return }
        s.events.append(e)
        if s.events.count > 2000 { s.events.removeFirst(s.events.count - 2000) }
        save(s)
    }

    // MARK: Start

    func start(folder: String, request: String, transport: String, test: String) async throws -> BuildSession {
        guard Self.transports.contains(transport) else { throw BridgeError("Pick free ChatGPT, free Claude, Claude Code or Codex.") }
        let req = request.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !req.isEmpty, req.count <= 8000 else { throw BridgeError(req.isEmpty ? "Describe what you want built." : "Keep the request under 8,000 characters.") }
        guard LocalBuild.presets.contains(where: { $0.id == test }) else { throw BridgeError("Unknown test choice.") }
        let canonical = Orchestrator.canonical(folder)
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: canonical, isDirectory: &isDir), isDir.boolValue else { throw BridgeError("Choose a folder that exists.") }
        let home = Orchestrator.canonical(FileManager.default.homeDirectoryForCurrentUser.path)
        guard canonical != "/", canonical != home, !["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/private", "/Users"].contains(canonical) else {
            throw BridgeError("Pick a project folder, not your whole disk or home folder.")
        }
        if sessions.values.contains(where: { $0.status == "running" && $0.folder == canonical }) { throw BridgeError("Another Local Build is working in this folder.") }
        if transport == "claude" || transport == "codex" {
            let statuses = await registry?.freshStatuses() ?? []
            guard let s = statuses.first(where: { $0.id == transport }), s.handoff == "ready",
                  (transport == "claude" && ["Claude subscription sign-in", "Long-lived sign-in token"].contains(s.authMethod ?? "")) || (transport == "codex" && s.authMethod == "Codex via ChatGPT") else {
                throw BridgeError(transport == "claude" ? "Automatic mode needs Claude Code signed in with your Claude subscription. Use free Claude (copy and paste) instead, or sign in."
                                  : "Automatic mode needs Codex signed in with ChatGPT. Use free ChatGPT (copy and paste) instead, or sign in.")
            }
        }
        let id = "lb_" + UUID().uuidString.prefix(12).lowercased()
        var s = BuildSession(id: id, folder: canonical, request: req, transport: transport, test: test, status: "waiting", round: 1, message: nil,
                             summary: nil, error: nil, events: [], originals: [:], createdAt: now(), updatedAt: now())
        let ws = workspace(s)
        if transport.hasPrefix("paste-") {
            s.message = firstMessage(request: req, ws: ws)
            s.events.append(BuildEvent(round: 1, tool: "note", status: "note", detail: "Message 1 ready: copy it into \(transport == "paste-chatgpt" ? "ChatGPT" : "Claude"), then paste the whole reply back here.", at: now()))
            save(s)
        } else {
            s.status = "running"
            save(s)
            startAgent(id)
        }
        return sessions[id]!
    }

    func firstMessage(request: String, ws: BuildWorkspace) -> String {
        var context = ""
        var total = 0
        // A few small source files up front, so a free chat can often answer in one round.
        for f in LocalBuild.context(root: ws.root, request: request, hint: nil).prefix(6) {
            guard total + f.text.utf8.count <= 40_000 else { continue }
            total += f.text.utf8.count
            context += "\n=== \(f.rel) ===\n\(f.text)\n"
        }
        return """
        \(BuildTools.pasteInstructions)

        MY REQUEST:
        \(request)

        PROJECT FILES (\(URL(fileURLWithPath: ws.root.path).lastPathComponent)/):
        \(ws.overview())
        \(context.isEmpty ? "" : "\nSOME FILE CONTENTS:\(context)")
        Reply with actions only.
        """
    }

    // MARK: Paste mode: one reply

    func submit(id: String, reply: String) throws -> BuildSession {
        guard var s = sessions[id] else { throw BridgeError("That Local Build session doesn't exist.") }
        guard s.transport.hasPrefix("paste-") else { throw BridgeError("This session runs automatically.") }
        guard s.status == "waiting" else { throw BridgeError(s.status == "running" ? "Relay is still working on the last reply." : "This session has ended. Start a new one.") }
        let text = reply.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf8.count <= 3_000_000 else { throw BridgeError(text.isEmpty ? "Paste the chat's reply first." : "That reply is too long.") }
        let parsed = BuildTools.parseReply(text)
        if parsed.actions.isEmpty && !parsed.done {
            s.message = "Your last reply had no actions Relay could use. Reply again using only the action format:\n\n" + BuildTools.pasteInstructions
            s.events.append(BuildEvent(round: s.round, tool: "note", status: "error", detail: "No actions found in that reply. Relay wrote a message asking the chat to use the format.", at: now()))
            s.round += 1
            save(s)
            return s
        }
        guard s.round <= BuildTools.maxRounds else { s.status = "stopped"; s.error = "Stopped after \(BuildTools.maxRounds) rounds."; save(s); return s }
        s.status = "running"
        s.message = nil
        if !parsed.usedFormat { s.events.append(BuildEvent(round: s.round, tool: "note", status: "note", detail: "The reply wasn't in Relay's format, so Relay picked out its files and commands (marked “guessed”).", at: now())) }
        save(s)
        let runner = ProcessRunner()
        runners[id] = runner
        Task { @MainActor in await self.runRound(id: id, parsed: parsed, runner: runner) }
        return sessions[id]!
    }

    private func runRound(id: String, parsed: BuildTools.Parsed, runner: ProcessRunner) async {
        guard var s = sessions[id] else { return }
        let ws = workspace(s)
        var results: [String] = []
        var failures = 0
        for (n, action) in parsed.actions.enumerated() {
            if runner.cancelled || sessions[id]?.status == "stopped" { break }
            let outcome = await ws.execute(action, runner: runner)
            if !outcome.ok { failures += 1 }
            s = sessions[id] ?? s
            s.originals = ws.originals
            s.events.append(BuildEvent(round: s.round, tool: action.tool, status: outcome.ok ? "ok" : (outcome.forModel.hasPrefix("Refused") ? "refused" : "error"),
                                       detail: outcome.detail, output: outcome.output.isEmpty ? nil : String(outcome.output.suffix(4000)), guessed: action.guessed ? true : nil, at: now()))
            save(s)
            results.append("\(n + 1). \(action.tool.uppercased()) \(Self.target(action)) → \(outcome.ok ? "OK" : "PROBLEM")\n\(outcome.forModel)")
        }
        runners[id] = nil
        s = sessions[id] ?? s
        if s.status == "stopped" { return }
        var testNote = ""
        if parsed.done && failures == 0 {
            let test = await LocalBuild.runTests(s.test, root: ws.root, timeout: 300, runner: ProcessRunner())
            if test.ran {
                s.events.append(BuildEvent(round: s.round, tool: "test", status: test.passed ? "ok" : "error", detail: "\(test.command) → \(test.passed ? "passed" : test.timedOut ? "timed out" : "failed")", output: String(test.output.suffix(4000)), at: now()))
                if !test.passed { testNote = "\n\nYou said DONE, but the project's tests (\(test.command)) failed:\n\(String(test.output.suffix(6000)))" }
            }
            if testNote.isEmpty {
                s.status = "done"
                s.summary = parsed.summary.isEmpty ? "Finished." : parsed.summary
                s.message = nil
                save(s)
                return
            }
        }
        s.round += 1
        s.status = s.round > BuildTools.maxRounds ? "stopped" : "waiting"
        if s.status == "stopped" { s.error = "Stopped after \(BuildTools.maxRounds) rounds." }
        let doneNote = parsed.done && failures > 0 ? "\n\nYou said DONE, but \(failures) action(s) had problems. Fix them first." : ""
        s.message = """
        RESULTS FROM RELAY (round \(s.round - 1)):

        \(results.joined(separator: "\n\n"))\(doneNote)\(testNote)

        Files changed so far: \(s.changedFiles.isEmpty ? "none" : s.changedFiles.joined(separator: ", "))
        Continue with actions in the same format (### WRITE / REPLACE / RUN / READ / LIST / FIND / SEARCH / DONE).
        """
        save(s)
    }

    static func target(_ a: BuildTools.Action) -> String {
        switch a.tool {
        case "run_command": return "`" + String((a.args["command"] as? String ?? "").components(separatedBy: "\n").first?.prefix(80) ?? "") + "`"
        case "read_files": return ((a.args["paths"] as? [String]) ?? []).joined(separator: ", ")
        case "glob": return a.args["pattern"] as? String ?? ""
        case "code_search": return "“\(a.args["query"] as? String ?? "")”"
        default: return a.args["path"] as? String ?? ""
        }
    }

    // MARK: Stop / undo

    /// Delete all data: stops every session and removes their records and before-copies (project files are left as they are).
    func deleteAll() {
        for r in runners.values { r.cancel() }
        for r in agentRunners.values { r.cancel() }
        runners = [:]; agentRunners = [:]; tokens = [:]; sessions = [:]; finishing = [:]; lastCalls = [:]; toolCalls = [:]
        try? FileManager.default.removeItem(at: root)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    func stop(_ id: String) throws -> BuildSession {
        guard var s = sessions[id] else { throw BridgeError("That Local Build session doesn't exist.") }
        runners[id]?.cancel(); agentRunners[id]?.cancel()
        if ["waiting", "running"].contains(s.status) { s.status = "stopped"; s.message = nil }
        tokens = tokens.filter { $0.value != id }
        save(s)
        return s
    }

    func undo(_ id: String) throws -> [String: Any] {
        guard var s = sessions[id] else { throw BridgeError("That Local Build session doesn't exist.") }
        guard s.status != "running" else { throw BridgeError("Stop the session before undoing its changes.") }
        let ws = workspace(s)
        let count = s.originals.count
        let failed = ws.undoAll()
        s.originals = ws.originals
        if failed.isEmpty { s.undone = true }
        s.events.append(BuildEvent(round: s.round, tool: "undo", status: failed.isEmpty ? "ok" : "error",
                                   detail: failed.isEmpty ? "Put back \(count) file(s) as they were before this session." : "Couldn't restore: \(failed.joined(separator: ", "))", at: now()))
        save(s)
        return ["restored": count - failed.count, "failed": failed]
    }

    /// Before/after for each changed file (for the diff view).
    func diff(_ id: String) throws -> [[String: Any]] {
        let s = try get(id)
        let ws = workspace(s)
        return s.changedFiles.map { rel in
            let before = s.originals[rel] == true ? (try? String(contentsOf: ws.snapshotDir.appendingPathComponent(rel), encoding: .utf8)) ?? "" : ""
            let afterURL = ws.root.appendingPathComponent(rel)
            let after = (try? String(contentsOf: afterURL, encoding: .utf8)) ?? ""
            return ["path": rel, "created": s.originals[rel] == false, "deleted": !FileManager.default.fileExists(atPath: afterURL.path),
                    "before": String(before.prefix(200_000)), "after": String(after.prefix(200_000))]
        }
    }

    // MARK: Automatic mode: Claude Code or Codex through Relay's MCP tools

    static let mcpTools: [[String: Any]] = [
        tool("list_directory", "List a folder in the project (path relative to the project; \".\" is the root).", ["path": "string"], ["path"]),
        tool("glob", "Find project files by pattern, e.g. **/*.js.", ["pattern": "string"], ["pattern"]),
        tool("code_search", "Search the project's text files for a string (case-insensitive).", ["query": "string"], ["query"]),
        ["name": "read_files", "description": "Read text files in the project.",
         "inputSchema": ["type": "object", "properties": ["paths": ["type": "array", "items": ["type": "string"]]], "required": ["paths"]]],
        tool("write_file", "Create or replace a file with its complete content.", ["path": "string", "content": "string"], ["path", "content"]),
        tool("str_replace", "Replace text that appears exactly once in a file.", ["path": "string", "find": "string", "replace": "string"], ["path", "find", "replace"]),
        ["name": "run_command", "description": "Run a shell command in the project folder (sandboxed: no internet, writes only inside the folder). Returns exit code and output.",
         "inputSchema": ["type": "object", "properties": ["command": ["type": "string"], "timeout_seconds": ["type": "number"]], "required": ["command"]]],
        tool("finish", "Call when the request is complete and works.", ["summary": "string"], ["summary"]),
    ]

    private static func tool(_ name: String, _ description: String, _ props: [String: String], _ required: [String]) -> [String: Any] {
        ["name": name, "description": description,
         "inputSchema": ["type": "object", "properties": props.mapValues { ["type": $0] }, "required": required]]
    }

    private var finishing: [String: String] = [:]

    private func startAgent(_ id: String) {
        guard let s = sessions[id], let relayPath = Bundle.main.executablePath, delegationPort != 0 else {
            fail(id, "Relay's tool bridge isn't running, so automatic mode can't start."); return
        }
        let token = UUID().uuidString + UUID().uuidString
        tokens[token] = id
        let info = DelegationInfo(relayPath: relayPath, port: delegationPort, token: token, mode: "build")
        let ws = workspace(s)
        let prompt = "\(BuildTools.agentInstructions)\n\nREQUEST:\n\(s.request)\n\nPROJECT FILES:\n\(ws.overview())"
        let runner = ProcessRunner()
        agentRunners[id] = runner
        // An empty folder as the agent's own working directory: no project hooks or settings load, and its own tools are off anyway.
        let empty = FileManager.default.temporaryDirectory.appendingPathComponent("relay-build-agent-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try? FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
        let path: String?
        var args: [String]
        let toolNames = BuildTools.names.map { "mcp__relay__\($0)" }.joined(separator: ",")
        if s.transport == "claude" {
            path = Executables.find("claude")
            args = ["-p", "--output-format", "stream-json", "--verbose", "--tools", "", "--mcp-config", info.claudeConfigJSON, "--strict-mcp-config",
                    "--allowedTools", toolNames, "--permission-mode", "dontAsk", "--no-session-persistence", "--model", "claude-opus-5-5"]
        } else {
            path = Executables.find("codex")
            args = ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
                    "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "hooks",
                    "-c", "web_search=\"disabled\"", "-c", "approval_policy=\"never\"", "-c", "forced_login_method=\"chatgpt\"", "-c", "model_provider=\"openai\""]
                + info.codexOverrides + ["-"]
        }
        guard let exe = path else { fail(id, "\(s.transport == "claude" ? "Claude Code" : "Codex") isn't installed."); return }
        log(id, BuildEvent(round: 1, tool: "note", status: "note", detail: "Started \(s.transport == "claude" ? "Claude Code" : "Codex") with Relay's tools only (its own file and shell tools are off).", at: now()))
        Task { @MainActor in
            var lastText = ""
            do {
                let outcome = try await runner.run(exe, args, cwd: empty, stdin: prompt, timeout: 3600) { [weak self] line in
                    guard let self, let event = parseJSON(line) else { return }
                    // Show the agent's own words in the log (Claude stream-json and Codex exec events).
                    var text: String?
                    if let msg = event["message"] as? [String: Any], let content = msg["content"] as? [[String: Any]] {
                        text = content.compactMap { $0["type"] as? String == "text" ? $0["text"] as? String : nil }.joined(separator: "\n")
                    } else if let item = event["item"] as? [String: Any], item["type"] as? String == "agent_message" { text = item["text"] as? String }
                    if let t = text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty, t != lastText {
                        lastText = t
                        self.log(id, BuildEvent(round: self.sessions[id]?.round ?? 1, tool: "note", status: "note", detail: String(t.prefix(600)), at: now()))
                    }
                }
                try? FileManager.default.removeItem(at: empty)
                self.agentRunners[id] = nil
                self.tokens = self.tokens.filter { $0.value != id }
                guard var s = self.sessions[id], s.status == "running" else { return }
                if runner.timedOut { self.fail(id, "The agent ran for an hour without finishing."); return }
                if outcome.status != 0 && self.finishing[id] == nil {
                    self.fail(id, "The agent stopped with an error (exit \(outcome.status)). \(String(outcome.stderr.suffix(300)))"); return
                }
                let ws = self.workspace(s)
                let test = await LocalBuild.runTests(s.test, root: ws.root, timeout: 300, runner: ProcessRunner())
                s = self.sessions[id] ?? s
                if test.ran { s.events.append(BuildEvent(round: s.round, tool: "test", status: test.passed ? "ok" : "error", detail: "\(test.command) → \(test.passed ? "passed" : "failed")", output: String(test.output.suffix(4000)), at: now())) }
                s.status = test.ran && !test.passed ? "failed" : "done"
                s.summary = self.finishing[id] ?? (lastText.isEmpty ? "The agent finished." : String(lastText.prefix(400)))
                if s.status == "failed" { s.error = "The project's tests failed after the agent finished. Undo puts everything back." }
                self.finishing[id] = nil
                self.save(s)
            } catch is CancelledByUser {
                self.agentRunners[id] = nil
            } catch {
                self.fail(id, error.localizedDescription)
            }
        }
    }

    private func fail(_ id: String, _ why: String) {
        guard var s = sessions[id] else { return }
        s.status = "failed"; s.error = why
        s.events.append(BuildEvent(round: s.round, tool: "note", status: "error", detail: why, at: now()))
        tokens = tokens.filter { $0.value != id }
        save(s)
    }

    /// A tool call from the agent's MCP helper.
    func handleTool(_ request: [String: Any]) async -> [String: Any] {
        guard let token = request["token"] as? String, let id = tokens[token], let s = sessions[id], s.status == "running" else {
            return ["ok": false, "error": "This Local Build session isn't running any more."]
        }
        let name = request["tool"] as? String ?? ""
        let args = request["args"] as? [String: Any] ?? [:]
        toolCalls[id, default: 0] += 1
        if toolCalls[id]! > Self.maxAgentToolCalls { return ["ok": false, "error": "Relay's limit of \(Self.maxAgentToolCalls) actions for one build is reached. Call finish."] }
        let signature = name + (String(data: (try? JSONSerialization.data(withJSONObject: args, options: .sortedKeys)) ?? Data(), encoding: .utf8) ?? "")
        var recent = lastCalls[id] ?? []
        recent.append(signature); if recent.count > 3 { recent.removeFirst() }
        lastCalls[id] = recent
        if recent.count == 3, Set(recent).count == 1, name != "finish" {
            log(id, BuildEvent(round: s.round, tool: name, status: "refused", detail: "Same action three times in a row: Relay stopped repeating it.", at: now()))
            return ["ok": false, "error": "You've asked for exactly the same action three times. Try something different, or call finish."]
        }
        if name == "finish" {
            finishing[id] = (args["summary"] as? String).map { String($0.prefix(600)) } ?? "Finished."
            log(id, BuildEvent(round: s.round, tool: "finish", status: "ok", detail: finishing[id]!, at: now()))
            return ["ok": true, "text": "Relay noted that you're finished. Stop now."]
        }
        guard BuildTools.names.contains(name) else { return ["ok": false, "error": "Unknown tool \(name)."] }
        let ws = workspace(s)
        let runner = ProcessRunner()
        runners[id] = runner
        let outcome = await ws.execute(BuildTools.Action(tool: name, args: args), runner: runner)
        runners[id] = nil
        var updated = sessions[id] ?? s
        updated.originals = ws.originals
        updated.events.append(BuildEvent(round: updated.round, tool: name, status: outcome.ok ? "ok" : (outcome.forModel.hasPrefix("Refused") ? "refused" : "error"),
                                         detail: outcome.detail, output: outcome.output.isEmpty ? nil : String(outcome.output.suffix(4000)), at: now()))
        save(updated)
        return outcome.ok ? ["ok": true, "text": outcome.forModel] : ["ok": false, "error": outcome.forModel]
    }
}
