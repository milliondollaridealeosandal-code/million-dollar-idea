// The panel owns one conversation at a time. Native runs continue after End.
(() => {
  const panel = document.createElement("section");
  panel.id = "voice-mode";
  panel.setAttribute("aria-label", "Relay voice assistant");
  panel.setAttribute("role", "region");
  Object.defineProperty(panel, "open", { get: () => panel.hasAttribute("open") });
  panel.innerHTML = `
    <button class="voice-orb" aria-label="Tap to talk" title="Tap to talk">
      <span class="voice-glass" aria-hidden="true"><i class="voice-band"></i><i class="voice-band second"></i><i class="voice-stars"></i></span>
    </button>
    <div class="voice-card">
      <header><h2 aria-live="polite" aria-atomic="true">Tap to talk</h2><button class="voice-end" aria-label="End voice mode" title="End voice mode">×</button></header>
      <label class="voice-picker">Answer with <select aria-label="Answer with"></select></label>
      <div class="voice-transcript" hidden><p class="voice-user"></p><button class="voice-answer" title="Expand reply" aria-expanded="false"></button></div>
      <div class="voice-error" hidden><span role="alert"></span><button hidden>Open Settings</button></div>
      <footer><button class="voice-mute"></button><button class="voice-stop">Stop speaking</button><button class="voice-thread">Show in thread</button></footer>
    </div>`;
  document.body.append(panel);
  const el = selector => panel.querySelector(selector);
  const picker = el("select"), orb = el(".voice-orb"), line = el("h2");
  const transcript = el(".voice-transcript"), user = el(".voice-user"), answer = el(".voice-answer");
  const card = el(".voice-error"), settings = el(".voice-error button");
  const mute = el(".voice-mute"), stop = el(".voice-stop"), thread = el(".voice-thread");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  // One paint of the star field. Its parent rotates as a single layer.
  const stars = el(".voice-stars");
  for (let i = 0; i < 38; i++) {
    const star = document.createElement("b");
    const angle = i * 2.4, radius = Math.sqrt(i / 38) * 46;
    const size = i % 7 === 0 ? 2 : 1;
    star.style.cssText = `left:${50 + Math.cos(angle) * radius}%;top:${50 + Math.sin(angle) * radius}%;width:${size}px;height:${size}px;opacity:${.3 + (i % 6) / 10}`;
    stars.append(star);
  }
  let session;
  const composer = document.querySelector(".composer-wrap");
  const sidebar = $("sidebar");
  function positionPanel() {
    const composerRect = composer.getBoundingClientRect();
    panel.style.left = `${Math.round(sidebar.getBoundingClientRect().right + 12)}px`;
    panel.style.bottom = `${composerRect.height ? innerHeight - composerRect.top + 10 : 18}px`;
  }
  const layout = new ResizeObserver(positionPanel);

  let frame = 0, level = 0, pitch = 0, targetLevel = 0, targetPitch = 0;
  let lastFrame = 0, lastSample = 0, rotation = 0, drift = 0;
  const clamp = n => Math.max(0, Math.min(1, Number(n) || 0));
  function paintSignal() {
    panel.style.setProperty("--voice-level", level.toFixed(3));
    panel.style.setProperty("--voice-pitch", pitch.toFixed(3));
  }
  function animate(now) {
    const dt = Math.min(64, now - lastFrame);
    lastFrame = now;
    if (now - lastSample > 400) targetLevel = targetPitch = 0;
    const blend = 1 - Math.exp(-dt / 95);
    level += (targetLevel - level) * blend;
    pitch += (targetPitch - pitch) * blend;
    rotation = (rotation + dt * (.012 * level + .10 * pitch)) % 360;
    drift = (drift + dt * .07 * level) % 360;
    panel.style.setProperty("--voice-angle", rotation.toFixed(2) + "deg");
    panel.style.setProperty("--star-angle", drift.toFixed(2) + "deg");
    if (level + pitch + targetLevel + targetPitch < .002) {
      level = pitch = frame = 0;
    } else frame = requestAnimationFrame(animate);
    paintSignal();
  }
  function resetSignal() {
    cancelAnimationFrame(frame);
    level = pitch = frame = targetLevel = targetPitch = 0;
    paintSignal();
  }
  reduced.addEventListener("change", resetSignal);
  function sample(event) {
    const expected = event.source === "assistant" ? "speaking" : "listening";
    if (panel.dataset.phase !== expected) return;
    targetLevel = clamp(event.level);
    targetPitch = targetLevel && event.pitch !== 0 ? clamp(event.pitchLevel) : 0;
    lastSample = performance.now();
    if (reduced.matches) {
      level = targetLevel; pitch = targetPitch; paintSignal();
    } else if (!frame && (targetLevel || targetPitch)) {
      lastFrame = lastSample;
      frame = requestAnimationFrame(animate);
    }
  }
  answer.onclick = () => {
    const expanded = answer.getAttribute("aria-expanded") !== "true";
    answer.setAttribute("aria-expanded", String(expanded));
    answer.title = expanded ? "Collapse reply" : "Expand reply";
  };
  // Serialize capture changes across permission prompts and quick close/reopen.
  let capture = Promise.resolve();
  function captureCall(fn) {
    const result = capture.then(fn);
    capture = result.catch(() => {});
    return result;
  }

  function phase(value) {
    panel.dataset.phase = value;
    line.textContent = { idle: "Tap to talk", listening: "Listening…", thinking: "Thinking…", speaking: "Speaking…" }[value];
    orb.setAttribute("aria-disabled", String(value === "thinking" || value === "speaking"));
    orb.setAttribute("aria-label", value === "listening" ? "Stop listening" : "Start listening");
    stop.hidden = value !== "speaking";
    orb.title = orb.getAttribute("aria-label");
    resetSignal();
  }
  function micLabel() {
    mute.textContent = session.muted ? "Unmute mic" : "Mute mic";
    mute.setAttribute("aria-pressed", String(session.muted));
  }
  function problem(message, pane) {
    card.hidden = !message;
    panel.toggleAttribute("data-error", !!message);
    el(".voice-error span").textContent = message || "";
    settings.hidden = !pane;
    settings.dataset.pane = pane || "";
  }
  function denied(status) {
    if (status.micPermission === "denied") return "microphone";
    if (status.speechPermission === "denied") return "speech";
  }
  async function listen(s) {
    if (s !== session || s.capturing || panel.dataset.phase !== "idle" || s.muted) return;
    s.capturing = true;
    s.started = false;
    s.stopping = false;
    problem("");
    try {
      const status = await relay.call("voiceStatus");
      if (s !== session || !s.capturing) return;
      const pane = denied(status);
      if (pane || !status.available) {
        s.capturing = false;
        problem(status.reason || (pane ? "Allow access in System Settings to talk to Relay." : "Speech recognition is unavailable."), pane);
        return;
      }
      if (!usableRoute().length) throw new Error("No agents are ready for this route. Choose a ready agent or open Agents to set one up.");
      phase("listening");
      await captureCall(async () => {
        if (s !== session || !s.capturing || s.stopping) return;
        s.started = true;
        await relay.call("voiceStart");
      });
    } catch (err) {
      if (s !== session || !s.capturing) return;
      s.capturing = false;
      phase("idle");
      problem(err.message);
      const status = await relay.call("voiceStatus").catch(() => ({}));
      if (s === session && !s.capturing && denied(status)) problem(status.reason || err.message, denied(status));
    }
  }

  function usableRoute() {
    if (picker.value === "auto") return agents.some(a => a.ready && a.canRun) ? routeAgents() : [];
    return agents.some(a => a.id === picker.value && a.ready && a.canRun) ? [picker.value] : [];
  }
  function spokenReply(output) {
    const container = document.createElement("div");
    container.innerHTML = RelayMarkdown.render(output);
    container.querySelectorAll("pre").forEach(node => node.remove());
    container.querySelectorAll("br, p, li, td, th, h1, h2, h3, h4, h5, h6").forEach(node => node.after(" "));
    const plain = container.textContent.replace(/\s+/g, " ").trim();
    const sentences = [...new Intl.Segmenter(undefined, { granularity: "sentence" }).segment(plain)];
    const short = sentences.slice(0, 3).map(s => s.segment).join("").trim();
    return short.length > 520 ? short.slice(0, 519).replace(/\s+\S*$/, "") + "…" : short;
  }
  function inspectRun(s, snapshot) {
    const run = snapshot?.runs.find(item => item.id === s.runId);
    if (!run || session !== s) return;
    if (run.status === "awaiting_approval" || run.steps.some(step => step.status === "waiting")) {
      answer.textContent = "Open the thread to continue this task.";
      return;
    }
    if (!["done", "cancelled", "failed"].includes(run.status)) return;
    s.runId = null;
    if (run.status !== "done") {
      phase("idle");
      problem(run.error || (run.status === "cancelled" ? "Task cancelled." : "The task failed."));
      return;
    }
    const output = run.steps.filter(step => step.status === "done").at(-1)?.output;
    answer.textContent = spokenReply(output) || "The task is complete. See the thread for details.";
    transcript.scrollTop = transcript.scrollHeight;
    phase("speaking");
    relay.call("voiceSpeak", { text: answer.textContent }).catch(err => {
      if (session === s && panel.dataset.phase === "speaking") { phase("idle"); problem(err.message); }
    });
  }
  async function submit(s, brief) {
    phase("thinking");
    answer.setAttribute("aria-expanded", "false");
    answer.title = "Expand reply";
    user.textContent = brief;
    answer.textContent = "";
    transcript.hidden = false;
    try {
      const route = usableRoute();
      if (!route.length) throw new Error("No agents are ready for this route.");
      const params = taskParams(brief, route);
      params.fallbackPlan = resolveSteps(MODES[s.mode].fallback, route);
      params.threadId = s.threadId;
      params.mode = s.mode;
      params.projectPath = s.projectPath;
      if (picker.value !== "auto") {
        params.planner = "none";
        params.workflow = null;
        params.fallbackPlan = [{ agent: route[0], role: roleFor(route[0]), instruction: "Answer the user's request." }];
      }
      const result = await relay.call("startRun", params);
      if (session !== s) return;
      s.threadId = result.threadId;
      s.runId = result.runId;
      thread.hidden = false;
      const snapshot = await relay.call("getThread", { id: result.threadId });
      if (session !== s) return;
      if (currentThread?.id === result.threadId || (!currentThread && !params.threadId)) {
        currentThread = snapshot;
        renderComposer();
        renderThread();
        renderRecent();
      }
      inspectRun(s, snapshot);
    } catch (err) {
      if (session === s) { phase("idle"); problem(err.message); }
    }
  }

  relay.on(event => {
    const s = session;
    if (!s) return;
    if (event.type === "thread" && s.runId && event.thread.id === s.threadId) inspectRun(s, event.thread);
    if (event.type !== "voice") return;
    if (event.event === "level") return sample(event);
    if (event.event === "state" && event.state === "idle" && panel.dataset.phase === "speaking" && s.speechStarted) {
      s.speechStarted = false;
      phase("idle");
      listen(s);
    } else if (event.event === "state" && event.state === "speaking" && panel.dataset.phase === "speaking") {
      s.speechStarted = true;
    } else if (event.event === "error") {
      s.capturing = false;
      if (!s.runId) phase("idle");
      problem(event.message);
      relay.call("voiceStatus").then(status => {
        if (session === s && denied(status)) problem(event.message, denied(status));
      }).catch(() => {});
    } else if (s.capturing && panel.dataset.phase === "listening") {
      if (event.event === "state" && event.state === "idle") {
        s.capturing = false;
        phase("idle");
      }
      if (event.event === "partial") {
        transcript.hidden = false;
        user.textContent = event.text;
        answer.textContent = "";
        transcript.scrollTop = transcript.scrollHeight;
      }
      if (event.event === "final") {
        s.capturing = false;
        s.stopping = false;
        if (event.text.trim()) submit(s, event.text.trim());
        else phase("idle");
      }
    }
  });

  function stopCapture(s) {
    if (!s.started) {
      s.capturing = false;
      phase("idle");
      return;
    }
    if (s.stopping) return;
    s.stopping = true;
    captureCall(() => relay.call("voiceStop")).catch(err => {
      if (session === s) { s.stopping = s.capturing = false; phase("idle"); problem(err.message); }
    });
  }
  function end() {
    const s = session;
    if (!s) return;
    session = null;
    if (s.capturing) captureCall(() => relay.call("voiceStop")).catch(err => toast(err.message));
    if (panel.dataset.phase === "speaking") relay.call("voiceStopSpeaking").catch(err => toast(err.message));
    const restoreFocus = panel.contains(document.activeElement);
    panel.removeAttribute("open");
    $("open-voice").setAttribute("aria-expanded", "false");
    layout.disconnect();
    window.removeEventListener("resize", positionPanel);
    resetSignal();
    if (restoreFocus) s.opener?.focus();
  }
  function open() {
    if (session || modalOpen()) return;
    const s = session = { threadId: currentThread?.id || null, mode, projectPath: nextFolder() || null, opener: document.activeElement, muted: false };
    const choices = ["claude", "codex", "gemini", "manus", "apple"];
    picker.innerHTML = '<option value="auto">Auto (Relay plans)</option>' + choices.map(id => {
      const a = agents.find(a => a.id === id && a.ready && a.canRun);
      return a ? `<option value="${esc(id)}">${esc(a.name)}</option>` : "";
    }).join("");
    picker.value = [...picker.options].some(o => o.value === state.voiceAgent) ? state.voiceAgent : "auto";
    transcript.hidden = thread.hidden = true;
    user.textContent = answer.textContent = "";
    phase("idle"); micLabel(); problem("");
    panel.setAttribute("open", "");
    $("open-voice").setAttribute("aria-expanded", "true");
    positionPanel();
    layout.observe(composer);
    layout.observe(sidebar);
    window.addEventListener("resize", positionPanel);
    orb.focus();
    listen(s);
  }
  picker.onchange = () => {
    state.voiceAgent = picker.value;
    persist();
    if (panel.dataset.phase === "idle") listen(session);
  };
  settings.onclick = () => relay.call("voiceOpenSettings", { pane: settings.dataset.pane }).catch(err => problem(err.message, settings.dataset.pane));
  orb.onclick = () => {
    if (orb.getAttribute("aria-disabled") === "true") return;
    if (session.capturing) return stopCapture(session);
    session.muted = false;
    micLabel();
    listen(session);
  };
  mute.onclick = () => {
    const s = session;
    s.muted = !s.muted;
    micLabel();
    if (s.muted && s.capturing) {
      s.capturing = false;
      phase("idle");
      captureCall(() => relay.call("voiceStop")).catch(err => { if (session === s) problem(err.message); });
    } else if (!s.muted) listen(s);
  };
  stop.onclick = async () => {
    const s = session;
    try {
      await relay.call("voiceStopSpeaking");
      if (s === session && panel.dataset.phase === "speaking") {
        s.speechStarted = false;
        phase("idle"); listen(s);
      }
    } catch (err) { if (s === session) problem(err.message); }
  };
  thread.onclick = () => { const id = session.threadId; end(); openThread(id); };
  el(".voice-end").onclick = end;
  const entry = $("open-voice");
  entry.setAttribute("aria-controls", panel.id);
  entry.setAttribute("aria-expanded", "false");
  function toggle() { if (session) end(); else open(); }
  entry.onclick = toggle;
  document.addEventListener("keydown", event => {
    if (event.metaKey && event.shiftKey && event.key.toLowerCase() === "v" && !modalOpen()) {
      event.preventDefault();
      if (!event.repeat) toggle();
    } else if (session && event.key === "Escape" && panel.contains(document.activeElement) && !modalOpen()) {
      event.preventDefault();
      end();
    }
  });
})();
