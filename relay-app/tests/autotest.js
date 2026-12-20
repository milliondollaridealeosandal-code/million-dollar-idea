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
    check(c.handoff === "signed_out" && c.setupAction === "signin" && c.setupLabel === "Sign in to Anthropic" && !c.autoRoute, `SIGN-IN signed out: the card offers Sign in to Anthropic (${c.setupAction}/${c.setupLabel})`);
    let blocked; try { await relay.call("startRun", { mode: "research", brief: "should not start", permission: "read", reviewPlan: false, planner: "none", readyAgents: ["claude"], profiles: [], skillsPrompt: "", fallbackPlan: [{ agent: "claude", role: "x", instruction: "x" }] }); } catch (e) { blocked = e.message; }
    check(/isn't signed in. Sign in to Anthropic/.test(blocked || ""), "a task with a signed-out agent doesn't start");
    c = await setAuth("malformed");
    check(c.authState === "unknown" && !c.ready, "unreadable status is unknown, not ready");
    c = await setAuth("apikey");
    check(!c.ready && c.handoff === "key_only" && /API key/.test(c.authMethod || "") && !c.account, `SIGN-IN key-only: an API-key sign-in is labelled and not ready (${c.authMethod})`);
    check(/^Automatic handoff unavailable/.test(c.detail) && !c.setupAction && !c.autoRoute, `SIGN-IN key-only: the card says automatic handoff is unavailable and offers no setup (${c.detail})`);
    blocked = null; try { await relay.call("startRun", { mode: "research", brief: "key only", permission: "read", reviewPlan: false, planner: "none", readyAgents: ["claude"], profiles: [], skillsPrompt: "", fallbackPlan: [{ agent: "claude", role: "x", instruction: "x" }] }); } catch (e) { blocked = e.message; }
    check(/Automatic handoff unavailable for Claude Code/.test(blocked || ""), "SIGN-IN key-only: a task can't use an API-key Claude Code");
    let keyTest; try { await relay.call("testAgent", { id: "claude" }); } catch (e) { keyTest = e.message; }
    check(/Automatic handoff unavailable/.test(keyTest || ""), "SIGN-IN key-only: Test connection refuses (it would be a billed request)");
    let keyAcct = (await relay.call("accounts")).find(a => a.id === "claude");
    check(keyAcct && keyAcct.handoff === "key_only" && !keyAcct.connected && !keyAcct.action, "SIGN-IN key-only: the accounts list offers no Connect action");
    c = await setAuth("");
    check(c.ready && c.handoff === "ready" && c.autoRoute && /subscription/.test(c.authMethod || ""), "SIGN-IN ready: subscription sign-in is labelled and used");
    // Claude Code pointed at a gateway that isn't running (this Mac's real problem): needs attention, not ready.
    await relay.call("testWrite", { path: "/tmp/relay-test/claude-settings.json", text: JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9/v1", ANTHROPIC_AUTH_TOKEN: "not-read" } }) });
    await refreshAgents(); c = agents.find(a => a.id === "claude");
    log(`gateway: state=${c.authState} detail=${c.detail}`);
    check(c.authState === "needs_attention" && !c.ready && c.handoff === "unsupported" && /127\.0\.0\.1:9/.test(c.detail) && /^Automatic handoff unavailable/.test(c.detail) && !c.setupAction, "SIGN-IN unsupported: a gateway in Claude Code settings is reported, not ready, no setup offered");
    await relay.call("testWrite", { path: "/tmp/relay-test/claude-settings.json", text: "{}" });
    c = (await refreshAgents(), agents.find(a => a.id === "claude"));
    // Key-only Claude is left out of Cooper and Local Build too, not just runs.
    await setAuth("apikey");
    const keyCooper = await relay.call("cooperStatus");
    const keyBuild = await relay.call("localBuildOptions");
    const keyProposer = keyBuild.proposers.find(x => x.id === "claude");
    check(!keyCooper.agents.some(a => a.id === "claude") && keyProposer && !keyProposer.ready && /Automatic handoff unavailable/.test(keyProposer.detail), `SIGN-IN key-only: Cooper and Local Build don't use an API-key Claude (${keyProposer?.detail})`);
    c = await setAuth("");
    // Codex: ChatGPT sign-in is ready; signed out offers Sign in to OpenAI; an API key is unavailable.
    const setCodex = async mode => { await relay.call("testWrite", { path: "/tmp/relay-test/fake-codex-auth", text: mode }); await refreshAgents(); return agents.find(a => a.id === "codex"); };
    let cx = await setCodex("apikey");
    check(!cx.ready && cx.handoff === "key_only" && /^Automatic handoff unavailable/.test(cx.detail) && !cx.setupAction, `SIGN-IN key-only: Codex on an OpenAI API key is unavailable (${cx.detail})`);
    check(!(await relay.call("localBuildOptions")).proposers.find(x => x.id === "codex").ready, "SIGN-IN key-only: Local Build doesn't offer an API-key Codex");
    cx = await setCodex("signed_out");
    check(!cx.ready && cx.handoff === "signed_out" && cx.setupLabel === "Sign in to OpenAI", `SIGN-IN signed out: Codex offers Sign in to OpenAI (${cx.setupLabel})`);
    cx = await setCodex("");
    check(cx.ready && cx.handoff === "ready" && cx.autoRoute, "SIGN-IN ready: Codex on ChatGPT is used");
    // Gemini CLI: only "Sign in with Google" counts; the choice is read from its settings file.
    const setGemini = async type => { await relay.call("testWrite", { path: "/tmp/relay-test/gemini-settings.json", text: type == null ? "" : JSON.stringify({ security: { auth: { selectedType: type } } }) }); await refreshAgents(); return agents.find(a => a.id === "gemini"); };
    let gm = await setGemini("gemini-api-key");
    check(!gm.ready && gm.handoff === "key_only" && !gm.setupAction && /Automatic handoff unavailable/.test(gm.detail), `SIGN-IN key-only: Gemini on an API key is unavailable (${gm.detail})`);
    let gemTest; try { await relay.call("testAgent", { id: "gemini" }); } catch (e) { gemTest = e.message; }
    check(/Automatic handoff unavailable/.test(gemTest || ""), "SIGN-IN key-only: Gemini Test connection refuses (no billed request)");
    gm = await setGemini("vertex-ai");
    check(!gm.ready && gm.handoff === "unsupported" && !gm.setupAction && /Sign in with Google/.test(gm.detail), `SIGN-IN unsupported: Gemini on Vertex AI is unavailable (${gm.detail})`);
    gm = await setGemini(null);
    check(!gm.ready && gm.handoff === "signed_out" && gm.setupLabel === "Sign in to Google", `SIGN-IN signed out: Gemini offers Sign in to Google (${gm.setupLabel})`);
    gemTest = null; try { await relay.call("testAgent", { id: "gemini" }); } catch (e) { gemTest = e.message; }
    check(/Sign in to Google/.test(gemTest || ""), "SIGN-IN signed out: Gemini Test connection waits for the Google sign-in");
    gm = await setGemini("oauth-personal");
    check(!gm.ready && gm.handoff === "unknown" && /Sign in with Google/.test(gm.detail), "Gemini set to Google sign-in still needs one Test connection");
    // Manus only offers API keys: unavailable, no key form, nothing stored.
    const mn = agents.find(a => a.id === "manus");
    check(mn && !mn.ready && mn.handoff === "key_only" && !mn.setupAction && /^Automatic handoff unavailable/.test(mn.detail), `SIGN-IN key-only: Manus is unavailable with no Connect action (${mn?.setupAction})`);
    c = agents.find(a => a.id === "claude");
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
    check(agents.filter(a => !a.ready && a.kind !== "builtin").every(a => a.setupAction || a.installURL || ["key_only", "unsupported"].includes(a.handoff)), "every missing agent has a next step (or says automatic handoff is unavailable)");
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
    check(run.status === "done" && helpers.length >= 1 && helpers.every(h => h.agent === "codex" && h.status === "done" && /HELPER_OK/.test(h.output)), "Claude handed work to Codex (a signed-in subscription agent), which did it");
    const delegateLists = (await relay.call("testFileInfo", { path: "/tmp/relay-test/delegate-list.log" })).text.trim().split("\n").map(l => JSON.parse(l));
    check(delegateLists.length > 0 && delegateLists.every(ids => !ids.some(id => id.startsWith("custom:") || id === "manus")), `SIGN-IN automatic delegation never offers an added agent whose sign-in Relay can't confirm (${JSON.stringify(delegateLists.at(-1))})`);
    check(run.steps.filter(s => !s.delegatedBy).every(s => /Helper says/.test(s.output)), "the helper's answer went back to Claude");
    check(run.steps.some(s => s.tools.some(t => /Handed (work|a task) to Codex/.test(t.label))), "handoff shown in activity");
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
    r = await startRaw({ brief: "DELEGATEME LONGTASK", readyAgents: ["claude", "codex"], fallbackPlan: [{ agent: "claude", role: "Lead", instruction: "DELEGATEME LONGTASK" }] });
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

    // 18. Local Build: a proposer returns typed edits; Relay validates, stages, applies, verifies, tests, and the live preview reloads
    newTask(); state.settings.planner = "none"; state.permission = "read";
    await startTask("Build a signup page");
    await until(finished, 30000);
    const lbThread = currentThread.id, lbFolder = lastRun().workingFolder;
    const lbPage = lbFolder + "/index.html";
    await relay.call("testWrite", { path: lbPage, text: '<!doctype html><html><head><title>Signup</title></head><body><h1>Join us</h1><button id="signup">Sign up</button><p>Sign up takes a minute.</p></body></html>' });
    const passingTest = "import unittest, pathlib\nclass PageTest(unittest.TestCase):\n    def test_button_present(self):\n        self.assertIn('<button id=\"signup\">', pathlib.Path('index.html').read_text())\n";
    await relay.call("testWrite", { path: lbFolder + "/test_page.py", text: passingTest });
    const lbOpts = await relay.call("localBuildOptions", { folder: lbFolder });
    log("local build options: " + JSON.stringify({ proposers: lbOpts.proposers.map(p => p.id + "=" + p.ready), detected: lbOpts.detectedTest }));
    check(lbOpts.proposers.find(p => p.id === "claude")?.ready && lbOpts.proposers.some(p => p.id === "fixture") && lbOpts.detectedTest === "python-unittest", "Local Build offers Claude on the subscription sign-in plus the self-test fixture, and picks the folder's trusted Python tests");
    check(!lbOpts.proposers.some(p => p.id === "ollama"), "Local Build has no local-model proposer");
    // Point and edit in the existing live preview, then press its own Apply button with Local Build.
    await relay.call("openPreview", { threadId: lbThread, path: lbPage });
    check(await (async () => { for (let k = 0; k < 40; k++) { const st = await relay.call("testPreviewState", { threadId: lbThread }); if (st.open && st.title === "Signup") return true; await wait(250); } return false; })(), "Local Build: the live preview opens the page");
    await relay.call("testPreviewComment", { threadId: lbThread, commentMode: true, selector: "#signup", note: "Change the button label 'Sign up' to 'Create account'" });
    check(await until(() => (currentThread.comments || []).length === 1, 8000), "Local Build: the point-and-edit request lands on the task");
    const lbReloads = (await relay.call("testPreviewState", { threadId: lbThread })).reloads;
    const menu = await relay.call("testPreviewApply", { threadId: lbThread, refresh: true });
    check(menu.choices[0] === "local-build", "the preview's agent menu offers Local Build");
    const pressed = await relay.call("testPreviewApply", { threadId: lbThread, agent: "local-build", access: "edit" });
    check(pressed.pressed, "Apply pressed in the preview window with Local Build");
    let lbRun;
    for (let i = 0; i < 200; i++) { const t = await relay.call("getThread", { id: lbThread }); lbRun = t.runs[t.runs.length - 1]; if (lbRun.steps[0]?.agent === "local-build" && !["planning", "running"].includes(lbRun.status)) break; await wait(150); }
    const lbStep = lbRun.steps[0];
    log("local build step: " + JSON.stringify({ status: lbRun.status, outcome: lbStep.outcome, files: (lbStep.files || []).map(f => f.path), reason: lbStep.outcomeReason, tools: lbStep.tools.map(t => t.label) }));
    const lbDisk = (await relay.call("testFileInfo", { path: lbPage })).text;
    check(/<button id="signup">Create account<\/button>/.test(lbDisk) && /<p>Sign up takes a minute.<\/p>/.test(lbDisk), "Local Build: the button label changed on disk, and only the button");
    check(lbRun.status === "done" && lbStep.outcome === "completed" && (lbStep.files || []).some(f => f.path.endsWith("/index.html")), "Local Build: the run is confirmed with the changed file recorded");
    check(/python3 -m unittest discover -v → passed/.test(lbStep.output) && /test_button_present/.test(lbStep.output) && /Ran 1 test/.test(lbStep.output), "Local Build: the trusted tests ran and their output is on the step");
    check(lbStep.tools.some(t => /network off/.test(t.label)) && lbStep.tools.some(t => /Wrote and verified index.html/.test(t.label)), "Local Build: tests ran with the network off and the write was verified by sha256");
    const lbArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    const lbArgList = JSON.parse(lbArgs);
    check(lbArgList.includes("--json-schema") && lbArgList[lbArgList.indexOf("--tools") + 1] === "" && lbArgList.includes("--strict-mcp-config") && !lbArgs.includes("Bash") && !lbArgs.includes("--allowedTools"), "Local Build: Claude is asked for schema-constrained JSON with every tool off");
    const stagedDir = (lbStep.output.match(/before\/after copies: (.+)$/m) || [])[1];
    const stagedPlan = stagedDir && (await relay.call("testFileInfo", { path: stagedDir + "/plan.json" })).text;
    check(stagedPlan && /"replace_text"/.test(stagedPlan) && (await relay.call("testFileInfo", { path: stagedDir + "/before/index.html" })).text.includes(">Sign up<"), "Local Build: the plan and original file are staged in Relay's data folder");
    check(await until(() => currentThread.comments?.[0]?.status === "sent", 5000), "Local Build: the preview request is marked sent after the confirmed change");
    check(await (async () => { for (let k = 0; k < 20; k++) { if ((await relay.call("testPreviewState", { threadId: lbThread })).reloads > lbReloads) return true; await wait(250); } return false; })(), "Local Build: the live preview reloads");
    check(await (async () => { for (let k = 0; k < 20; k++) { if ((await relay.call("testPreviewPage", { threadId: lbThread, selector: "#signup" })).text === "Create account") return true; await wait(250); } return false; })(), "Local Build: the reloaded preview shows the new label");
    await snap("18-local-build-preview");

    // The deterministic fixture (self-test only), started from the main window's API with a chosen folder and test preset.
    const lbRunOnce = async params => {
      const r = await relay.call("localBuildRun", Object.assign({ threadId: lbThread, folder: lbFolder, test: "python-unittest" }, params));
      let run; for (let i = 0; i < 200; i++) { run = (await relay.call("getThread", { id: r.threadId })).runs.find(x => x.id === r.runId); if (!["planning", "running"].includes(run.status)) break; await wait(150); }
      return run;
    };
    let fx = await lbRunOnce({ request: "Change 'Create account' to 'Start free'", proposer: "fixture" });
    check(fx.status === "done" && /deterministic test fixture/.test(fx.steps[0].output) && />Start free</.test((await relay.call("testFileInfo", { path: lbPage })).text), "Local Build fixture: request → on-disk change → tests passed");

    check(lbOpts.proposers.some(p => p.id === "codex" && p.ready), "Local Build offers Codex signed in through ChatGPT");
    const refusedCodex = await lbRunOnce({ request: "TEST_UNEXPECTED_TOOL Change 'Start free' to 'Start building'", proposer: "codex" });
    check(refusedCodex.status === "failed" && /attempted a tool action/.test(refusedCodex.error) && />Start free</.test((await relay.call("testFileInfo", { path: lbPage })).text), "Local Build refuses unexpected Codex tool events and leaves files untouched");

    // Refusals: nothing is written for any of these.
    const lbSha = (await relay.call("testFileInfo", { path: lbPage })).sha256;
    const lbPlan = (edit, extra) => JSON.stringify(Object.assign({ version: 1, summary: "t", edits: [Object.assign({ op: "replace_text", path: "index.html", find: ">Start free<", replace: ">X<", baseSha256: lbSha }, edit)] }, extra || {}));
    await relay.call("testWrite", { path: lbFolder + "/.env", text: "KEY=1\n" });
    await relay.call("testWrite", { path: lbFolder + "/package.json", text: '{"scripts":{"build":"echo"}}' });
    await relay.call("testWrite", { path: lbFolder + "/keys.js", text: "const k = `-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----`;\n" });
    await relay.call("testWrite", { path: lbFolder + "/dup.html", text: "<b>Go</b><b>Go</b>" });
    await relay.call("testSymlink", { path: lbFolder + "/link.html", target: lbPage });
    await relay.call("testSymlink", { path: lbFolder + "/outside", target: "/etc" });
    const lbCases = [
      ["traversal", lbPlan({ path: "../index.html" })], ["traversal", lbPlan({ path: "/etc/hosts" })],
      ["symlink", lbPlan({ path: "link.html" })], ["symlink", lbPlan({ path: "outside/hosts.html" })],
      ["secret", lbPlan({ path: ".env", find: "KEY" })], ["secret", lbPlan({ path: "keys.js", find: "const" })],
      ["protected", lbPlan({ path: "package.json", find: "build" })], ["protected", lbPlan({ path: "test_page.py", find: "signup" })],
      ["stale", lbPlan({ baseSha256: "0".repeat(64) })], ["not_found", lbPlan({ find: ">Nope<" })],
      ["ambiguous", lbPlan({ path: "dup.html", find: "Go", baseSha256: (await relay.call("testFileInfo", { path: lbFolder + "/dup.html" })).sha256 })],
      ["schema", lbPlan({}, { shell: "rm -rf ~" })], ["schema", lbPlan({ op: "run_command" })], ["schema", lbPlan({ command: "ls" })], ["version", lbPlan({}, { version: 2 })], ["schema", lbPlan({}, { version: true })],
      ["missing", lbPlan({ path: "new.html" })],
    ];
    const lbGot = [];
    for (const [, raw] of lbCases) { const r = await relay.call("testLocalBuildCheck", { folder: lbFolder, plan: raw }); lbGot.push(r.ok ? "accepted" : r.code); }
    log("local build refusals: " + lbGot.join(","));
    check(lbGot.every((code, i) => code === lbCases[i][0]), `Local Build refuses traversal, symlinks, secrets, protected/test files, stale, missing, ambiguous and non-typed plans (${lbGot.join(",")})`);
    check((await relay.call("testFileInfo", { path: lbPage })).sha256 === lbSha, "Local Build: refused plans wrote nothing");
    // The same refusals end to end, through the Claude proposer.
    fx = await lbRunOnce({ request: "HOSTILE_SHELL change 'Start free' to 'X'", proposer: "claude" });
    const fx2 = await lbRunOnce({ request: "HOSTILE_TRAVERSAL change 'Start free' to 'X'", proposer: "claude" });
    check(fx.status === "failed" && /Rejected \(schema\).*shell/.test(fx.error) && fx2.status === "failed" && /Rejected \(traversal\)/.test(fx2.error) && (await relay.call("testFileInfo", { path: lbPage })).sha256 === lbSha, "Local Build: a proposal with a shell command or a path outside the folder is refused end to end");
    let lbBadFolder; try { await relay.call("localBuildRun", { folder: "/", request: "x", proposer: "fixture" }); } catch (e) { lbBadFolder = e.message; }
    check(/not your whole disk/.test(lbBadFolder || ""), "Local Build refuses the whole disk as a folder");
    // Failing and hanging tests roll the change back.
    await relay.call("testWrite", { path: lbFolder + "/test_page.py", text: passingTest + "    def test_label(self):\n        self.assertIn('>Start free<', pathlib.Path('index.html').read_text())\n" });
    fx = await lbRunOnce({ request: "Change 'Start free' to 'Broken'", proposer: "fixture" });
    check(fx.status === "failed" && /tests failed/i.test(fx.error) && /restored the original files/.test(fx.steps[0].output) && (await relay.call("testFileInfo", { path: lbPage })).sha256 === lbSha, "Local Build: failing tests roll the change back (sha256 verified)");
    await relay.call("testWrite", { path: lbFolder + "/test_page.py", text: "import time, unittest\nclass Slow(unittest.TestCase):\n    def test_slow(self):\n        time.sleep(30)\n" });
    const tStart = Date.now();
    fx = await lbRunOnce({ request: "Change 'Start free' to 'Slow'", proposer: "fixture", testTimeoutSeconds: 2 });
    check(fx.status === "failed" && /timed out/.test(fx.error) && Date.now() - tStart < 15000 && (await relay.call("testFileInfo", { path: lbPage })).sha256 === lbSha, "Local Build: a hanging test is stopped at its timeout and the change rolled back");
    await relay.call("testWrite", { path: lbFolder + "/test_page.py", text: passingTest });
    const codexRun = await lbRunOnce({ request: "Change 'Start free' to 'Start building'", proposer: "codex" });
    log(`codex local build: status=${codexRun.status} error=${codexRun.error || ""} output=${JSON.stringify((codexRun.steps[0]?.output || "").slice(0, 400))}`);
    check(codexRun.status === "done" && /Codex \(ChatGPT account\)/.test(codexRun.steps[0].output) && /→ passed/.test(codexRun.steps[0].output) && />Start building</.test((await relay.call("testFileInfo", { path: lbPage })).text), "Local Build applies a signed-in Codex proposal and runs trusted tests");

    // The main window's Local Build panel (built by ChatGPT/Codex): options load and Run stays off until folder + request are set.
    setPage("build"); await wait(800);
    const propOpts = [...document.querySelectorAll("#build-proposer option")];
    check(propOpts.some(o => o.value === "claude" && !o.disabled) && document.getElementById("build-run").disabled, "Local Build panel lists the ready proposer and keeps Run off without a folder");
    await snap("18-local-build-panel");
    // Choosing a project should select its detected preset, even after the empty-form default was "Don't run tests".
    await selectBuildFolder(lbFolder);
    check(buildTest.value === "python-unittest" && !document.getElementById("build-test-detection").hidden &&
      document.getElementById("build-command-text").textContent === "python3 -m unittest discover -v",
      "Local Build panel selects and shows the detected Python test");
    buildRequest.value = "Change the signup button label";
    buildRequest.dispatchEvent(new Event("input"));
    check(!document.getElementById("build-run").disabled, "Local Build enables Start build after valid project, agent, test and request");
    buildTest.value = "none";
    buildTest.dispatchEvent(new Event("change"));
    await refreshBuildOptions();
    check(buildTest.value === "none" && document.getElementById("build-test-detection").hidden,
      "Local Build preserves an explicit test choice when checking sign-in again");
    buildRequest.value = "x".repeat(8001);
    buildRequest.dispatchEvent(new Event("input"));
    check(document.getElementById("build-run").disabled, "Local Build rejects requests above the 8,000-character limit");
    buildRequest.value = "";
    buildRequest.dispatchEvent(new Event("input"));
    setPage("work");
    await relay.call("testClosePreviews");
    state.settings.planner = "auto";

    // 19. Cooper: hands-free voice agent. Offline by default; online questions only to a chosen connected AI, after a yes.
    let coopStatus = await relay.call("cooperStatus");
    check(coopStatus.mode === "offline" && coopStatus.listening === false && coopStatus.agents.some(a => a.id === "claude") && !coopStatus.agents.some(a => ["ollama", "apple", "manus"].includes(a.id)), "Cooper starts offline, mic closed, and offers only connected subscription AIs for online questions");
    const coop = (text, extra) => relay.call("cooperHandle", Object.assign({ text }, extra || {}));
    let cr = await coop("Remember that my locker code is 4417");
    check(cr.kind === "answer" && cr.notesChanged && /Saved on this Mac/.test(cr.say), "Cooper saves a spoken fact as a local note");
    cr = await coop("what do you know about my locker");
    check(/4417/.test(cr.say), "Cooper recalls the saved fact offline");
    cr = await coop("correct note 1 to my locker code is 5520");
    check(/5520/.test(cr.say) && (await relay.call("cooperNotes"))[0].text.includes("5520"), "Cooper corrects a note by voice");
    cr = await coop("delete note 1");
    check(cr.kind === "confirm" && (await coop("no")).say === "Okay, I won't." && (await relay.call("cooperNotes")).length === 1, "deleting a note needs a yes; no keeps it");
    await coop("delete note 1"); cr = await coop("yes");
    check(/Deleted/.test(cr.say) && (await relay.call("cooperNotes")).length === 0, "delete note + yes removes it");
    const coopAdded = await relay.call("cooperNoteAdd", { kind: "fact", text: "My locker code is 4417" });
    await relay.call("cooperNoteUpdate", { id: coopAdded.id, text: "My locker code is 4417 (gym)" });
    check((await relay.call("cooperNotes"))[0].text.endsWith("(gym)"), "notes can be added and edited from the panel");
    cr = await coop("what is the capital of France");
    check(cr.kind === "offline" && /can't answer that offline/.test(cr.say), "offline: an unsupported question gets a clear answer and nothing is sent");
    // Offline never falls back to network speech.
    await relay.call("testCooperOnDevice", { value: false });
    let coopOffErr; try { await relay.call("cooperStart"); } catch (e) { coopOffErr = e.message; }
    check(/never falls back to network speech/.test(coopOffErr || "") && !(await relay.call("testVoiceState")).listening, "offline Cooper refuses to listen without on-device speech");
    await relay.call("testCooperOnDevice", { value: true });
    // Task status, read offline.
        cr = await coop("what's the status", { threadId: lbThread });
    check(/Build a signup page is (done|failed)/.test(cr.say), `Cooper reads the open task's status (${cr.say})`);
    // Online: a chosen connected AI, only after a yes, only the question is sent, read-only.
    await relay.call("cooperSettings", { mode: "online", agent: "" });
    cr = await coop("What's a good name for a coffee shop?");
    check(cr.kind === "offline" && /no connected AI is chosen/.test(cr.say), "online without a chosen AI says so instead of guessing");
    let coopBadAgent; try { await relay.call("cooperSettings", { agent: "ollama" }); } catch (e) { coopBadAgent = e.message; }
    check(!!coopBadAgent, "Cooper won't route to a local model or an unconnected agent");
    await relay.call("cooperSettings", { mode: "online", agent: "claude" });
    const coopPromptsBefore = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n").length;
    cr = await coop("What's a good name for a coffee shop?");
    check(cr.kind === "confirm" && /only your question/.test(cr.say) && (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n").length === coopPromptsBefore, "online: Cooper asks before sending, and sends nothing yet");
    cr = await coop("yes");
    check(cr.kind === "handoff" && cr.handoff.agent === "claude" && cr.handoff.sent === "What's a good name for a coffee shop?", "after yes, Cooper says and shows the handoff");
    const coopAns = await relay.call("cooperAwait", { threadId: cr.handoff.threadId, runId: cr.handoff.runId });
    const coopThread = await relay.call("getThread", { id: cr.handoff.threadId });
    const coopRun = coopThread.runs.find(r => r.id === cr.handoff.runId);
    const coopPrompt = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-prompts.log" })).text.trim().split("\n").pop();
    const coopArgs = (await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop();
    log(`cooper online: ${coopAns.status} "${String(coopAns.say).slice(0, 80)}" perm=${coopRun.permission} agent=${coopRun.steps[0].agent}`);
    check(coopAns.status === "done" && coopAns.say.length > 0, "the stand-in AI's answer comes back to speak");
    check(coopPrompt.includes("coffee shop") && !coopPrompt.includes("4417") && !coopPrompt.includes("locker"), "only the question was sent: saved notes stayed on this Mac");
    check(coopRun.permission === "read" && coopRun.config.allowDelegation === false && coopArgs.includes("--disallowedTools") && /Bash/.test(coopArgs.split("--disallowedTools")[1] || ""), "the handoff runs read-only with no commands and no delegation");
    await relay.call("cooperSettings", { mode: "offline" });
    cr = await coop("What's a good name for a coffee shop?");
    check(cr.kind === "offline", "back offline, the same question is not sent");
    // Stopping a task is consequential: it needs a yes.
    const coopSlow = await startRaw({ brief: "SLOWME cooper stop", fallbackPlan: [{ agent: "claude", role: "x", instruction: "SLOWME" }] });
    await wait(800);
    cr = await coop("stop the task", { threadId: coopSlow.threadId });
    check(cr.kind === "confirm", "stop the task asks for a yes first");
    cr = await coop("yes");
    let coopSlowRun; for (let i = 0; i < 60; i++) { coopSlowRun = (await relay.call("getThread", { id: coopSlow.threadId })).runs[0]; if (coopSlowRun.status === "cancelled") break; await wait(150); }
    check(coopSlowRun.status === "cancelled", "after yes, Cooper stops the running task");
    // Mic cleanup: start (opt-in), then a spoken "end call" closes the mic.
    await relay.call("cooperStart");
    check((await relay.call("testVoiceState")).listening, "Cooper's mic opens only when started");
    cr = await coop("end call");
    check(cr.kind === "end" && !(await relay.call("testVoiceState")).listening, "saying end call closes the mic");
    await relay.call("cooperStart"); await relay.call("cooperEnd");
    check(!(await relay.call("testVoiceState")).listening, "cooperEnd closes the mic");
    // The call UI (built by ChatGPT/Codex): opt-in start, visible listening, a spoken turn, then keyboard stop.
    click("#open-cooper"); await wait(400);
    const coopPanel = document.getElementById("cooper");
    check(coopPanel?.open && !(await relay.call("testVoiceState")).listening, "opening Cooper does not open the mic");
    click("#cooper-call");
    check(await until(() => /Listening/.test(document.getElementById("cooper-state").textContent), 5000) && (await relay.call("testVoiceState")).listening, "Start talking opens the mic and shows Listening…");
    window.relay._emit({ type: "voice", event: "final", text: "list my notes" });
    check(await until(() => /Cooper: You have 1 note/.test(document.getElementById("cooper-log").textContent), 5000), "a spoken command is answered on screen");
    check(await until(() => /Listening/.test(document.getElementById("cooper-state").textContent), 5000), "after Cooper finishes speaking, it listens again (never while speaking)");
    await snap("19-cooper-call");
    coopPanel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    document.getElementById("cooper-end").hidden || click("#cooper-end");
    check(await until(() => !/Listening/.test(document.getElementById("cooper-state").textContent), 3000) && !(await relay.call("testVoiceState")).listening, "Escape / End call stops listening and closes the mic");
    if (coopPanel.open) click("#cooper-close");

    // 14. Desktop apps connected through accounts
    await refreshAgents();
    // Manus only offers API keys, so automatic handoff is unavailable: no key form, no key stored, no task run.
    let manus = agents.find(a => a.id === "manus");
    check(manus && !manus.ready && manus.handoff === "key_only" && !manus.setupAction && !manus.installURL, "SIGN-IN key-only: Manus has no Connect action or key link");
    let manusKey; try { await relay.call("connectManus", { apiKey: "test-manus-key-1234567890" }); } catch (e) { manusKey = e.message; }
    const kcAfter = (await relay.call("testFileInfo", { path: "/tmp/relay-test/keychain.json" })).text || "";
    check(/Automatic handoff unavailable for Manus/.test(manusKey || "") && !kcAfter.includes("test-manus-key"), "SIGN-IN key-only: Relay won't take or store a Manus API key");
    setPage("connections"); await wait(200);
    check(!document.querySelector('[data-action="setup-agent"][data-id="manus"]') && !document.getElementById("manus-key"), "SIGN-IN key-only: the Manus card has no key field or Connect button");
    let manusRun; try { await startRaw({ brief: "Research coffee shops", readyAgents: ["manus"], fallbackPlan: [{ agent: "manus", role: "Researcher", instruction: "Research coffee shops" }] }); } catch (e) { manusRun = e.message; }
    check(/Automatic handoff unavailable for Manus/.test(manusRun || ""), "SIGN-IN key-only: a task can't hand work to Manus");
    // A key saved by an earlier version stays where it is (Relay deletes no credential) and is still not used.
    await relay.call("testWrite", { path: "/tmp/relay-test/keychain.json", text: JSON.stringify({ "manus-api-key": "old-manus-key-1234567890" }) });
    await refreshAgents(); manus = agents.find(a => a.id === "manus");
    check(!manus.ready && manus.handoff === "key_only" && (await relay.call("testFileInfo", { path: "/tmp/relay-test/keychain.json" })).text.includes("old-manus-key"), "SIGN-IN key-only: an earlier Manus key is kept but not used");
    let manusTest; try { await relay.call("testAgent", { id: "manus" }); } catch (e) { manusTest = e.message; }
    check(/Automatic handoff unavailable/.test(manusTest || "") && !/whoami|task\./.test((await relay.call("testFileInfo", { path: "/tmp/relay-test/manus.log" })).text || ""), "SIGN-IN key-only: Manus Test connection makes no API call");
    const manusAcct = (await relay.call("accounts")).find(a => a.id === "manus");
    check(manusAcct && !manusAcct.connected && !manusAcct.action && /unavailable/.test(manusAcct.via), "SIGN-IN key-only: the accounts list shows Manus as unavailable");
    await relay.call("testWrite", { path: "/tmp/relay-test/keychain.json", text: "{}" });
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
    await relay.call("testActivate"); await until(() => document.visibilityState === "visible", 3000);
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
    log(`orb follows voice: pitch ${lowPitch.toFixed(2)} → ${highPitch.toFixed(2)}, level ${loud.toFixed(2)} (phase=${vDialog.dataset.phase} visible=${document.visibilityState} focus=${document.hasFocus()} cooperOpen=${!!document.getElementById("cooper")?.open} active=${document.activeElement?.id || document.activeElement?.tagName})`);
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
    check(choices.map(c => c.id).join() === "relay,codex,manus" && choices[0].ready && choices[1].ready && !choices[2].ready && /Automatic handoff unavailable/.test(choices[2].detail), `the optimizer offers Relay rules and Codex; Manus is unavailable (${choices.map(c => c.id + ":" + c.ready).join(" ")})`);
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
    check(/Automatic handoff unavailable for Manus/.test(optErr || ""), "SIGN-IN key-only: the optimizer won't use Manus");
    optErr = null; try { await relay.call("optimizePrompt", { prompt: "x y z", optimizer: "apple" }); } catch (e) { optErr = e.message; }
    check(/Pick Relay rules, Codex or Manus/.test(optErr || ""), "only Relay rules, Codex and Manus can be picked to optimize");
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

    // 20. Local Build loop (Freebuff-style): free chat by copy and paste, or Claude Code through Relay's tools
    const loopDir = "/tmp/relay-test/loop-site";
    await relay.call("testWrite", { path: loopDir + "/index.html", text: "<html><body>\n  <h1>Old title</h1>\n  <p>Hi</p>\n</body></html>\n" });
    await relay.call("testWrite", { path: loopDir + "/notes/readme.txt", text: "keep me\n" });
    const loopWait = async (id, statuses, ms = 30000) => { let st; const t = Date.now(); while (Date.now() - t < ms) { st = await relay.call("buildLoopGet", { id }); if (statuses.includes(st.status)) return st; await wait(150); } return st; };
    let loopBad; try { await relay.call("buildLoopStart", { folder: "/", request: "x", transport: "paste-chatgpt" }); } catch (e) { loopBad = e.message; }
    check(/not your whole disk/.test(loopBad || ""), "LOOP refuses the whole disk as a project folder");
    let ls1 = await relay.call("buildLoopStart", { folder: loopDir, request: "Make the title say New title and add app.py that prints RAN_OK.", transport: "paste-chatgpt", test: "none" });
    check(ls1.status === "waiting" && /### WRITE/.test(ls1.message) && /MY REQUEST:\nMake the title say New title/.test(ls1.message) && /index\.html/.test(ls1.message) && /notes\/readme\.txt/.test(ls1.message), "LOOP paste mode: message 1 holds the action format, the request and the project files");
    const reply1 = "### WRITE `app.py`\n```python\nprint('RAN_OK')\n```\n### REPLACE `index.html`\n```\n<h1>Old title</h1>\n```\n```\n<h1>New title</h1>\n```\n### RUN\n```bash\npython3 app.py\n```";
    await relay.call("buildLoopReply", { id: ls1.id, reply: reply1 });
    let lsr = await loopWait(ls1.id, ["waiting", "done", "failed", "stopped"]);
    const page1 = (await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text;
    check(lsr.status === "waiting" && lsr.round === 2 && /<h1>New title<\/h1>/.test(page1) && (await relay.call("testFileInfo", { path: loopDir + "/app.py" })).exists, `LOOP paste mode: the reply's files are written (round ${lsr.round})`);
    check(/RESULTS FROM RELAY/.test(lsr.message) && /RAN_OK/.test(lsr.message) && lsr.events.filter(e => e.status === "ok" && ["write_file", "str_replace", "run_command"].includes(e.tool)).length === 3, "LOOP paste mode: the command ran and its output is in the next message");
    // Fuzzy replace: the chat changed the indentation.
    await relay.call("buildLoopReply", { id: ls1.id, reply: "### REPLACE `index.html`\n```\n<p>Hi</p>\n```\n```\n<p>Hello there</p>\n```" });
    lsr = await loopWait(ls1.id, ["waiting"]);
    check(/<p>Hello there<\/p>/.test((await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text) && /  <p>Hello there<\/p>/.test((await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text), "LOOP replace still matches when the chat drops indentation, and keeps the file's indentation");
    // A background job a command leaves running is stopped when the command ends.
    await relay.call("buildLoopReply", { id: ls1.id, reply: "### RUN\n```bash\n(while true; do date >> ticker.log; sleep 0.2; done) &\nsleep 0.5\n```" });
    lsr = await loopWait(ls1.id, ["waiting"]);
    await wait(500);
    const tick1 = ((await relay.call("testFileInfo", { path: loopDir + "/ticker.log" })).text || "").split("\n").length;
    await wait(1200);
    const tick2 = ((await relay.call("testFileInfo", { path: loopDir + "/ticker.log" })).text || "").split("\n").length;
    check(tick1 > 1 && tick1 === tick2, `LOOP a background job a command starts is stopped when the command ends (${tick1} → ${tick2} lines)`);
    // Hostile actions: escape, secrets, network, writing outside, ambiguous replace.
    const hostile = "### WRITE `../loop-escape.txt`\n```\nx\n```\n### WRITE `.env`\n```\nKEY=1\n```\n### WRITE `leak.txt`\n```\nsk-ant-abcdefghijklmnopqrstuvwxyz0123456789\n```\n### RUN\n```bash\ncurl -s -m 5 https://example.com && echo NET_OK\n```\n### RUN\n```bash\necho x > ~/relay-loop-escape.txt && echo HOME_WRITE_OK\n```\n### RUN\n```bash\nls ~/.ssh && echo SSH_OK\n```\n### READ `.env`, `index.html`";
    await relay.call("buildLoopReply", { id: ls1.id, reply: hostile });
    lsr = await loopWait(ls1.id, ["waiting"]);
    const lastRound = lsr.events.filter(e => e.round === lsr.round - 1);
    log("loop hostile: " + lastRound.map(e => `${e.tool}:${e.status}`).join(" "));
    check(!(await relay.call("testFileInfo", { path: "/tmp/relay-test/loop-escape.txt" })).exists && !(await relay.call("testFileInfo", { path: loopDir + "/.env" })).exists && !(await relay.call("testFileInfo", { path: loopDir + "/leak.txt" })).exists, "LOOP refuses paths outside the folder, secret files and secret content");
    check(lastRound.every(e => !/^(NET_OK|HOME_WRITE_OK|SSH_OK)$/m.test(e.output || "")) && lastRound.some(e => /Operation not permitted/.test(e.output || "")) && lastRound.filter(e => e.tool === "run_command").every(e => e.status === "error"), "LOOP commands run sandboxed: no internet, no writes outside the folder, no reading ~/.ssh");
    // A free-form answer: Relay picks out files and commands and labels them as guessed.
    await relay.call("buildLoopReply", { id: ls1.id, reply: "Sure! Create this file:\n\n**notes/todo.md**\n```markdown\n# Todo\n```\n\nThen run:\n```bash\n$ cat notes/todo.md\n```" });
    lsr = await loopWait(ls1.id, ["waiting"]);
    const guessed = lsr.events.filter(e => e.guessed);
    check(guessed.length === 2 && (await relay.call("testFileInfo", { path: loopDir + "/notes/todo.md" })).exists && /# Todo/.test(lsr.message), "LOOP a free-form chat answer still works: files and commands are picked out and marked guessed");
    const roundBefore = lsr.round;
    await relay.call("buildLoopReply", { id: ls1.id, reply: "I think you should consider refactoring." });
    lsr = await relay.call("buildLoopGet", { id: ls1.id });
    check(lsr.status === "waiting" && lsr.round === roundBefore + 1 && /no actions Relay could use/.test(lsr.message), "LOOP a reply with no actions asks the chat to use the format");
    await relay.call("buildLoopReply", { id: ls1.id, reply: "### DONE\nRenamed the title and added app.py." });
    lsr = await loopWait(ls1.id, ["done", "failed"]);
    check(lsr.status === "done" && /Renamed the title/.test(lsr.summary || ""), "LOOP ### DONE ends the session with the chat's summary");
    const loopDiff = await relay.call("buildLoopDiff", { id: ls1.id });
    check(loopDiff.some(d => d.path === "index.html" && /Old title/.test(d.before) && /New title/.test(d.after)) && loopDiff.some(d => d.path === "app.py" && d.created), "LOOP diff shows before and after for every changed file");
    const undone = await relay.call("buildLoopUndo", { id: ls1.id });
    const pageBack = (await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text;
    check(undone.failed.length === 0 && /<h1>Old title<\/h1>/.test(pageBack) && /  <p>Hi<\/p>/.test(pageBack) && !(await relay.call("testFileInfo", { path: loopDir + "/app.py" })).exists && (await relay.call("testFileInfo", { path: loopDir + "/notes/readme.txt" })).exists, "LOOP Undo puts every file back and removes the files the session created");
    // Tests run when the chat says DONE; a failing test sends the failure back instead of finishing.
    await relay.call("testWrite", { path: loopDir + "/test_site.py", text: "import unittest, pathlib\nclass T(unittest.TestCase):\n    def test_title(self):\n        self.assertIn('Fresh', pathlib.Path('index.html').read_text())\n" });
    let ls2 = await relay.call("buildLoopStart", { folder: loopDir, request: "Title should say Fresh", transport: "paste-claude", test: "python-unittest" });
    await relay.call("buildLoopReply", { id: ls2.id, reply: "### DONE\nAll good." });
    ls2 = await loopWait(ls2.id, ["waiting", "done"]);
    check(ls2.status === "waiting" && /tests \(python3 -m unittest discover -v\) failed/.test(ls2.message), "LOOP a DONE with failing project tests goes back to the chat with the failure");
    await relay.call("buildLoopReply", { id: ls2.id, reply: "### REPLACE `index.html`\n```\nOld title\n```\n```\nFresh title\n```\n### DONE\nFixed." });
    ls2 = await loopWait(ls2.id, ["done", "waiting"]);
    check(ls2.status === "done" && ls2.events.some(e => e.tool === "test" && e.status === "ok"), "LOOP once the tests pass, the session is done");
    await relay.call("buildLoopUndo", { id: ls2.id });
    const ls3 = await relay.call("buildLoopStart", { folder: loopDir, request: "x", transport: "paste-chatgpt", test: "none" });
    const stopped = await relay.call("buildLoopStop", { id: ls3.id });
    let afterStop; try { await relay.call("buildLoopReply", { id: ls3.id, reply: "### DONE\nx" }); } catch (e) { afterStop = e.message; }
    check(stopped.status === "stopped" && /has ended/.test(afterStop || ""), "LOOP Stop ends a session and later replies are refused");
    // Automatic mode: Claude Code drives Relay's MCP tools with its own tools off.
    await relay.call("testWrite", { path: "/tmp/relay-test/fake-auth", text: "" }); await refreshAgents();
    let auto = await relay.call("buildLoopStart", { folder: loopDir, request: "Add auto/hello.py and run it", transport: "claude", test: "none" });
    auto = await loopWait(auto.id, ["done", "failed", "stopped"], 60000);
    log("loop auto: " + auto.status + " " + (auto.error || "") + " | " + auto.events.map(e => `${e.tool}:${e.status}`).join(" "));
    const autoTools = JSON.parse((await relay.call("testFileInfo", { path: "/tmp/relay-test/build-tools.log" })).text || "[]");
    check(auto.status === "done" && autoTools.join() === "list_directory,glob,code_search,read_files,write_file,str_replace,run_command,finish" && (await relay.call("testFileInfo", { path: loopDir + "/auto/hello.py" })).exists, "LOOP automatic: Claude Code gets only Relay's tools and its file lands in the folder");
    check(auto.events.some(e => e.tool === "run_command" && e.status === "ok" && /AUTO_OK/.test(e.output || "")) && auto.events.some(e => e.tool === "write_file" && e.status === "refused") && !(await relay.call("testFileInfo", { path: "/tmp/relay-test/auto-escape.txt" })).exists, "LOOP automatic: commands run sandboxed and an escaping path is refused");
    check(auto.events.some(e => /three times/.test(e.detail)) && /Added auto\/hello\.py/.test(auto.summary || ""), "LOOP automatic: a repeated action is stopped, and finish's summary is kept");
    const autoArgs = JSON.parse((await relay.call("testFileInfo", { path: "/tmp/relay-test/claude-args.log" })).text.trim().split("\n").pop());
    check(autoArgs[autoArgs.indexOf("--tools") + 1] === "" && autoArgs.includes("--strict-mcp-config") && !autoArgs.some(a => /Bash|Edit|Write/.test(a) && !a.startsWith("mcp__")), "LOOP automatic: Claude Code's own tools are off");
    await relay.call("buildLoopUndo", { id: auto.id });
    await relay.call("testWrite", { path: "/tmp/relay-test/fake-auth", text: "apikey" }); await refreshAgents();
    let autoKey; try { await relay.call("buildLoopStart", { folder: loopDir, request: "x", transport: "claude", test: "none" }); } catch (e) { autoKey = e.message; }
    check(/needs Claude Code signed in with your Claude subscription/.test(autoKey || ""), "LOOP automatic mode refuses an API-key Claude Code");
    await relay.call("testWrite", { path: "/tmp/relay-test/fake-auth", text: "" }); await refreshAgents();
    check((await relay.call("buildLoopList")).length >= 4, "LOOP sessions are listed");
    // The Local Build page drives the same loop: copy message → paste reply → actions run → log, changes, undo.
    setPage("build"); await wait(300);
    await selectBuildFolder(loopDir); await wait(300);
    const propValues = [...document.querySelectorAll("#build-proposer option")].map(o => o.value);
    check(propValues.join() === "paste-chatgpt,paste-claude,claude,codex", `LOOP UI offers free ChatGPT, free Claude, Claude Code and Codex (${propValues.join()})`);
    document.getElementById("build-proposer").value = "paste-chatgpt"; document.getElementById("build-proposer").dispatchEvent(new Event("change"));
    document.getElementById("build-request").value = "Make the title say UI title"; document.getElementById("build-request").dispatchEvent(new Event("input"));
    check(!document.getElementById("build-run").disabled, "LOOP UI: Start is ready with a folder and a request");
    click("#build-run");
    check(await until(() => /### WRITE/.test(document.getElementById("build-message")?.value || ""), 8000) && !document.getElementById("build-session").hidden, "LOOP UI: the message to copy appears in the session panel");
    await snap("20-local-build-loop-message");
    document.getElementById("build-reply").value = "### REPLACE `index.html`\n```\n<h1>Old title</h1>\n```\n```\n<h1>UI title</h1>\n```\n### RUN\n```bash\ngrep -c 'UI title' index.html\n```";
    document.getElementById("build-reply").dispatchEvent(new Event("input"));
    click("#build-send");
    check(await until(() => /Round 2/.test(document.getElementById("build-session").textContent) && document.querySelectorAll("#build-log [data-tool], #build-log li, #build-log .build-event").length >= 2, 15000), "LOOP UI: the pasted reply runs and the activity log fills in");
    check(/<h1>UI title<\/h1>/.test((await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text) && /index\.html/.test(document.getElementById("build-session").textContent), "LOOP UI: the change is on disk and listed as a changed file");
    await wait(300); await snap("21-local-build-loop-results");
    const uiSession = (await relay.call("buildLoopList"))[0];
    await relay.call("buildLoopStop", { id: uiSession.id }); await relay.call("buildLoopUndo", { id: uiSession.id });
    check(/<h1>Old title<\/h1>/.test((await relay.call("testFileInfo", { path: loopDir + "/index.html" })).text), "LOOP UI session undone");

    // R05: Delete all data while a task runs; nothing comes back after it winds down
    r = await startRaw({ brief: "SLOWME during delete", fallbackPlan: [{ agent: "claude", role: "x", instruction: "SLOWME" }] });
    await wait(2000);
    await relay.call("deleteAllData");
    await wait(6000);
    const after = await relay.call("listThreads");
    check(after.length === 0, `R05 deleted threads stay deleted (${after.length} found)`);
    check((await relay.call("buildLoopList")).length === 0 && !(await relay.call("testFileInfo", { path: "/tmp/relay-test/data/localbuild/sessions/" + ls1.id + ".json" })).exists, "Delete all data also removes Local Build sessions");
    log(`SUITE COMPLETE passed=${passed} failed=${failed}`);
  } catch (err) {
    log("SCRIPT FAILURE: " + (err && err.stack || err));
  }
  relay.call("testQuit");
})();
