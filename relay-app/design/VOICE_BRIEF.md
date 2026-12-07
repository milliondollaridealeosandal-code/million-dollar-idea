# Relay voice assistant: design and build brief (for the UI)

You are designing and building the **voice assistant** for Relay, a Mac app (Swift + WKWebView) whose UI is plain HTML/CSS/JS in `web/` (no framework, no build step). Read `web/index.html`, `web/app.js`, `web/workspace.css`, `web/theme.css` and `BRIDGE_API.md` first. Keep Relay's current look: dark charcoal and green glass with lime accents, rounded glass surfaces, native system fonts, a three-column layout and a floating composer.

## The reference animation
`design/voice-reference/orb-1.png`, `orb-2.png` and `orb-3.png` are frames of the animation to use. It's a **glowing glass orb** on black:
- a bright cyan/teal rim with a soft outer glow;
- translucent bands of blue and violet that sweep and rotate around inside the sphere, like a slowly turning glass bubble;
- small pink and white sparkles drifting in the centre;
- the whole thing slowly rotating, with the bands changing.
Recreate it in the browser: canvas 2D or WebGL, or layered CSS. No video files, no external libraries, no network. It must stay smooth at 60 fps, use little CPU when idle, and respect `prefers-reduced-motion` with a gentle static glow.

## What to build
1. **Entry.** A microphone button in the composer tools (next to Attach) and the shortcut ⌘⇧V open voice mode.
2. **Voice mode** is a full-window overlay over the Relay window. It keeps this design **the whole time voice is open**:
   - the orb, large and centred, on a deep dark background with a faint green/teal ambient glow that matches Relay;
   - the orb reacts to the voice: it pulses and brightens with `level` (0–1) while listening, turns slowly while thinking, and ripples in rhythm while speaking;
   - a state line under the orb: "Listening…", "Thinking…", "Speaking…", "Tap the orb to talk";
   - a live transcript: the user's words appear as they speak (partial text, then final), and the assistant's reply under it, short and readable (2–4 lines, scrollable);
   - **an agent option**: a pill at the top, "Answer with ▾", choosing which AI answers: **Auto (Relay plans)**, Claude Code, Codex, Gemini CLI, Manus, Apple on-device. List only the agents that are ready (`agents` in app.js with `ready && canRun`). Remember the choice in `state.voiceAgent`;
   - controls at the bottom: a mute/unmute mic button, a "Stop speaking" button while speaking, a "Show in thread" link once a task exists, and **End** (Esc also closes).
   - Tapping the orb starts or stops listening.
3. **Flow.** Listening → when the user stops talking (the final transcript arrives) → send it as a task: call the existing `runTask` path or `relay.call("startRun", …)` with the chosen agent (Auto = the normal route and planner; a single agent = `readyAgents: [agent]`, `planner: "none"`, one fallback step for that agent). Then show "Thinking…" while the run is live, and when it finishes call `voiceSpeak` with a short spoken version: the first 2–3 sentences of the final step's output with Markdown removed. Then go back to listening (hands-free) unless the mic is muted. A follow-up in the same voice session goes into the same thread.
4. **Errors.** If the microphone or speech recognition isn't allowed, show a clear card with the reason from the bridge and a button that calls `voiceOpenSettings`. If no agent is ready, say so.
5. **Accessibility.** The overlay is a dialog: focus moves into it, Tab is trapped, Esc closes it, the state line is `aria-live`, and the controls have labels.

## Native bridge (Claude is building this in Swift; use exactly these)
- `relay.call("voiceStatus")` → `{ available, micPermission: "granted"|"denied"|"notDetermined", speechPermission: same, onDevice: bool, reason? }`
- `relay.call("voiceStart", { locale? })` → starts listening (asks for permission the first time). Throws with a readable message if it can't.
- `relay.call("voiceStop")` → stops listening; the last result arrives as `final`.
- `relay.call("voiceSpeak", { text })` → speaks the text with the system voice. `relay.call("voiceStopSpeaking")`.
- `relay.call("voiceOpenSettings", { pane: "microphone"|"speech" })`.
- Events through `relay.on`: `{ type: "voice", event: "level", level }` (about 20 a second while listening), `{ type: "voice", event: "partial", text }`, `{ type: "voice", event: "final", text }` (after about 1.2 s of silence, or on stop), `{ type: "voice", event: "state", state: "listening"|"idle"|"speaking" }`, `{ type: "voice", event: "error", message }`.

## Files
Put the voice UI in **new files**: `web/voice.js` and `web/voice.css`, loaded from `web/index.html`. Keep changes to `app.js` and `index.html` minimal: the mic button, the shortcut and the script/style tags. Use `relay`, `agents`, `state`, `persist`, `esc`, `toast` and `currentThread` from app.js. Don't edit anything in `Sources/`, `tests/` or the docs except one short section on voice in `README.md`. Check JavaScript syntax when you're done.

When you finish, reply with: the files you changed, how the orb is drawn, and anything you want from the native side.
