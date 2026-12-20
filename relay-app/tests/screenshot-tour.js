// Screenshot tour (self-test mode only): visits every Relay page with stand-in agents and sample data, saving a PNG of each.
(async () => {
  const log = m => relay.call("testLog", { message: m });
  const snap = name => relay.call("testSnapshot", { name });
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (fn()) return true; } catch {} await wait(150); } return false; };
  const click = sel => { const el = document.querySelector(sel); if (!el) throw new Error("missing " + sel); el.click(); };
  const lastRun = () => currentThread && currentThread.runs[currentThread.runs.length - 1];
  const finished = () => lastRun() && ["done", "failed", "cancelled", "blocked", "needs_attention", "interrupted"].includes(lastRun().status);
  const shot = async (name, fn) => { try { await fn(); await relay.call("testWindowSize", { width: 1440, height: 900 }); await wait(600); await snap(name); log("SHOT " + name); } catch (e) { log("SKIP " + name + ": " + (e && e.message || e)); } };
  try {
    await relay.call("testActivate");
    await relay.call("testWindowSize", { width: 1440, height: 900 }); await wait(500);
    await until(() => agents.length > 0, 15000); await wait(800);
    state.settings.tokenSaver = false;
    await shot("01-welcome", async () => { document.getElementById("onboarding-name").value = "Leo"; });
    await shot("02-connect-accounts", async () => { click('[data-action="save-onboarding"]'); await until(() => document.getElementById("modal-title")?.textContent === "Connect your accounts" && accounts.length > 0, 15000); });
    try { click('.modal-actions [data-action="close-modal"]'); } catch {}
    await wait(400);
    await shot("03-work-new-task", async () => { setPage("work"); document.getElementById("task-prompt").value = "Research habit apps for college students and compare prices."; });
    await shot("04-work-planning-running", async () => { click("#run-task"); await until(() => lastRun()?.steps.some(s => s.status === "running"), 20000); await wait(400); });
    const toTop = () => document.querySelectorAll("#view-work *").forEach(e => { if (e.scrollHeight > e.clientHeight + 20) e.scrollTop = 0; });
    const toBottom = () => document.querySelectorAll("#view-work *").forEach(e => { if (e.scrollHeight > e.clientHeight + 20) e.scrollTop = e.scrollHeight; });
    await shot("05-work-run-plan", async () => { await until(finished, 60000); await wait(500); toTop(); });
    await shot("06-work-run-result", async () => toBottom());
    await shot("07-workflows", async () => setPage("workflows"));
    await shot("08-local-build", async () => setPage("build"));
    await shot("09-connected-agents", async () => setPage("connections"));
    await shot("10-skills", async () => setPage("skills"));
    for (const [n, tab] of [["11", "profile"], ["12", "agents"], ["13", "runs"], ["14", "privacy"]]) {
      await shot(`${n}-settings-${tab}`, async () => { setPage("settings"); click(`[data-settings-tab="${tab}"]`); });
    }
    await shot("15-voice-mode", async () => { setPage("work"); newTask(); await wait(200); click("#open-voice"); await wait(500); });
    click("#open-voice"); await until(() => !document.getElementById("voice-mode")?.open, 3000); await wait(300);
    await shot("16-cooper", async () => { click("#open-cooper"); await until(() => document.getElementById("cooper")?.open, 3000); await wait(500); });
    await shot("17-cooper-call", async () => { click("#cooper-call"); await wait(800); });
    try { click("#cooper-end"); } catch {}
    try { click("#cooper-close"); } catch {}
    log("TOUR COMPLETE");
  } catch (err) { log("TOUR FAILURE: " + (err && err.stack || err)); }
  relay.call("testQuit");
})();
