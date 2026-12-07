// Drives the real Relay UI inside Relay.app. Run with tests/run-autotest.sh.
(async () => {
  const log = line => relay.call("testLog", { line: String(line) });
  const snap = name => relay.call("testSnapshot", { name });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (fn()) return true; } catch {} await wait(150); } return false; };
  const lastRun = () => currentThread && currentThread.runs[currentThread.runs.length - 1];
  const finished = () => lastRun() && ["done", "failed", "cancelled", "blocked", "needs_attention", "interrupted"].includes(lastRun().status);
  const startRaw = params => relay.call("startRun", Object.assign({ mode: "research", permission: "read", reviewPlan: false, planner: "none", readyAgents: ["claude"], profiles: [], skillsPrompt: "", fallbackPlan: [], unrestrictedGrants: ["custom:echo-agent"] }, params));
  const reload = async () => { currentThread = await relay.call("getThread", { id: currentThread.id }); renderThread(); };
  const click = sel => { const el = document.querySelector(sel); if (!el) throw new Error("missing " + sel); el.click(); };
  let passed = 0, failed = 0;
  const check = (ok, label) => { ok ? passed++ : failed++; return log(`${ok ? "PASS" : "FAIL"} ${label}`); };
  const startTask = async (text) => { document.getElementById("task-prompt").value = text; click("#run-task"); await until(() => lastRun() && lastRun().brief === text, 5000); };

  try {
    // Runner self-check: RELAY_TEST_INJECT makes the suite fail on purpose, to prove the runner notices.
    const inject = await relay.call("testInject");
    if (inject === "fail") { check(false, "deliberate failure"); log(`SUITE COMPLETE passed=${passed} failed=${failed}`); return relay.call("testQuit"); }
    if (inject === "crash") return relay.call("testCrash");
    if (inject === "nodone") return relay.call("testQuit");
    if (inject === "hang") return;
    await until(() => agents.length > 0, 15000);
    await wait(400);
    await snap("01-welcome");
    log("agents: " + agents.map(a => `${a.id}=${a.ready ? "ready" : a.installed ? "installed" : "missing"}`).join(", "));
    check(agents.find(a => a.id === "claude")?.ready, "Claude Code detected (stand-in)");

    check(state.settings.tokenSaver !== false, "Token saver is on by default");
    state.settings.tokenSaver = false;   // the planning tests below need the planner; Token saver is tested on its own in section 17
    document.getElementById("onboarding-name").value = "Leo";
    click('[data-action="save-onboarding"]');
    await until(() => document.getElementById("modal-title")?.textContent === "Connect your accounts" && accounts.length > 0, 15000);
    await snap("02-accounts");
    const claudeAccount = accounts.find(a => a.id === "claude");
    log("accounts: " + accounts.map(a => `${a.id}=${a.connected ? "connected" : a.action || "none"}${a.signedInAs ? "(" + a.signedInAs + ")" : ""}`).join(", "));
    check(!!claudeAccount && claudeAccount.connected && claudeAccount.signedInAs.includes("tester@example.com"), "accounts prompt shows Claude connected with the signed-in account");
    check(accounts.some(a => a.id === "codex") && accounts.some(a => a.id === "gemini") && accounts.some(a => a.id === "manus"), "accounts prompt lists ChatGPT, Google and Manus");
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

    // 5b2. An agent whose API never answers fails with an explanation instead of hanging
    newTask(); state.settings.planner = "none";
    await startTask("STALLME hello");
    check(await until(finished, 30000), "a silent agent is stopped instead of hanging");
    log(`stall: ${lastRun().steps[0].error}`);
    check(/no reply from/.test(lastRun().steps[0].error || ""), "the stall is explained");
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
    // Claude Code pointed at a gateway that isn't running (this Mac's real problem): needs attention, not ready.
    await relay.call("testWrite", { path: "/tmp/relay-test/claude-settings.json", text: JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9/v1", ANTHROPIC_AUTH_TOKEN: "not-read" } }) });
    await refreshAgents(); c = agents.find(a => a.id === "claude");
    log(`gateway: state=${c.authState} detail=${c.detail}`);
    check(c.authState === "needs_attention" && !c.ready && /127\.0\.0\.1:9/.test(c.detail) && /isn't|nothing is answering/.test(c.detail), "dead gateway in Claude Code settings is reported, not ready");
    await relay.call("testWrite", { path: "/tmp/relay-test/claude-settings.json", text: "{}" });
    c = (await refreshAgents(), agents.find(a => a.id === "claude"));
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
    document.getElementById("custom-ack").checked = true;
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

    // 11. Audit regressions (Relay-Full-Audit, 29 Nov 2026)
    // R02: a runner stopped before launch never starts its child
    const pre = await relay.call("testPrecancel");
    check(!pre.launched && pre.cancelledError, "R02 stop before launch: no child started");
    // R09: no pipe deadlock, timeouts armed at launch, grandchildren can't hold Relay up
    const pipes = await relay.call("testPipes");
    log("R09 " + JSON.stringify(pipes));
    check(pipes.both.status === 0 && pipes.both.last === "1048576" && pipes.both.seconds < 10, "R09 1 MiB each way completes");
    check(pipes.noRead.timedOut && pipes.noRead.seconds < 5, "R09 child that never reads stdin is stopped by its 1 s timeout");
    check(pipes.holder.last === "hi" && pipes.holder.seconds < 6, "R09 a grandchild holding the output pipe doesn't hang the step");

    // R01 + capability: a finished turn with a failed tool and no files is Blocked, and later steps don't run
    newTask();
    await refreshAgents();
    check(agents.some(a => a.id === "codex" && a.ready), "stand-in Codex is connected");
    let r = await startRaw({ brief: "CODEXTOOLFAIL build the site", permission: "edit", readyAgents: ["codex", "claude"],
      fallbackPlan: [{ agent: "codex", role: "Builder", instruction: "CODEXTOOLFAIL build index.html", needs: ["files", "commands"] }, { agent: "claude", role: "Reviewer", instruction: "Review the site files", needs: ["files"] }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000), "R01 blocked run finishes");
    run = lastRun();
    log(`R01 status=${run.status} steps=${run.steps.map(x => `${x.agent}:${x.status}:${x.outcome}:${x.outcomeReason || x.error || ""}`).join(" | ")}`);
    check(run.status === "blocked" && run.steps[0].outcome === "blocked" && /code-mode-host/.test(run.steps[0].outcomeReason || ""), "R01 failed tool + no files = Blocked, with the reason");
    check(run.steps[1].status === "skipped" && /blocked/.test(run.steps[1].error || ""), "R01 the dependent review step didn't run");
    check(run.steps[0].tools.some(t => t.kind === "error"), "R01 the failed command shows as an error");
    // A claimed file that isn't on disk is Needs attention, not Done
    r = await startRaw({ brief: "CLAIMFILE write a report", permission: "edit", fallbackPlan: [{ agent: "claude", role: "Writer", instruction: "CLAIMFILE write report", needs: ["files"] }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000), "R01 claimed-file run finishes");
    log(`R01b status=${lastRun().status} reason=${lastRun().steps[0].outcomeReason}`);
    check(lastRun().status === "needs_attention" && /ghost-report\.md/.test(lastRun().steps[0].outcomeReason || "") && !/RELAY_OUTCOME/.test(lastRun().steps[0].output), "R01 claimed but missing file = Needs attention; outcome line hidden");

    // R07: explicit provider errors stay failures even with partial text (Codex, Gemini, generic CLI)
    r = await startRaw({ brief: "CODEXFAIL", readyAgents: ["codex"], fallbackPlan: [{ agent: "codex", role: "x", instruction: "CODEXFAIL" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().status === "failed" && /stream disconnected/.test(lastRun().steps[0].error || "") && /Partial answer/.test(lastRun().steps[0].output), "R07 Codex turn.failed + partial text = Failed, partial kept");
    agentTests.gemini = undefined;
    await relay.call("testAgent", { id: "gemini" }); await refreshAgents();
    check(agents.find(a => a.id === "gemini")?.ready, "R19 Gemini is connected only after a successful Test connection");
    r = await startRaw({ brief: "GEMFAIL", readyAgents: ["gemini"], fallbackPlan: [{ agent: "gemini", role: "x", instruction: "GEMFAIL" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().status === "failed" && /quota exceeded/.test(lastRun().steps[0].error || "") && /Partial Gemini/.test(lastRun().steps[0].output), "R07 Gemini error + partial text = Failed, partial kept");
    let ungranted; try { await startRaw({ brief: "no grant", readyAgents: ["custom:echo-agent"], unrestrictedGrants: [], fallbackPlan: [{ agent: "custom:echo-agent", role: "x", instruction: "y" }] }); } catch (e) { ungranted = e.message; }
    check(/can't limit what Echo agent does/.test(ungranted || ""), "custom CLI agents need an explicit grant before they run");
    r = await startRaw({ brief: "GENFAIL", readyAgents: ["custom:echo-agent"], fallbackPlan: [{ agent: "custom:echo-agent", role: "x", instruction: "GENFAIL" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().status === "failed" && /exit code 3|stopped/.test(lastRun().steps[0].error || "") && /HELPER_OK/.test(lastRun().steps[0].output), "R07 generic CLI non-zero exit = Failed, output kept");

    // R03: one writer per folder — for Start, for Retry, for different spellings and for subfolders
    const oldFail = await startRaw({ brief: "FAILME writable in B", permission: "edit", projectPath: "/tmp/relay-test/Project B", fallbackPlan: [{ agent: "claude", role: "x", instruction: "FAILME" }] });
    await until(async () => false, 1);
    for (let k = 0; k < 100 && (await relay.call("getThread", { id: oldFail.threadId })).runs[0].status !== "failed"; k++) await wait(150);
    const writer = await startRaw({ brief: "SLOWME long write", permission: "edit", projectPath: "/tmp/relay-test/Project B", fallbackPlan: [{ agent: "claude", role: "x", instruction: "SLOWME" }] });
    await wait(1000);
    let conflict; try { await startRaw({ brief: "second writer", permission: "edit", projectPath: "/tmp/relay-test/Project B/../Project B", fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] }); } catch (e) { conflict = e.message; }
    check(/Another task is working/.test(conflict || ""), "R03 a second writer in the same folder (different spelling) is refused");
    await relay.call("testWrite", { path: "/tmp/relay-test/sub-marker", text: "x" });
    conflict = undefined; try { await startRaw({ brief: "parent writer", permission: "edit", projectPath: "/tmp/relay-test", fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] }); } catch (e) { conflict = e.message; }
    check(/Another task is working/.test(conflict || ""), "R03 a writer in a parent folder of a busy folder is refused");
    let retryErr; try { await relay.call("retryStep", { threadId: oldFail.threadId, runId: oldFail.runId, index: 0 }); } catch (e) { retryErr = e.message; }
    check(/Another task is working/.test(retryErr || ""), "R03 retrying an old writer in the busy folder is refused");
    await relay.call("stopRun", { runId: writer.runId });
    for (let k = 0; k < 100 && ["planning", "running"].includes((await relay.call("getThread", { id: writer.threadId })).runs[0].status); k++) await wait(150);
    let retryOk = true; try { await relay.call("retryStep", { threadId: oldFail.threadId, runId: oldFail.runId, index: 0 }); } catch (e) { retryOk = e.message; }
    check(retryOk === true, `R03 retry works once the folder is free (${retryOk})`);
    for (let k = 0; k < 100 && ["planning", "running"].includes((await relay.call("getThread", { id: oldFail.threadId })).runs[0].status); k++) await wait(150);

    // R13: a delegated task longer than 4,000 characters reaches the helper whole
    r = await startRaw({ brief: "DELEGATEME LONGTASK", readyAgents: ["claude", "custom:echo-agent"], fallbackPlan: [{ agent: "claude", role: "Lead", instruction: "DELEGATEME LONGTASK" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    await until(finished, 60000);
    const longHelper = lastRun().steps.find(x => x.delegatedBy);
    check(!!longHelper && longHelper.instruction.length > 5000 && longHelper.instruction.includes("SENTINEL_AFTER_4000") && /SENTINEL_SEEN/.test(longHelper.output), `R13 the whole delegated task reached the helper (${longHelper?.instruction.length} chars)`);

    // R12: negative and out-of-range indexes are ordinary errors
    let neg; try { await relay.call("skipStep", { threadId: writer.threadId, runId: writer.runId, index: -1 }); } catch (e) { neg = e.message; }
    let big; try { await relay.call("retryStep", { threadId: writer.threadId, runId: writer.runId, index: 99 }); } catch (e) { big = e.message; }
    check(/no longer exists/.test(neg || "") && /no longer exists|still going/.test(big || ""), "R12 index -1 / 99 return errors, Relay keeps running");

    // R06: a task that can't be saved doesn't start
    await relay.call("testBreakStorage");
    let unsavable; try { await startRaw({ brief: "should not start", fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] }); } catch (e) { unsavable = e.message; }
    const health = await relay.call("storageHealth");
    await relay.call("testFixStorage");
    check(/didn't start/.test(unsavable || "") && health.ok === false, "R06 save failure refuses Start and storage health says why");

    // R11: an edited plan can only use the run's team, and is re-checked
    r = await startRaw({ brief: "review me", reviewPlan: true, fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    await until(() => lastRun()?.status === "awaiting_approval", 15000);
    let outsider; try { await relay.call("approvePlan", { runId: r.runId, steps: [{ agent: "codex", role: "x", instruction: "y" }] }); } catch (e) { outsider = e.message; }
    let empty; try { await relay.call("approvePlan", { runId: r.runId, steps: [{ agent: "claude", role: "x", instruction: "   " }] }); } catch (e) { empty = e.message; }
    check(/isn't in this task's team/.test(outsider || "") && /needs an instruction/.test(empty || ""), "R11 edited plans are validated");
    check([...document.querySelectorAll(".plan-agent option")].every(o => o.value === "claude"), "R11 plan editor offers only the run's team");
    // R15: approving with focus inside the editor removes the editor at once
    document.querySelector(".plan-instruction").focus();
    click('[data-action="approve-plan"]');
    check(await until(() => !document.querySelector(".plan-editor"), 3000), "R15 approved plan editor disappears even with focus inside it");
    await until(finished, 30000);

    // R04: a private-workspace task never inherits another task's folder
    const a = await startRaw({ brief: "in A", projectPath: "/tmp/relay-test/Project B", fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] });
    await until(async () => false, 1);
    currentThread = await relay.call("getThread", { id: a.threadId }); renderThread(); await until(finished, 30000);
    const b = await startRaw({ brief: "in B", fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] });
    currentThread = await relay.call("getThread", { id: b.threadId }); renderThread(); await until(finished, 30000);
    await openThread(a.threadId); await openThread(b.threadId);
    check(nextFolder() === "", "R04 opening a private task after a custom-folder task clears the folder");
    state.settings.planner = "none";
    await startTask("follow-up in B");
    await until(finished, 30000);
    check(lastRun().projectPath == null && /workspace\/thr_/.test(lastRun().workingFolder), `R04 follow-up runs in B's workspace (${lastRun().workingFolder})`);

    // Restart: by now the interrupted seeded run must never have been sent to an agent (only the user's Retry below may).
    const prompts = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text || "";
    check(prompts.length > 0 && !prompts.includes("SEEDEDBRIEF"), `interrupted run was not re-run on its own (${prompts.split("\n").length - 1} prompts checked)`);
    // R10: an interrupted first step can be retried from the UI
    await openThread("thr_seeded"); await wait(200);
    check(!!document.querySelector('[data-action="retry-step"]'), "R10 interrupted step has a Retry button");
    click('[data-action="retry-step"]');
    const r10 = await until(() => ["done"].includes(currentThread.runs[0].status), 30000);
    log(`R10 status=${currentThread.runs[0].status} step=${currentThread.runs[0].steps[0].status} ${currentThread.runs[0].steps[0].error || ""}`);
    check(r10, "R10 retrying the interrupted run completes");

    // R14: text streamed while another task is on screen isn't lost
    newTask();
    r = await startRaw({ brief: "SLOWME stream", fallbackPlan: [{ agent: "claude", role: "x", instruction: "SLOWME" }] });
    await wait(3000);
    const bgStep = (await relay.call("getThread", { id: r.threadId })).runs[0].steps[0];
    const seenAway = (live[bgStep.id] || "").length;
    await openThread(r.threadId);
    await wait(2500);
    check(seenAway > 0 && (live[bgStep.id] || "").length > seenAway && !/undefined/.test(live[bgStep.id]), `R14 background stream kept (${seenAway} chars while away)`);
    await relay.call("stopRun", { runId: r.runId }); await until(finished, 15000);

    // R20: Enter during a start in flight creates exactly one run
    newTask();
    const before = (await relay.call("listThreads")).length;
    document.getElementById("task-prompt").value = "double enter";
    const enter = () => document.getElementById("task-prompt").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    enter(); enter(); enter();
    await until(finished, 30000); await wait(500);
    check((await relay.call("listThreads")).length === before + 1, "R20 repeated Enter starts one task");

    // R16: an unavailable planner choice survives saving another setting
    state.settings.planner = "gone-agent"; setPage("settings"); renderSettings("runs"); await wait(100);
    document.getElementById("step-timeout").value = "31"; click('[data-action="save-run-settings"]');
    check(state.settings.planner === "gone-agent" && state.settings.stepTimeoutMin === 31, "R16 unavailable planner isn't silently replaced");
    state.settings.planner = "auto"; state.settings.stepTimeoutMin = 30;

    // R17: Tab stays in dialogs and focus returns to the opener
    setPage("connections"); await wait(200);
    const opener = document.getElementById("add-any-agent"); opener.focus(); opener.click(); await wait(200);
    const items = modalFocusables(); items[items.length - 1].focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    const wrapped = document.activeElement === items[0];
    const inert = document.querySelector(".app-shell").hasAttribute("inert");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    check(wrapped && inert && document.activeElement === opener && !document.querySelector(".app-shell").hasAttribute("inert"), "R17 focus trapped, background inert, focus restored");

    // R18: link destinations are never rewritten by formatting
    const html = md.render("See https://example.com/**hello** and [a](https://x.com/_y_/~~z~~)");
    check(html.includes('href="https://example.com/**hello**"') && html.includes('href="https://x.com/_y_/~~z~~"'), "R18 link hrefs are exact");

    // Usage: a resumed Claude session's running total is counted once
    newTask(); state.settings.planner = "none";
    await startTask("cost one"); await until(finished, 30000);
    await startTask("cost two"); await until(finished, 30000);
    const c1 = currentThread.runs[0].steps[0], c2 = currentThread.runs[1].steps[0];
    log(`usage: ${c1.costUsd} then ${c2.costUsd} (reported ${c2.reportedCostUsd}) resumed=${c2.resumedSession}`);
    check(Math.abs(c1.costUsd - 0.0123) < 1e-9 && Math.abs(c2.costUsd - 0.0177) < 1e-9 && c2.reportedCostUsd === 0.03, "usage: resumed session total counted once (0.0123 + 0.0177 = 0.03)");
    state.settings.planner = "auto";

    // 12. Preview a website a task built, comment on it, send the comments as changes
    newTask(); state.settings.planner = "none"; state.permission = "read";
    await startTask("Build a one-page site");
    await until(finished, 30000);
    const siteThread = currentThread.id, siteFolder = lastRun().workingFolder;
    await relay.call("testWrite", { path: siteFolder + "/index.html", text: '<!doctype html><html><head><title>Test site</title></head><body><h1 id="title">Hello</h1><p class="lead">Old text</p></body></html>' });
    await loadPreviewTargets(siteThread);
    check((previewTargets[siteThread] || []).some(t => t.name === "index.html"), "preview finds the task's index.html");
    await wait(200);
    click("#preview-button");
    check(await until(() => true, 1) && (await (async () => { for (let k = 0; k < 40; k++) { const st = await relay.call("testPreviewState", { threadId: siteThread }); if (st.open && st.title === "Test site") return true; await wait(250); } return false; })()), "preview window opens the page");
    const pst = await relay.call("testPreviewState", { threadId: siteThread });
    check(pst.pageCanPost === false, "the previewed page's own scripts can't reach the comment channel");
    let outside; try { await relay.call("openPreview", { threadId: siteThread, path: "/etc/hosts" }); } catch (e) { outside = e.message; }
    let remote; try { await relay.call("openPreview", { threadId: siteThread, url: "https://example.com" }); } catch (e) { remote = e.message; }
    check(/can preview .html|only previews/.test(outside || "") && /local address/.test(remote || ""), "preview refuses files outside the task and non-local addresses");
    await relay.call("testPreviewComment", { threadId: siteThread, commentMode: true, selector: "#title", note: "Make the heading say Welcome" });
    check(await until(() => (currentThread.comments || []).length === 1, 8000), "comment from the preview lands on the task");
    const cm = currentThread.comments[0];
    log(`comment: ${JSON.stringify({ selector: cm.selector, element: cm.element, page: cm.page, shot: !!cm.screenshot })}`);
    check(cm.selector === "#title" && /Hello/.test(cm.element) && cm.screenshot && (await relay.call("testFileInfo", { path: cm.screenshot })).exists, "comment has selector, element text and a screenshot");
    await wait(200);
    check(!!document.querySelector("#comments-panel .comment-row") && !!document.querySelector('[data-action="send-comments"]'), "comments panel shows the open comment");
    let badAttach; try { await startRaw({ brief: "x", attachments: ["/etc/hosts"], fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] }); } catch (e) { badAttach = e.message; }
    check(/only attaches its own preview screenshots/.test(badAttach || ""), "runs can only attach Relay's own screenshots");
    document.getElementById("change-agent").value = "claude";
    const reloadsBefore = pst.reloads;
    const beforeReadOnly = currentThread.runs.length;
    click('[data-action="send-comments"]'); await wait(250);
    check(currentThread.runs.length === beforeReadOnly && currentThread.comments[0].status === "open", "preview changes never silently escalate read-only access");
    document.getElementById("change-permission").value = "edit";
    click('[data-action="send-comments"]');
    check(await until(() => currentThread.runs.length === 2 && finished(), 30000), "the change run finishes");
    const changeRun = lastRun();
    check(/Make the heading say Welcome/.test(changeRun.brief) && /#title/.test(changeRun.brief) && changeRun.permission === "edit" && changeRun.steps[0].agent === "claude", "the change request carries the comment, its selector, and edit access");
    const lastArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(lastArgs.includes('"--add-dir"') && lastArgs.includes("/previews/"), "Claude Code can open the screenshot (--add-dir)");
    const pageNow = (await relay.call("testFileInfo", { path: siteFolder + "/index.html" })).text;
    check(/>Welcome</.test(pageNow) && changeRun.status === "done" && changeRun.steps[0].outcome === "completed", "the agent really changed the page, and the change is confirmed");
    check(await until(() => currentThread.comments?.[0]?.status === "sent", 5000) && currentThread.comments[0].sentInRun === changeRun.id, "comment marked sent with its run (only after a confirmed change)");
    check(await (async () => { for (let k = 0; k < 20; k++) { if ((await relay.call("testPreviewState", { threadId: siteThread })).reloads > reloadsBefore) return true; await wait(250); } return false; })(), "the preview reloads when the change run finishes");
    await snap("14-preview-comments");
    await relay.call("testClosePreviews");
    state.settings.planner = "auto";

    // 14. Desktop apps connected through accounts
    await refreshAgents();
    let manus = agents.find(a => a.id === "manus");
    check(manus && !manus.ready && manus.authState === "signed_out" && manus.setupAction === "connect", "Manus starts disconnected, with a Connect action");
    let badKey; try { await relay.call("connectManus", { apiKey: "wrong-key-000000000000" }); } catch (e) { badKey = e.message; }
    check(/didn't accept the API key/.test(badKey || ""), "a wrong Manus key is refused by Manus");
    setPage("connections"); await wait(200);
    click('[data-action="setup-agent"][data-id="manus"]'); await wait(200);
    check(document.getElementById("modal-title")?.textContent === "Connect Manus" && document.getElementById("manus-key").type === "password", "Connect Manus form opens with a hidden key field");
    document.getElementById("manus-key").value = "test-manus-key-1234567890";
    click('[data-action="connect-manus"]');
    check(await until(() => agents.find(a => a.id === "manus")?.ready, 10000), "Manus connects with a valid key");
    manus = agents.find(a => a.id === "manus");
    check(manus.account === "tester@manus.example" && /Keychain/.test(manus.authMethod) && /credits/.test(manus.authMethod), "Manus card shows the account and that it uses Manus credits");
    const kc = (await relay.call("testFileInfo", { path: "/tmp/relay-test/keychain.json" })).text;
    const stateFile = (await relay.call("testFileInfo", { path: "/tmp/relay-test/data/state.json" })).text;
    const connFile = (await relay.call("testFileInfo", { path: "/tmp/relay-test/data/connections.json" })).text;
    check(kc.includes("test-manus-key-1234567890") && !stateFile.includes("test-manus-key") && !connFile.includes("test-manus-key"), "the key is only in the (test) Keychain, never in Relay's files");
    const testedManus = await relay.call("testAgent", { id: "manus" });
    const manusLog1 = (await relay.call("testFileInfo", { path: "/tmp/relay-test/manus.log" })).text;
    check(testedManus.ok && !/task\.create/.test(manusLog1), "Manus Test connection checks the key without starting a task");
    r = await startRaw({ brief: "Research coffee shops", readyAgents: ["manus"], fallbackPlan: [{ agent: "manus", role: "Researcher", instruction: "Research coffee shops" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().status === "done" && /Manus result/.test(lastRun().steps[0].output) && /brief\.pdf/.test(lastRun().steps[0].output), "a Manus step runs through the API and brings back its answer and files");
    r = await startRaw({ brief: "MANUSWAIT research", readyAgents: ["manus"], fallbackPlan: [{ agent: "manus", role: "x", instruction: "MANUSWAIT" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().status === "failed" && /waiting for you: Which country/.test(lastRun().steps[0].error || ""), "when Manus asks a question, Relay shows it instead of answering for you");
    r = await startRaw({ brief: "MANUSSLOW long", readyAgents: ["manus"], fallbackPlan: [{ agent: "manus", role: "x", instruction: "MANUSSLOW" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    await until(() => lastRun()?.steps[0]?.status === "running", 10000); await wait(800);
    await relay.call("stopRun", { runId: r.runId });
    await until(finished, 15000); await wait(800);
    check(/POST \/v2\/task\.stop/.test((await relay.call("testFileInfo", { path: "/tmp/relay-test/manus.log" })).text), "Stop also stops the task in Manus");
    // ChatGPT app → Codex on the same account
    await refreshAgents();
    const chatgpt = agents.find(a => a.id === "handoff:chatgpt");
    check(chatgpt?.runsVia === "codex" && chatgpt.runsViaReady && /ChatGPT account/.test(chatgpt.runsViaNote), "ChatGPT app card offers to run through Codex on the ChatGPT account");
    r = await startRaw({ brief: "app via codex", readyAgents: ["handoff:chatgpt"], handoffVia: { "handoff:chatgpt": "codex" }, fallbackPlan: [{ agent: "handoff:chatgpt", role: "Writer", instruction: "write" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    check(await until(finished, 30000) && lastRun().steps[0].ranAs === "codex" && lastRun().steps[0].status === "done" && /Codex result/.test(lastRun().steps[0].output), "a ChatGPT-app step ran automatically with Codex");
    check(lastRun().steps[0].tools.some(t => /ChatGPT account/.test(t.label)), "the step says it ran on the ChatGPT account through Codex");
    let wrongVia; try { await startRaw({ brief: "x", readyAgents: ["handoff:chatgpt"], handoffVia: { "handoff:chatgpt": "claude" }, fallbackPlan: [{ agent: "handoff:chatgpt", role: "x", instruction: "y" }] }); } catch (e) { wrongVia = e.message; }
    check(/can't run through/.test(wrongVia || ""), "an app can only run through the agent that shares its account");
    // Cardboard → its own agent tools (cb mcp), driven by Claude Code
    const cardboard = agents.find(a => a.id === "handoff:cardboard");
    check(cardboard?.runsViaReady && /Cardboard's own tools/.test(cardboard.runsViaNote), "Cardboard card offers to run through its own agent tools");
    let readCb; try { await startRaw({ brief: "x", readyAgents: ["handoff:cardboard"], handoffVia: { "handoff:cardboard": "claude" }, fallbackPlan: [{ agent: "handoff:cardboard", role: "x", instruction: "y" }] }); } catch (e) { readCb = e.message; }
    check(/needs Edit files/.test(readCb || ""), "Cardboard edits need edit access");
    r = await startRaw({ brief: "cut the intro", permission: "edit", readyAgents: ["handoff:cardboard"], handoffVia: { "handoff:cardboard": "claude" }, fallbackPlan: [{ agent: "handoff:cardboard", role: "Editor", instruction: "cut the intro" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    await until(finished, 30000);
    const cbArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(lastRun().steps[0].ranAs === "claude" && cbArgs.includes("fake-cb") && cbArgs.includes("mcp__cardboard") && /credits/.test(cbArgs), "Cardboard step runs Claude Code with Cardboard's MCP tools and the no-credits rule");
    // Card switch: automatic can be turned off
    setPage("connections"); await wait(200);
    check(!!document.querySelector('[data-action="toggle-handoff-auto"][data-id="handoff:chatgpt"]') && handoffVia(["handoff:chatgpt"])["handoff:chatgpt"] === "codex", "ChatGPT card shows Automatic, on by default");
    click('[data-action="toggle-handoff-auto"][data-id="handoff:chatgpt"]');
    check(!handoffVia(["handoff:chatgpt"])["handoff:chatgpt"], "switching it off goes back to copy and paste");
    state.handoffAuto = {};
    await snap("16-connected-apps");
    await relay.call("disconnectManus"); await refreshAgents();
    check(!agents.find(a => a.id === "manus").ready && !(await relay.call("testFileInfo", { path: "/tmp/relay-test/keychain.json" })).text.includes("test-manus-key"), "Disconnect removes the key from the Keychain");

    // 15. Voice mode (fake microphone: speech arrives through testVoiceEvent)
    newTask(); setPage("work"); await wait(200);
    const vSpeakable = await relay.call("testSpeakable", { text: "## Done\n\nI **updated** [the page](https://x.com/a). ```code```" });
    check(!/[#*`\[]/.test(vSpeakable) && /updated the page/.test(vSpeakable) && !/https/.test(vSpeakable), `spoken replies drop Markdown and links (${vSpeakable})`);
    click("#open-voice"); await wait(400);
    const vDialog = document.getElementById("voice-mode");
    check(!!vDialog?.open && !!vDialog.querySelector(".voice-orb"), "the mic button opens voice mode with the orb");
    const vBox = vDialog.getBoundingClientRect();
    log(`voice box: ${Math.round(vBox.left)},${Math.round(vBox.top)} ${Math.round(vBox.width)}×${Math.round(vBox.height)} of ${innerWidth}×${innerHeight}`);
    check(vBox.width * vBox.height < innerWidth * innerHeight * 0.25 && vBox.left < innerWidth * 0.3 && vBox.bottom > innerHeight * 0.6, "voice sits small in the bottom-left; Relay stays visible");
    const pitches = (await Promise.all([110, 200, 330].map(hz => relay.call("testPitch", { hz })))).map(r => r.hz);
    log("pitch detector: " + pitches.map(x => x.toFixed(1)).join(", "));
    check(pitches.every((x, k) => Math.abs(x - [110, 200, 330][k]) < [110, 200, 330][k] * 0.05), "the pitch detector hears 110, 200 and 330 Hz tones correctly");
    const vOptions = [...vDialog.querySelectorAll("select option")].map(o => o.value);
    log("voice agents: " + vOptions.join(","));
    check(vOptions.includes("auto") && vOptions.includes("claude") && vOptions.includes("codex"), "the agent option lists Auto and the ready agents");
    const vSelect = vDialog.querySelector("select"); vSelect.value = "claude"; vSelect.dispatchEvent(new Event("change", { bubbles: true }));
    check(await until(() => vDialog.dataset.phase === "listening", 5000), "voice mode starts listening as soon as it opens");
    vDialog.querySelector(".voice-orb").click();
    check(await until(() => vDialog.dataset.phase === "idle", 5000), "tapping the orb stops listening");
    vDialog.querySelector(".voice-orb").click();
    check(await until(() => vDialog.dataset.phase === "listening", 5000), "tapping it again listens again");
    await wait(300);
    const vStyle = () => getComputedStyle(vDialog);
    for (const [lvl, hz] of [[0.3, 0], [0.8, 0], [0.8, 0]]) await relay.call("testVoiceEvent", { event: "level", level: lvl });
    await wait(300);
    const lowPitch = parseFloat(vDialog.style.getPropertyValue("--voice-pitch") || vStyle().getPropertyValue("--voice-pitch")) || 0;
    window.relay._emit({ type: "voice", event: "level", level: 0.8, pitch: 330, pitchLevel: 0.88, source: "user" });
    for (let k = 0; k < 6; k++) { await wait(60); window.relay._emit({ type: "voice", event: "level", level: 0.8, pitch: 330, pitchLevel: 0.88, source: "user" }); }
    await wait(300);
    const highPitch = parseFloat(vDialog.style.getPropertyValue("--voice-pitch") || vStyle().getPropertyValue("--voice-pitch")) || 0;
    const loud = parseFloat(vDialog.style.getPropertyValue("--voice-level") || vStyle().getPropertyValue("--voice-level")) || 0;
    log(`orb follows voice: pitch ${lowPitch.toFixed(2)} → ${highPitch.toFixed(2)}, level ${loud.toFixed(2)}`);
    check(highPitch > lowPitch + 0.3 && loud > 0.4, "the orb follows the voice's pitch and loudness");
    await relay.call("testVoiceEvent", { event: "partial", text: "Summarize the launch" });
    await wait(150);
    check(/Summarize the launch/.test(vDialog.querySelector(".voice-user").textContent), "partial speech shows as it's spoken");
    await snap("17-voice-listening");
    const vThreadsBefore = (await relay.call("listThreads")).length;
    await relay.call("testVoiceEvent", { event: "final", text: "Summarize the launch plan" });
    check(await until(() => currentThread && lastRun()?.brief === "Summarize the launch plan", 8000), "the final transcript becomes a task");
    check(lastRun().config.readyAgents.length === 1 && lastRun().config.readyAgents[0] === "claude", "it goes to the chosen agent (Claude Code)");
    check(await until(finished, 30000), "the voice task finishes");
    const vLog = await (async () => { for (let k = 0; k < 30; k++) { const t = (await relay.call("testFileInfo", { path: "/tmp/relay-test/log.txt" })).text; if (/VOICE SPEAK:/.test(t)) return t; await wait(200); } return ""; })();
    check(/VOICE SPEAK: .*result/.test(vLog), "the answer is read aloud");
    check(state.voiceAgent === "claude", "the agent choice is remembered");
    await snap("18b-voice-speaking");
    await wait(600); await snap("18-voice-answer");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    vDialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(300);
    if (vDialog.open) vDialog.querySelector(".voice-end").click();
    await wait(200);
    check(!vDialog.open && (await relay.call("listThreads")).length === vThreadsBefore + 1, "End closes voice mode; the conversation is a normal task");

    // 13. Attach files: PDF, Word, text, CSV, image, video, and a dropped file sent in chunks
    const samples = await relay.call("testMakeSamples");
    const got = {};
    for (const k of ["pdf", "docx", "txt", "csv", "png", "mp4"]) got[k] = await relay.call("testIngest", { path: samples[k] });
    log("uploads: " + Object.entries(got).map(([k, u]) => `${k}=${u.kind}/${u.detail}/${u.textChars || 0}ch/${(u.frames || []).length}fr`).join(" "));
    check(got.pdf.kind === "document" && got.pdf.detail === "1 page" && got.pdf.textChars > 10, "PDF attached with its text extracted");
    check(got.docx.kind === "document" && got.docx.textChars > 10, "Word document attached with its text extracted");
    check(got.txt.kind === "text" && got.csv.kind === "text" && got.csv.textChars > 0, "text and CSV files attached");
    check(got.png.kind === "image" && /^\d+×\d+$/.test(got.png.detail || ""), "image attached with its size");
    check(got.mp4.kind === "video" && /^0:03/.test(got.mp4.detail || "") && (got.mp4.frames || []).length >= 3, "video attached with duration and stills");
    check(got.mp4.path.includes("/uploads/") && got.mp4.path !== samples.mp4 && (await relay.call("testFileInfo", { path: samples.mp4 })).exists, "Relay works on a copy; the original stays put");
    newTask(); state.settings.planner = "none"; state.permission = "read";
    pendingUploads = [];
    const bigText = "DROP_SENTINEL " + "z".repeat(9 * 1024 * 1024);
    await uploadFile(new File([bigText], "dropped notes.md", { type: "text/markdown" }));
    const dropped = pendingUploads.find(u => u.name === "dropped notes.md");
    check(!!dropped && dropped.bytes === bigText.length && dropped.kind === "text", `dropped 9 MB file arrives whole in chunks (${dropped?.bytes})`);
    pendingUploads.push(got.pdf, got.docx, got.txt, got.csv, got.png, got.mp4); renderAttachments();
    check(document.querySelectorAll("#attachment-chips .attachment-chip").length === 7, "seven files shown as chips in the composer");
    await startTask("Summarize the attached files");
    check(await until(finished, 30000), "run with attachments finishes");
    check((lastRun().uploads || []).length === 7 && pendingUploads.length === 0, "the run records its 7 files and the composer clears");
    const promptLog = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text;
    const lastPrompt = promptLog.trim().split("\n").pop();
    check(["PDFSENTINEL", "DOCX_SENTINEL", "TXT_SENTINEL", "CSV_SENTINEL", "DROP_SENTINEL", "frame-01"].every(x => lastPrompt.includes(x)), "Claude gets the files' text, paths and video stills");
    const lastClaudeArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(lastClaudeArgs.includes('"--add-dir"') && lastClaudeArgs.includes("/uploads/upl_"), "Claude Code may read the uploads folder");
    await wait(200);
    check(document.querySelectorAll(".message-attachments .attachment-chip").length === 7, "the message shows its attached files");
    let usedErr; try { await relay.call("removeUpload", { id: got.pdf.id }); } catch (e) { usedErr = e.message; }
    check(/part of a task/.test(usedErr || ""), "files sent with a task can't be deleted from the composer");
    r = await startRaw({ brief: "describe the image and clip", readyAgents: ["codex"], uploads: [got.png.id, got.mp4.id], fallbackPlan: [{ agent: "codex", role: "x", instruction: "describe" }] });
    currentThread = await relay.call("getThread", { id: r.threadId }); renderThread();
    await until(finished, 30000);
    const codexArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/codex-args.log" })).text.trim().split("\n").pop();
    check(codexArgs.includes("--image=" + got.png.path) && codexArgs.includes("frame-01") && !codexArgs.includes('"--add-dir"'), "Codex gets the image and video stills as pictures (and no extra write access)");
    let fake; try { await startRaw({ brief: "x", uploads: ["upl_nothere"], fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] }); } catch (e) { fake = e.message; }
    check(/missing/.test(fake || ""), "unknown upload ids are refused");
    await snap("15-attachments");
    state.settings.planner = "auto";

    // 16. Prompt optimizer: a connected agent (Codex or Manus) shortens the prompt; its own usage is reported
    await refreshAgents();
    let choices = await relay.call("optimizerChoices");
    check(choices.map(c => c.id).join() === "relay,codex,manus" && choices[0].ready && choices[1].ready && !choices[2].ready && /Not connected|disconnected|Connect/i.test(choices[2].detail), `the optimizer offers free Relay rules, Codex and Manus; only connected ones are ready (${choices.map(c => c.id + ":" + c.ready).join(" ")})`);
    const wordy = "Hi there! I hope you are doing really well today. I was wondering if you could please help me with something small. Could you please write a function called addTax() in `tax.js` that adds 18% to a price? Thank you so much, I really appreciate it! OPT_GOOD";
    const opt = await relay.call("optimizePrompt", { prompt: wordy, optimizer: "codex" });
    check(opt.optimized === "Write addTax() in `tax.js`: add 18% to a price. OPT_GOOD", `the optimizer strips the agent's wrapper (${JSON.stringify(opt.optimized)})`);
    check(opt.optimizedTokens < opt.originalTokens && opt.savedPercent > 50 && opt.recommended && opt.missing.length === 0, `the shorter prompt is measured and recommended (${opt.originalTokens} → ${opt.optimizedTokens}, ${opt.savedPercent}%)`);
    check(opt.optimizerTokens === 21060 && opt.tokenSource === "estimate" && /21060 tokens on Codex/.test(opt.note || ""), "it reports what the optimizing call itself cost, and that it can cost more than it saves");
    const codexOptArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/codex-args.log" })).text.trim().split("\n").pop();
    check(codexOptArgs.includes('"read-only"') && codexOptArgs.includes("relay-optimize-") && codexOptArgs.includes('model_reasoning_effort=\\"low\\"'), "Codex optimizes read-only, in an empty folder, at low effort");
    const droppedOpt = await relay.call("optimizePrompt", { prompt: wordy.replace("OPT_GOOD", "OPT_DROP"), optimizer: "codex" });
    check(!droppedOpt.recommended && droppedOpt.missing.some(m => m.includes("tax.js")) && droppedOpt.missing.includes("18%"), `a rewrite that drops details isn't recommended (${droppedOpt.missing.join(", ")})`);
    const longer = await relay.call("optimizePrompt", { prompt: "Fix the bug in `app.js`.", optimizer: "codex" });
    check(!longer.recommended && longer.optimized === "Fix the bug in `app.js`." && longer.savedTokens === 0, "a rewrite that isn't shorter keeps the original");
    let optErr; try { await relay.call("optimizePrompt", { prompt: "x y z", optimizer: "manus" }); } catch (e) { optErr = e.message; }
    check(/Manus isn't connected/.test(optErr || ""), "a disconnected optimizer is refused");
    optErr = null; try { await relay.call("optimizePrompt", { prompt: "x y z", optimizer: "apple" }); } catch (e) { optErr = e.message; }
    check(/Pick Relay rules, Codex or Manus/.test(optErr || ""), "only Relay rules, Codex and Manus can optimize");
    await relay.call("connectManus", { apiKey: "test-manus-key-1234567890" }); await refreshAgents();
    choices = await relay.call("optimizerChoices");
    check(choices[2].ready && /Manus credits/.test(choices[2].detail), "Manus becomes an optimizer once connected");
    const viaManus = await relay.call("optimizePrompt", { prompt: wordy.replace("OPT_GOOD", "OPT_MANUS"), optimizer: "manus" });
    check(viaManus.optimized === "Write addTax() in `tax.js`: add 18% to a price. OPT_MANUS" && viaManus.recommended && viaManus.optimizerTokens == null, `Manus optimizes through its API, without its task link in the prompt (${JSON.stringify(viaManus.optimized)})`);
    await relay.call("disconnectManus"); await refreshAgents();
    r = await startRaw({ brief: opt.optimized, optimization: { original: wordy, optimizer: opt.optimizer, originalTokens: opt.originalTokens, optimizedTokens: opt.optimizedTokens }, fallbackPlan: [{ agent: "claude", role: "x", instruction: "y" }] });
    let optRun;
    for (let i = 0; i < 200; i++) { optRun = (await relay.call("getThread", { id: r.threadId })).runs[0]; if (!["planning", "running"].includes(optRun.status)) break; await wait(150); }
    check(optRun.brief === opt.optimized && optRun.config.optimization.original === wordy, "a run started with an optimized prompt keeps the original beside it");
    // 17. Token saver: free rules, no planning call for simple tasks, long earlier results read on demand, concise output
    const free = await relay.call("optimizePrompt", { prompt: "Hello! Could you please fix the bug in `src/app.js` where `total` is 0? See https://example.com/issue/12. Thank you so much in advance!\n```js\nconst x = 1; // please keep\n```", optimizer: "relay" });
    check(free.optimized === "Fix the bug in `src/app.js` where `total` is 0? See https://example.com/issue/12.\n```js\nconst x = 1; // please keep\n```" && free.optimizerTokens === 0 && free.recommended, `Relay rules remove filler for free and never touch code or links (${JSON.stringify(free.optimized)})`);
    const plainFree = await relay.call("optimizePrompt", { prompt: "Fix the login bug.", optimizer: "relay" });
    check(plainFree.optimized === "Fix the login bug." && !plainFree.recommended, "a prompt with no filler is left alone");
    const promptsBefore = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n").length;
    r = await startRaw({ brief: "Write a haiku about rain", planner: "auto", tokenSaver: true, fallbackPlan: [{ agent: "claude", role: "Writer", instruction: "x" }] });
    let saverRun;
    for (let i = 0; i < 200; i++) { saverRun = (await relay.call("getThread", { id: r.threadId })).runs[0]; if (!["planning", "running"].includes(saverRun.status)) break; await wait(150); }
    const promptsAfter = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n");
    check(saverRun.plannerSkipped === true && saverRun.steps.length === 1 && !(saverRun.extraUsage || []).some(u => u.kind === "planner") && promptsAfter.length === promptsBefore + 1, `a simple task skips the planning call (${promptsAfter.length - promptsBefore} agent call)`);
    const claudeArgsLast = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(/Be concise/.test(claudeArgsLast) && claudeArgsLast.indexOf("Your role in this run") > claudeArgsLast.indexOf("You may read files"), "Token saver asks for concise output, and per-step text comes after the stable instructions");
    r = await startRaw({ brief: "Research tools, then write a summary", planner: "auto", tokenSaver: true });
    for (let i = 0; i < 200; i++) { saverRun = (await relay.call("getThread", { id: r.threadId })).runs[0]; if (!["planning", "running"].includes(saverRun.status)) break; await wait(150); }
    check(!saverRun.plannerSkipped && saverRun.planSource === "planner", "a task with several parts is still planned");
    r = await startRaw({ brief: "two step research", tokenSaver: true, fallbackPlan: [{ agent: "claude", role: "Researcher", instruction: "LONGRESULT research" }, { agent: "claude", role: "Writer", instruction: "write it up" }] });
    for (let i = 0; i < 300; i++) { saverRun = (await relay.call("getThread", { id: r.threadId })).runs[0]; if (!["planning", "running"].includes(saverRun.status)) break; await wait(150); }
    const writerPrompt = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n").pop();
    const writerArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    check(saverRun.status === "done" && /read it if you need more/.test(writerPrompt) && !/END_OF_LONG_RESULT/.test(writerPrompt) && saverRun.steps[1].deferredChars > 3000, `a long earlier result is sent as an excerpt plus a file (${saverRun.steps[1].deferredChars} characters not sent)`);
    check(writerArgs.includes("/handoffs/" + saverRun.id), "the next agent may read that file");
    const handoffFile = (writerPrompt.match(/is in ([^;]+\.md);/) || [])[1];
    check(handoffFile && /END_OF_LONG_RESULT/.test((await relay.call("testFileInfo", { path: handoffFile })).text), "the file holds the full result");

    // The composer: Optimize → review card → Use optimized puts the shorter prompt in the box, ready to send with its record.
    state.settings.optimizer = { id: "codex" };
    const box = document.getElementById("task-prompt");
    box.value = wordy; box.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(100);
    document.getElementById("optimize").click();
    check(await until(() => document.getElementById("optimizer-use"), 15000), "Optimize opens the review card");
    check(/≈/.test(document.getElementById("optimizer-card").textContent) && /21[,.]?060/.test(document.getElementById("optimizer-card").textContent), "the card shows estimated savings and what optimizing cost");
    await snap("16-optimizer");
    document.getElementById("optimizer-use").click(); await wait(100);
    check(box.value === opt.optimized && acceptedOptimization?.metadata?.original === wordy, "Use optimized puts the shorter prompt in the composer");
    box.value = box.value + " extra"; box.dispatchEvent(new Event("input", { bubbles: true })); await wait(50);
    check(!acceptedOptimization, "editing the prompt afterwards drops the optimization record");
    box.value = ""; box.dispatchEvent(new Event("input", { bubbles: true }));
    delete state.settings.optimizer;

    // 9. Pages
    setPage("workflows"); await wait(200); await snap("08-workflows");
    click('[data-action="edit-workflow"]'); await wait(300); await snap("09-builder"); closeModal();
    setPage("skills"); await wait(200); await snap("10-skills");
    setPage("settings"); renderSettings("runs"); await wait(200); await snap("11-settings");

    // 10. Threads persist
    await refreshThreads();
    check(threadList.length >= 6, `threads saved (${threadList.length})`);

    // R05: Delete all data while a task runs; nothing comes back after it winds down
    r = await startRaw({ brief: "SLOWME during delete", fallbackPlan: [{ agent: "claude", role: "x", instruction: "SLOWME" }] });
    await wait(2000);
    await relay.call("deleteAllData");
    await wait(6000);
    const after = await relay.call("listThreads");
    check(after.length === 0, `R05 deleted threads stay deleted (${after.length} found)`);
    log(`SUITE COMPLETE passed=${passed} failed=${failed}`);
  } catch (err) {
    log("SCRIPT FAILURE: " + (err && err.stack || err));
  }
  relay.call("testQuit");
})();
