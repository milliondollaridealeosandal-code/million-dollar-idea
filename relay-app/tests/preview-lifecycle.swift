import Foundation

/// Runs synchronously, without NSApplication/WKWebView or any provider. No scheduled run task is executed.
@main struct PreviewLifecycleChecks {
    @MainActor static func main() throws {
        guard let data = ProcessInfo.processInfo.environment["RELAY_DATA_DIR"], data.hasPrefix("/tmp/relay-preview-") else { fatalError("Use an isolated /tmp/relay-preview-* data folder") }
        var count = 0
        func check(_ ok: @autoclosure () -> Bool, _ name: String) { if !ok() { fatalError("FAIL \(name)") }; count += 1; print("PASS \(name)") }
        func rejects(_ name: String, _ block: () throws -> Void) { do { try block(); fatalError("FAIL \(name)") } catch { count += 1; print("PASS \(name)") } }
        let store = Store(), registry = AgentRegistry(), orch = Orchestrator(store: store, registry: registry) { _ in }
        let folder = store.root.appendingPathComponent("source-a"), other = store.root.appendingPathComponent("source-b")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)
        let path = folder.appendingPathComponent("index.html").path
        try "<h1>Hello</h1>".write(toFile: path, atomically: true, encoding: .utf8)
        var p = StartRunParams.empty; p.mode = "code"; p.brief = "Fixture"; p.permission = "edit"; p.projectPath = folder.path
        p.readyAgents = ["fixture-never-launched"]; p.planner = "none"; p.fallbackPlan = [PlanStep(agent: "fixture-never-launched", role: "Fixture", instruction: "Fixture", needs: ["files"])]
        var step = Step(agent: "fixture-never-launched", role: "Fixture", instruction: "Fixture")
        step.status = "done"; step.outcome = "completed"; step.files = [ArtifactFile(path: path, change: "modified", bytes: 14)]
        var run = Run(id: "run_original", brief: "Fixture", mode: "code", status: "done", permission: "read", projectPath: folder.path, planSource: "workflow", planNote: nil, workflowTitle: nil, steps: [step], startedAt: now(), finishedAt: now(), error: nil, workingFolder: folder.path, config: p)
        let c = PreviewComment(id: "cmt_one", target: path, page: path, selector: "h1", element: "h1 Hello", note: "Change heading", screenshot: nil, viewport: "desktop", status: "open", sentInRun: nil, createdAt: now(), workingFolder: folder.path)
        var t = RelayThread(id: "thr_preview", title: "Preview", mode: "code", projectPath: folder.path, createdAt: now(), updatedAt: now(), runs: [run]); t.comments = [c]; try store.saveThread(t)
        let context = try orch.previewChangesContext(t.id, ids: [c.id])
        check(context.folder == folder.path && context.folder != other.path, "preview source folder is pinned")
        check(context.permission == "read", "recorded read-only permission remains read-only")
        rejects("read-only apply requires explicit writable access") { try PreviewChanges.requireWritable("read") }
        try PreviewChanges.requireWritable("edit"); check(true, "explicit edit access accepted")
        rejects("unknown request rejected") { _ = try orch.previewChangesContext(t.id, ids: ["missing"]) }
        rejects("duplicate request rejected") { _ = try orch.previewChangesContext(t.id, ids: [c.id, c.id]) }
        var second = c; second.id = "cmt_two"; second.target = other.appendingPathComponent("index.html").path; second.workingFolder = other.path
        try orch.addComment(t.id, second)
        rejects("mixed preview targets rejected") { _ = try orch.previewChangesContext(t.id, ids: [c.id, second.id]) }
        try orch.updateComment(t.id, c.id, note: "Updated heading")
        check(orch.thread(t.id)?.comments?.first?.note == "Updated heading", "queued note updates without duplicating request")
        try orch.deleteComment(t.id, second.id); check(orch.thread(t.id)?.comments?.count == 1, "queued request removable")
        check(PreviewChanges.confirmed(run), "completed file changes confirm applied outcome")
        for status in ["failed", "cancelled", "blocked", "needs_attention"] { run.status = status; check(!PreviewChanges.confirmed(run), "\(status) never confirms applied outcome") }
        run.status = "done"; run.steps[0].files = nil; check(!PreviewChanges.confirmed(run), "successful text without files does not mark applied")
        for status in ["failed", "cancelled", "needs_attention"] {
            var recovery = t; recovery.id = "thr_recover_\(status)"; recovery.runs[0].status = status
            recovery.comments![0].status = "applying"; recovery.comments![0].sentInRun = run.id
            let restored = orch.liveThread(recovery)
            check(restored.comments![0].status == "open", "\(status) requests recover as open after reopening")
        }
        p.threadId = t.id
        let started = try orch.start(p, previewCommentIDs: [c.id])
        let saved = store.loadThread(t.id)!
        check(saved.comments![0].status == "applying" && saved.comments![0].sentInRun == started["runId"] as? String, "run and queue reservation persist atomically")
        rejects("reserved request cannot be applied twice") { _ = try orch.previewChangesContext(t.id, ids: [c.id]) }
        rejects("applying request cannot be edited") { try orch.updateComment(t.id, c.id, note: "Duplicate") }
        rejects("applying request cannot be deleted") { try orch.deleteComment(t.id, c.id) }
        print("DONE \(count) preview lifecycle checks; no provider task ran")
    }
}
