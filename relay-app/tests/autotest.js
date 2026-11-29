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
    await until(() => document.getElementById("modal-title")?.textContent === "Connect your accounts" && accounts.length > 0, 15000);
    await snap("02-accounts");
    const claudeAccount = accounts.find(a => a.id === "claude");
    log("accounts: " + accounts.map(a => `${a.id}=${a.connected ? "connected" : a.action || "none"}${a.signedInAs ? "(" + a.signedInAs + ")" : ""}`).join(", "));
    check(!!claudeAccount && claudeAccount.connected && claudeAccount.signedInAs.includes("tester@example.com"), "accounts prompt shows Claude connected with the signed-in account");
    check(accounts.some(a => a.id === "codex") && accounts.some(a => a.id === "gemini") && accounts.some(a => a.id === "handoff:manus"), "accounts prompt lists ChatGPT, Google and Manus");
    check(!!document.querySelector(".account-row.is-connected"), "connected account rendered");
    click('.modal-actions [data-action="close-modal"]');
    await wait(300);
    check(document.getElementById("modal-backdrop").hidden, "onboarding and accounts close");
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
    check((run.extraUsage || []).some(e => e.kind === "planner" && e.usage?.inputTokens === 500), "planner usage recorded");
    check(run.steps.filter(s => s.agent === "claude").every(s => s.model === "claude-opus-5-5"), "Claude Code steps run on claude-opus-5-5");
    check(run.steps.every(s => s.usage?.outputTokens === 340), "step usage recorded");
    check(/planning/.test(document.getElementById("ai-usage").textContent) && /1,700 in|2,900 in/.test(document.getElementById("ai-usage").textContent), "usage panel counts planner and steps");
    log("usage panel: " + document.getElementById("ai-usage").textContent.replace(/\s+/g, " ").slice(0, 160));
    await wait(300);
    await snap("04-done");

    // 2. Follow-up in the same thread
    const threadId = currentThread.id;
    await startTask("Now shorten it to three bullet points.");
    check(await until(finished, 60000), "follow-up finishes");
    check(currentThread.id === threadId && currentThread.runs.length === 2, "follow-up stays in the same thread");
    const firstClaude = lastRun().steps.find(s => s.agent === "claude");
    log(`follow-up resumed=${firstClaude?.resumedSession} note=${firstClaude?.contextNote}`);
    check(!!firstClaude?.resumedSession && /Continued session/.test(firstClaude.output), "follow-up continues the Claude Code session");
    const args = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text;
    check(args.includes('"--resume"') && args.includes(firstClaude.resumedSession), "Claude Code got --resume with the saved session id");
    // Changing the access level means the old session can't be continued: a new one starts, and Relay says why.
    state.permission = "edit";
    await startTask("And add a one-line summary.");
    check(await until(finished, 60000), "follow-up with new access finishes");
    const changedStep = lastRun().steps.find(s => s.agent === "claude");
    check(!changedStep.resumedSession && /access level/.test(changedStep.contextNote || ""), "incompatible follow-up starts a new session and explains why");
    state.permission = "read";

    // 2b. A saved session that no longer exists: Relay starts a new one with the earlier result as context.
    newTask(); state.settings.planner = "none";
    await startTask("EXPIRESESSION list three apps");
    check(await until(finished, 60000), "expiring-session run finishes");
    await startTask("Follow up on that.");
    check(await until(finished, 60000), "follow-up after expired session finishes");
    const fresh = lastRun().steps[0];
    log(`expired: status=${fresh.status} note=${fresh.contextNote}`);
    check(fresh.status === "done" && !fresh.resumedSession && /new session/.test(fresh.contextNote || ""), "expired session falls back to a new session, explained");
    state.settings.planner = "auto";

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
    log(`retry: attempts=${lastRun().steps[0].attempts?.length} status=${lastRun().steps[0].status}`);
    check((lastRun().steps[0].attempts || []).length >= 1 && /isn't signed in/.test(lastRun().steps[0].attempts[0].error || ""), "retry keeps the earlier attempt");

    // 4b. Files: edits land in a folder with spaces and accents, and only real files are listed
    newTask(); state.settings.planner = "none";
    state.projectPath = "/tmp/relay-test/My Project ü"; state.permission = "edit"; renderFolder();
    await startTask("WRITEFILE make notes");
    check(await until(finished, 30000), "file-writing run finishes");
    let files = lastRun().steps[0].files || [];
    log(`files: ${files.map(f => f.change + ":" + f.path).join(", ")}`);
    const notes = files.find(f => f.path.normalize("NFC").endsWith("résumé notes.md"));
    check(!!notes && notes.change === "created" && (await relay.call("testFileInfo", { path: notes.path })).exists, "created file is listed and exists at that path");
    check(["/private/tmp/relay-test/My Project ü", "/tmp/relay-test/My Project ü"].includes(lastRun().workingFolder.normalize("NFC")), `working folder with spaces and accents is used (${lastRun().workingFolder})`);
    await wait(300);
    check(!!document.querySelector('.artifact-card [data-action="open-path"]'), "artifact card has Open / Reveal / Copy");
    await snap("06b-artifacts");
    let refused; try { await relay.call("openPath", { path: "/etc/hosts" }); } catch (e) { refused = e.message; }
    check(/only opens files inside/.test(refused || ""), "openPath refuses files outside working folders");
    state.permission = "read";
    newTask();
    await startTask("WRITEFILE make notes again");
    check(await until(finished, 30000), "read-only run finishes");
    check(!(lastRun().steps[0].files || []).length, "read-only run changes no files");
    const readArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(readArgs.includes('"dontAsk"') && readArgs.includes("Bash,Edit,MultiEdit,Write,NotebookEdit"), "read-only uses dontAsk and blocks edit tools");
    state.projectPath = ""; renderFolder(); state.settings.planner = "auto";

    // 5. Stop a running step
    newTask();
    await startTask("SLOWME write something long");
    await until(() => lastRun()?.steps[0]?.status === "running", 20000);
    await wait(1500);
    click('[data-action="stop-run"]');
    check(await until(finished, 15000), "stop ends the run");
    check(lastRun().status === "cancelled", "stopped run is marked stopped");

    // 5b. Stop also kills what the agent started, so nothing keeps changing files
    newTask(); state.settings.planner = "none";
    await startTask("SLOWCHILD start a long job");
    await until(() => lastRun()?.steps[0]?.status === "running", 20000);
    await wait(2000);
    const pid = Number((await relay.call("testFileInfo", { path: "/tmp/relay-test/child.pid" })).text);
    const ticker = lastRun().workingFolder + "/ticker.log";
    check(pid > 1 && await relay.call("testPidAlive", { pid }), "agent's child process is running");
    click('[data-action="stop-run"]');
    check(await until(finished, 15000), "stop ends the run with a child process");
    await wait(4000);
    const t1 = (await relay.call("testFileInfo", { path: ticker })).size;
    await wait(1500);
    const t2 = (await relay.call("testFileInfo", { path: ticker })).size;
    check(!(await relay.call("testPidAlive", { pid })) && t1 === t2, `child stopped and file stopped changing (${t1} → ${t2})`);
    state.settings.planner = "auto";

    // 5c. Sign-in states are honest, and a signed-out agent can't start a task
    const setAuth = async mode => { await relay.call("testWrite", { path: "/tmp/relay-test/fake-auth", text: mode }); await refreshAgents(); return agents.find(a => a.id === "claude"); };
    let c = await setAuth("signed_out");
    check(c.authState === "signed_out" && !c.ready, "signed-out Claude Code is not ready");
    let blocked; try { await relay.call("startRun", { mode: "research", brief: "should not start", permission: "read", reviewPlan: false, planner: "none", readyAgents: ["claude"], profiles: [], skillsPrompt: "", fallbackPlan: [{ agent: "claude", role: "x", instruction: "x" }] }); } catch (e) { blocked = e.message; }
    check(/isn't signed in/.test(blocked || ""), "a task with a signed-out agent doesn't start");
    c = await setAuth("malformed");
    check(c.authState === "unknown" && !c.ready, "unreadable status is unknown, not ready");
    c = await setAuth("apikey");
    check(c.ready && /API key/.test(c.authMethod || "") && !c.account, `API key sign-in is labelled as such (${c.authMethod})`);
    c = await setAuth("");
    check(c.ready && /subscription/.test(c.authMethod || ""), "subscription sign-in is labelled");
    check(c.access?.full?.enforcement === "partial" && c.access?.read?.enforcement === "enforced", "access matrix says what Claude Code enforces");

    // 5d. A run that was live when Relay quit loads as interrupted and isn't re-run
    const seeded = await relay.call("getThread", { id: "thr_seeded" });
    check(seeded.runs[0].status === "interrupted" && seeded.runs[0].steps[0].status === "interrupted", "interrupted run is labelled interrupted");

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

    // 7. Real backend features
    const info = await relay.call("appInfo");
    check(!!info.userName && info.workspaceFolder?.includes("workspace"), `appInfo from this Mac (${info.userName})`);
    const m = await relay.call("systemMetrics", {});
    check(m.memoryTotalBytes > 0 && m.diskFreeBytes > 0, "system metrics read");
    check(agents.filter(a => !a.ready && a.kind !== "builtin").every(a => a.setupAction || a.installURL), "every missing agent has a next step");
    setPage("connections"); await wait(300);
    click('[data-action="test-agent"][data-id="claude"]');
    check(await until(() => agentTests.claude && !agentTests.claude.running, 30000), "agent test finishes");
    log("claude test: " + JSON.stringify(agentTests.claude) + " dom=" + (document.querySelector(".agent-test")?.textContent || "none"));
    check(agentTests.claude.ok && /Answered in/.test(document.querySelector(".agent-test")?.textContent || ""), "agent test answers");
    await snap("07-agents");
    let bad; try { await relay.call("setupAgent", { id: "nope" }); } catch (e) { bad = e.message; }
    check(/doesn't know/.test(bad || ""), "setup rejects unknown agents");

    // 8. Any AI, and agents handing work to each other
    setPage("connections"); await wait(300);
    click("#add-any-agent"); await wait(250);
    document.getElementById("custom-name").value = "Echo agent";
    document.getElementById("custom-command").value = "/tmp/relay-test/fake-agent {prompt}";
    document.getElementById("custom-about").value = "double-checks shortlists";
    await snap("12-add-any-ai");
    click('[data-action="save-custom-agent"]');
    check(await until(() => agents.some(a => a.id === "custom:echo-agent" && a.ready), 15000), "added agent is detected and ready");
    check(routeAgents().includes("custom:echo-agent"), "added agent joins the team");
    await wait(300);
    click('[data-action="test-agent"][data-id="custom:echo-agent"]');
    check(await until(() => agentTests["custom:echo-agent"] && !agentTests["custom:echo-agent"].running, 20000) && agentTests["custom:echo-agent"].ok, "added agent answers a test");
    newTask(); state.activeWorkflow = ""; state.settings.planner = "auto"; renderRoute();
    await startTask("DELEGATEME Research habit apps, and have the echo agent double-check the shortlist.");
    check(await until(finished, 120000), "delegating run finishes");
    run = lastRun();
    const helpers = run.steps.filter(s => s.delegatedBy);
    log(`run8 status=${run.status} steps=${run.steps.map(s => `${s.agent}:${s.status}${s.delegatedBy ? "(helper)" : ""}`).join(" | ")}`);
    check(run.status === "done" && helpers.length >= 1 && helpers.every(h => h.agent === "custom:echo-agent" && h.status === "done" && /HELPER_OK/.test(h.output)), "Claude handed work to the added agent, which did it");
    check(run.steps.filter(s => !s.delegatedBy).every(s => /Helper says/.test(s.output)), "the helper's answer went back to Claude");
    check(run.steps.some(s => s.tools.some(t => /Handed (work|a task) to Echo agent/.test(t.label))), "handoff shown in activity");
    check(!!document.querySelector(".step-card.is-helper .handed-by"), "helper step shown in the thread");
    await wait(300); await snap("13-delegation");

    // 9. Pages
    setPage("workflows"); await wait(200); await snap("08-workflows");
    click('[data-action="edit-workflow"]'); await wait(300); await snap("09-builder"); closeModal();
    setPage("skills"); await wait(200); await snap("10-skills");
    setPage("settings"); renderSettings("runs"); await wait(200); await snap("11-settings");

    // 10. Threads persist
    await refreshThreads();
    check(threadList.length >= 6, `threads saved (${threadList.length})`);
    log("DONE");
  } catch (err) {
    log("SCRIPT FAILURE: " + (err && err.stack || err));
  }
  relay.call("testQuit");
})();
