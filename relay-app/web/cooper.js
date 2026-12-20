// Cooper owns the microphone only during an explicitly started call.
(() => {
  const panel = document.createElement("dialog");
  panel.id = "cooper";
  panel.setAttribute("aria-labelledby", "cooper-title");
  panel.innerHTML = `
    <header class="cooper-header">
      <div><h2 id="cooper-title">Cooper</h2><p>Relay voice assistant</p></div>
      <div class="cooper-header-controls"><span id="cooper-route">Checking connection…</span><button id="cooper-close" aria-label="Close Cooper">×</button></div>
    </header>
    <div class="cooper-main">
      <section class="cooper-call-card" aria-label="Call controls">
        <div class="cooper-signal" aria-hidden="true"><svg viewBox="0 0 78 30" fill="currentColor">
          <rect x="9" y="13" width="5" height="4" rx="2.5"/><rect x="20" y="13" width="5" height="4" rx="2.5"/>
          <rect x="31" y="13" width="5" height="4" rx="2.5"/><rect x="42" y="13" width="5" height="4" rx="2.5"/>
          <rect x="53" y="13" width="5" height="4" rx="2.5"/><rect x="64" y="13" width="5" height="4" rx="2.5"/>
        </svg></div>
        <div id="cooper-state" role="status" aria-live="polite">Mic off</div>
        <p id="cooper-call-hint">Your microphone stays off until you start.</p>
        <div class="cooper-call-actions"><button id="cooper-call" autofocus>Start talking</button><button id="cooper-end" hidden>End call</button></div>
      </section>
      <section class="cooper-transcript" aria-labelledby="cooper-transcript-title">
        <h3 id="cooper-transcript-title">Transcript</h3>
        <div id="cooper-handoff" role="status" hidden></div>
        <p id="cooper-empty">Your conversation will appear here.</p>
        <div id="cooper-log" role="log" aria-label="Call transcript" aria-live="polite"></div>
        <div id="cooper-partial"></div>
      </section>
    </div>
    <div id="cooper-error" role="alert"></div>
    <fieldset id="cooper-settings"><legend>Call settings</legend>
      <div class="cooper-settings-row"><div id="cooper-mode" role="group" aria-label="Cooper mode"><button data-mode="offline">Offline</button><button data-mode="online">Online</button></div>
        <label class="cooper-agent-picker">AI agent <select id="cooper-agent"></select></label><span id="cooper-device" hidden>On-device speech</span></div>
      <p id="cooper-description"></p><p id="cooper-connect" hidden>Sign in to Claude Code or Codex in Agents to enable online handoffs.</p>
      <p id="cooper-unavailable"></p>
    </fieldset>
    <details id="cooper-notes"><summary>Saved notes</summary><p>Saved only on this Mac. Cooper never shares notes with an AI.</p>
      <div id="cooper-list"></div><form id="cooper-add"><select aria-label="New note kind"><option value="note">Note</option><option value="fact">Fact</option></select><input aria-label="New note text" placeholder="Write a note…" required><button>Add</button></form>
    </details>
    <details><summary>Things to say</summary><p>“What's the status?” · “Remember that…” · “List my notes” · “Delete note 2” · “Stop the task” · “End call”</p></details>`;
  document.body.append(panel);
  const get = name => $("cooper-" + name);
  const entry = $("open-cooper");
  const bars = panel.querySelectorAll(".cooper-signal rect");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function signalHeights(phase, source, level, pitch, reduced) {
    const matching = (phase === "listening" && source === "user") || (phase === "speaking" && source === "assistant");
    const bounded = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    const amplitude = matching && !reduced ? bounded(level) : 0;
    const tone = bounded(pitch);
    return [.32, .62, .84, .92, .63, .36].map((weight, i) =>
      Math.round(4 + 23 * amplitude * (weight + (i % 2 ? .13 : -.11) * tone)));
  }
  function renderSignal(sample) {
    const heights = signalHeights(phase, sample?.source, sample?.level, sample?.pitchLevel, reducedMotion.matches);
    for (const [i, bar] of bars.entries()) {
      bar.setAttribute("height", heights[i]);
      bar.setAttribute("y", (30 - heights[i]) / 2);
    }
  }

  let session, phase, timer, status, opener, view = 0, notesVersion = 0;
  let capture = Promise.resolve();
  function queued(fn) {
    const result = capture.then(fn);
    capture = result.catch(() => {});
    return result;
  }
  function state(value, label) {
    phase = value;
    panel.dataset.phase = value;
    renderSignal();
    get("state").textContent = label;
    get("call-hint").textContent = value === "idle" ? "Your microphone stays off until you start."
      : value === "listening" ? "Microphone on. Speak when you’re ready."
      : value === "starting" ? "Waiting for the microphone."
      : "Microphone paused while Cooper responds.";
  }
  function end(reason = "Mic off", close = false) {
    const old = session;
    session = null;
    clearTimeout(timer);
    old?.speechDone?.();
    queued(() => Promise.allSettled(["cooperEnd", "voiceStopSpeaking"].map(method => relay.call(method))).then(results => {
      for (const r of results) if (r.status === "rejected") toast(r.reason.message);
    }));
    state("idle", reason);
    get("partial").textContent = "";
    get("call").hidden = false;
    get("end").hidden = true;
    controls();
    if (close) {
      view++;
      panel.close();
      entry.setAttribute("aria-expanded", "false");
      opener?.focus();
    } else (get("call").disabled ? get("close") : get("call")).focus();
  }
  function quiet(s, renewed = false) {
    if (renewed || !s.deadline) s.deadline = Date.now() + 60000;
    clearTimeout(timer);
    timer = setTimeout(() => { if (s === session) end("Ended: it was quiet"); }, Math.max(0, s.deadline - Date.now()));
  }
  function fail(s, err) {
    if (session !== s) return;
    end();
    get("error").textContent = err.message || String(err);
  }
  async function listen(s) {
    if (s !== session) return;
    state("starting", "Opening mic…");
    try {
      await queued(() => s === session && relay.call("cooperStart"));
      if (s === session && phase === "starting") listening(s);
    } catch (err) { fail(s, err); }
  }
  function listening(s) {
    state("listening", s.confirm ? "Waiting for yes or no" : "Listening…");
    quiet(s);
  }
  function line(who, text, notice) {
    const row = document.createElement("p");
    row.textContent = who + ": " + text;
    if (notice) row.className = "cooper-notice";
    get("empty").hidden = true;
    get("log").append(row);
    get("log").scrollTop = get("log").scrollHeight;
  }
  async function speak(s, text) {
    if (!text) return;
    state("speaking", "Speaking…");
    const finished = new Promise(resolve => { s.speechDone = resolve; });
    await Promise.all([relay.call("voiceSpeak", {text}), finished]);
    s.speechDone = null;
  }
  async function handle(s, text) {
    s.deadline = 0;
    clearTimeout(timer);
    get("partial").textContent = "";
    state("thinking", "Thinking…");
    line("You", text);
    try {
      const reply = await relay.call("cooperHandle", {text, threadId: currentThread?.id});
      if (s !== session) return;
      if (reply.notesChanged) refreshNotes();
      s.confirm = reply.kind === "confirm";
      const handoff = reply.kind === "handoff" && reply.handoff;
      if (handoff) {
        get("handoff").hidden = false;
        get("handoff").textContent = `Sent to ${handoff.agentName}: “${handoff.sent}” — only your question was shared`;
      }
      if (reply.say) line("Cooper", reply.say, reply.kind === "offline");
      await speak(s, reply.say);
      if (s !== session) return;
      if (reply.kind === "end") return end("Call ended");
      if (handoff) {
        state("asking", "Asking " + handoff.agentName + "…");
        const answer = await relay.call("cooperAwait", {threadId: handoff.threadId, runId: handoff.runId});
        if (s !== session) return;
        line("Cooper", answer.say);
        await speak(s, answer.say);
      }
      await listen(s);
    } catch (err) { fail(s, err); }
  }
  relay.on(e => {
    const s = session;
    if (!s || e.type !== "voice") return;
    if (e.event === "level") {
      if ((phase === "listening" && e.source === "user") || (phase === "speaking" && e.source === "assistant")) renderSignal(e);
      return;
    }
    if (e.event === "error") return fail(s, e.message);
    if (e.event === "state" && e.state === "idle" && e.spoke && phase === "speaking") s.speechDone?.();
    if (!["starting", "listening"].includes(phase)) return;
    if (e.event === "state" && e.state === "listening" && phase === "starting") listening(s);
    if (e.event === "partial" && e.text?.trim()) {
      get("partial").textContent = "You: " + e.text;
      quiet(s, true);
    }
    if (e.event === "final") {
      if (e.text?.trim()) handle(s, e.text.trim());
      else if (Date.now() >= s.deadline && s.deadline) end("Ended: it was quiet");
      else listen(s);
    }
  });
  function controls() {
    get("settings").disabled = !!session || busy || !status;
    get("call").disabled = busy || !status || status.speechAvailable === false || (status.mode === "offline" && !status.onDevice);
  }
  let busy = false;
  async function settings(change) {
    const v = view;
    busy = true;
    controls();
    try {
      if (change) await relay.call("cooperSettings", change);
      const next = await relay.call("cooperStatus");
      if (v !== view) return;
      status = next;
      const offline = next.mode === "offline";
      panel.dataset.route = next.mode;
      get("route").textContent = offline ? "Offline · this Mac" : "Online · asks first";
      for (const b of get("mode").children) b.setAttribute("aria-pressed", String(b.dataset.mode === next.mode));
      get("description").textContent = offline ? "On this Mac only — no AI, no network. Commands, task status and your saved notes." : "Questions Cooper can't answer go to the AI you pick, only after you say yes.";
      get("device").hidden = !next.onDevice;
      get("agent").replaceChildren(new Option("None", ""), ...next.agents.map(a => new Option(a.name, a.id)));
      get("agent").value = next.agent || "";
      get("agent").disabled = offline || !next.agents.length;
      get("connect").hidden = !!next.agents.length;
      get("unavailable").textContent = offline && !next.onDevice ? "Offline mode can’t listen on this Mac because on-device speech is unavailable." : next.speechAvailable === false ? "Speech recognition is unavailable." : "";
    } catch (err) {
      if (v === view) { status = null; get("error").textContent = err.message; }
    } finally { if (v === view) { busy = false; controls(); } }
  }
  async function refreshNotes() {
    const version = ++notesVersion, v = view;
    try {
      const notes = await relay.call("cooperNotes");
      if (v !== view || version !== notesVersion) return;
      const rows = notes.map(note => {
        const form = document.createElement("form");
        form.innerHTML = '<span class="cooper-kind"></span><input required><button>Save</button><button type="button">Delete</button>';
        const [tag, input, , del] = form.children;
        tag.textContent = note.kind;
        input.value = note.text;
        input.setAttribute("aria-label", "Edit " + note.kind);
        form.onsubmit = e => {
          e.preventDefault();
          if (input.value.trim()) mutate(form, "cooperNoteUpdate", {id: note.id, text: input.value.trim()});
        };
        del.onclick = () => { if (confirm("Delete this " + note.kind + "?")) mutate(form, "cooperNoteDelete", {id: note.id}); };
        return form;
      });
      get("list").replaceChildren(...rows);
      if (!rows.length) get("list").textContent = "No saved notes.";
    } catch (err) { if (v === view) get("error").textContent = err.message; }
  }
  async function mutate(form, method, params) {
    if (form.inert) return;
    const v = view;
    form.inert = true;
    try {
      await relay.call(method, params);
      if (v !== view) return;
      if (method === "cooperNoteAdd") form.reset();
      await refreshNotes();
      if (v === view) { form.inert = false; get("add").querySelector("input").focus(); }
    } catch (err) { if (v === view) get("error").textContent = err.message; }
    finally { form.inert = false; }
  }
  get("add").onsubmit = e => {
    e.preventDefault();
    const [kind, input] = e.target.elements;
    if (input.value.trim()) mutate(e.target, "cooperNoteAdd", {kind: kind.value, text: input.value.trim()});
  };
  get("mode").onclick = e => { if (e.target.dataset.mode) settings({mode: e.target.dataset.mode}); };
  get("agent").onchange = e => settings({agent: e.target.value});
  get("call").onclick = () => {
    if (session || get("call").disabled) return;
    session = {};
    get("error").textContent = get("handoff").textContent = get("log").textContent = "";
    get("empty").hidden = false;
    get("handoff").hidden = get("call").hidden = true;
    get("end").hidden = false;
    controls();
    get("end").focus();
    listen(session);
  };
  get("end").onclick = () => end("Call ended");
  get("close").onclick = () => end("Mic off", true);
  function toggle() {
    if (panel.open) return end("Mic off", true);
    if (modalOpen() || $("voice-mode")?.open) return;
    opener = document.activeElement;
    status = null;
    get("route").textContent = "Checking connection…";
    get("empty").hidden = false;
    get("handoff").hidden = true;
    get("log").textContent = get("error").textContent = "";
    state("idle", "Mic off");
    panel.showModal();
    entry.setAttribute("aria-expanded", "true");
    settings();
    refreshNotes();
  }
  entry.onclick = toggle;
  panel.oncancel = e => { e.preventDefault(); end("Mic off", true); };
  document.addEventListener("keydown", e => {
    const key = e.key.toLowerCase();
    if (e.metaKey && e.shiftKey && key === "c") {
      e.preventDefault();
      if (!e.repeat) toggle();
    }
    if (panel.open && (key === "escape" || e.metaKey && (["n","1","2","3","4","5"].includes(key) || e.shiftKey && key === "v"))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (key === "escape") end("Mic off", true);
    }
  }, true);
  function leave() { if (panel.open) end("Mic off", true); }
  document.addEventListener("visibilitychange", () => { if (document.hidden) leave(); });
  window.addEventListener("pagehide", leave);
  window.addEventListener("blur", () => { if (session) leave(); });
})();
