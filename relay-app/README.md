# Relay — Mac app

Relay coordinates the AI agents already on your Mac. Write one brief; Relay plans the steps, hands each one to an agent, streams the work into one thread, and saves the process as a reusable workflow. There's no server and no API keys: every agent runs under its own install and sign-in.

The three-column workspace keeps Home, Workflows and Settings on the left, a floating composer in the conversation, and setup cards on the right in this order: Mode, Working folder, AI agents, System, AI usage. Skills and connected agents are available from Settings. Roles can be edited directly in the agent cards. The folder card distinguishes the recorded run folder from a changed selection for the next run.

System readings are sampled natively every five seconds while the window is visible: whole-Mac CPU, active + wired + compressed RAM, Relay's own resident memory, and available disk space. Relay process memory excludes WebView and agent processes. Browser preview cannot read these values and labels them unavailable.

AI usage comes only from provider output: Claude Code result usage and cost estimate, Codex `turn.completed` usage, Gemini result stats, and Ollama completion counts. Missing values say “not reported.” Claude's reported cost is an API-equivalent estimate, not a subscription balance or a billed total. Counts cover the current thread: every step, delegated helper steps, the planner's call, and attempts replaced by Retry (each counted once). Failed calls that never reported usage stay "not reported", never zero. Relay can't see plan allowances or reset times; it doesn't estimate them. Optional persisted usage fields keep older thread files readable.

## Attaching files

Use the paperclip in the composer, or drag files onto it: images, videos, PDFs, Word documents, text, CSV or code (up to 20 files, 2 GB each). Relay works on its own copy. It pulls out the text of documents and stills from videos, so every agent gets something it can use. Claude Code, Codex and Gemini CLI can open the files. Apple on-device and Ollama get the documents' text. Audio has no transcript yet.

## Preview and comment

When a task builds a website, its run shows **Preview** (and HTML file cards show **Preview** too). It opens in its own window: click **Comment**, click any part of the page and say what should change. Comments collect on the task with a screenshot of the spot. **Send N changes** hands them to Claude Code or Codex as one follow-up that edits the same files, and the preview reloads when it's done. For apps with a dev server, open **Preview** and enter its local address (e.g. `http://localhost:3000`). Previewed pages never run inside Relay's own window.

## Build and run

```bash
./build.sh            # → dist/Relay.app (needs only Apple's command line tools)
open dist/Relay.app
```

To keep it: drag `dist/Relay.app` into Applications.

## Agents

| Agent | How Relay uses it |
|---|---|
| Claude Code (`claude`) | Runs headless with streaming JSON, in the chosen folder |
| Codex (`codex`) | `codex exec --json` with a matching sandbox |
| Gemini CLI (`gemini`) | `--output-format stream-json` |
| Apple on-device | `FoundationModels`, inside Relay (needs Apple Intelligence) |
| Ollama | Local server on port 11434 |
| ChatGPT, Claude, Manus, Cardboard, Freebuff apps | Handoff: copies the brief, opens the app, waits for you to paste the answer |

Access levels map to each agent's own controls, and the picker shows what each agent really allows and whether the agent enforces it. **Run commands** never gives Codex full disk access (it stays in its folder sandbox), but Claude Code and Gemini CLI commands run as your Mac user. Agents are started with a clean environment (no API-key or base-URL variables inherited from whatever launched Relay), so they use their own logins and settings. See [PROVIDER_INTEGRATION.md](PROVIDER_INTEGRATION.md) for the full matrix, sign-in states, supported versions and the live-test steps.

## Where things live

- `Sources/` — Swift: app window and menus (`main.swift`), JS bridge (`Bridge.swift`), agent detection and adapters (`Agents.swift`), planning and runs (`Orchestrator.swift`), storage (`Store.swift`).
- `web/` — the interface (HTML/CSS/JS, no build step). Opened in a normal browser it runs a labelled demo mode.
- Data: `~/Library/Application Support/Relay/` (`state.json`, `threads/`, and `workspace/<task>/` when no project folder is chosen).

## Tests

```bash
tests/run-autotest.sh      # exits 0 only if the whole suite completes with no failed assertion
tests/check-runner.sh      # proves the runner fails on a failed assertion, crash, missing marker or hang
```

This builds the app, starts it with a stand-in Claude Code CLI (`tests/fake-claude`) and a throwaway data folder, and drives the real UI through `tests/autotest.js`: planning, streaming, handoffs between steps, follow-ups with session resume (and the fallback when a session is gone or settings changed), plan review, errors, retry with earlier attempts kept, files written to a folder with spaces and accents, read-only enforcement flags, stop killing child processes, sign-in states (signed out, unreadable, API key, subscription), interrupted runs after a restart, any-AI agents and delegation. Screenshots land in `/tmp/relay-test/shots`. The test hooks only switch on when `RELAY_AUTOTEST` is set.
