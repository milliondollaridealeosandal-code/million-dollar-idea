// Drives the real Relay UI inside Relay.app. Run with tests/run-autotest.sh.
(async () => {
  const log = line => relay.call("testLog", { line: String(line) });
  const snap = name => relay.call("testSnapshot", { name });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (fn()) return true; } catch {} await wait(150); } return false; };
  const lastRun = () => currentThread && currentThread.runs[currentThread.runs.length - 1];
  const finished = () => lastRun() && ["done", "failed", "cancelled"].includes(lastRun().status);
  const click = sel => { const el = document.querySelector(sel); if (!el) throw new Error("missing " + sel); el.click(); };
  const check = (ok, label) => log(`${ok ? "PASS" : "FAIL"} ${label}`);
  const startTask = async (text) => { document.getElementById("task-prompt").value = text; click("#run-task"); await until(() => lastRun() && lastRun().brief === text, 5000); };

  try {
    await until(() => agents.length > 0, 15000);
    await wait(400);
    await snap("01-welcome");
    log("agents: " + agents.map(a => `${a.id}=${a.ready ? "ready" : a.installed ? "installed" : "missing"}`).join(", "));
    check(agents.find(a => a.id === "claude")?.ready, "Claude Code detected (stand-in)");

    document.getElementById("onboarding-name").value = "Leo";
    click('[data-action="save-onboarding"]');
    await wait(300);
    check(document.getElementById("modal-backdrop").hidden, "onboarding closes");
    await snap("02-work");

    // 1. Planned run, streamed live
    await startTask("Research habit apps for college students and compare prices.");
    await until(() => lastRun()?.steps.some(s => s.status === "running"), 20000);
    await wait(500);
    await snap("03-running");
    check(await until(finished, 60000), "planned run finishes");
    let run = lastRun();
    log(`run1 status=${run.status} planSource=${run.planSource} note=${run.planNote} steps=${run.steps.map(s => `${s.agent}:${s.role}:${s.status}:${s.output.length}`).join(" | ")}`);
    check(run.status === "done", "planned run is done");
    check(run.planSource === "planner" && run.steps.length === 2, "planner made 2 steps");
    check(run.steps.every(s => s.output.includes("result")), "every step has output");
    check(run.steps[0].tools.some(t => t.label.startsWith("Web search")), "tool activity recorded");
    check(run.steps[1].output.includes("characters of handoff context"), "step 2 got a handoff");
    check(!!document.querySelector(".step-output table"), "markdown table rendered");
    await wait(300);
    await snap("04-done");

    // 2. Follow-up in the same thread
    const threadId = currentThread.id;
    await startTask("Now shorten it to three bullet points.");
    check(await until(finished, 60000), "follow-up finishes");
    check(currentThread.id === threadId && currentThread.runs.length === 2, "follow-up stays in the same thread");

    // 3. Review the plan first
    state.settings.reviewPlan = true;
    newTask();
    await startTask("Plan a launch for a study app.");
    check(await until(() => lastRun()?.status === "awaiting_approval", 20000), "plan waits for approval");
    await wait(300);
    await snap("05-plan-review");
    document.querySelector(".plan-role").value = "Edited role";
    click('[data-action="approve-plan"]');
    check(await until(finished, 60000), "approved plan runs");
    check(lastRun().steps[0].role === "Edited role" && lastRun().status === "done", "plan edits are used");
    state.settings.reviewPlan = false;

    // 4. A failing agent shows a clear error, and retry works
    newTask();
    state.settings.planner = "none";
    await startTask("FAILME please");
    check(await until(finished, 30000), "failing run finishes");
    run = lastRun();
    log(`run4 status=${run.status} error=${run.steps[0].error}`);
    check(run.status === "failed" && /isn't signed in/.test(run.steps[0].error || ""), "sign-in error is explained");
    await wait(300);
    await snap("06-failed");
    click('[data-action="retry-step"]');
    check(await until(() => lastRun().status === "running" || lastRun().steps[0].status === "running", 5000) || finished(), "retry starts");
    await until(finished, 30000);

    // 5. Stop a running step
    newTask();
    await startTask("SLOWME write something long");
    await until(() => lastRun()?.steps[0]?.status === "running", 20000);
    await wait(1500);
    click('[data-action="stop-run"]');
    check(await until(finished, 15000), "stop ends the run");
    check(lastRun().status === "cancelled", "stopped run is marked stopped");

    // 6. Workflow
    newTask();
    state.settings.planner = "auto";
    state.activeWorkflow = "research-brief";
    renderRoute();
    await startTask("Research the Indian edtech market in 2026.");
    check(await until(finished, 60000), "workflow run finishes");
    run = lastRun();
    check(run.planSource === "workflow" && run.steps.length === 3 && run.workflowTitle === "Research → brief", "workflow steps used");
    log(`run6 steps=${run.steps.map(s => `${s.agent}:${s.role}:${s.status}`).join(" | ")}`);
    state.activeWorkflow = "";

    // 7. Pages
    setPage("connections"); await wait(400); await snap("07-agents");
    setPage("workflows"); await wait(200); await snap("08-workflows");
    click('[data-action="edit-workflow"]'); await wait(300); await snap("09-builder"); closeModal();
    setPage("skills"); await wait(200); await snap("10-skills");
    setPage("settings"); renderSettings("runs"); await wait(200); await snap("11-settings");

    // 8. Threads persist
    await refreshThreads();
    check(threadList.length >= 5, `threads saved (${threadList.length})`);
    log("DONE");
  } catch (err) {
    log("SCRIPT FAILURE: " + (err && err.stack || err));
  }
  relay.call("testQuit");
})();
