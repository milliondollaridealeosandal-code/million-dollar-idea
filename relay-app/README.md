# Relay — Mac app

Relay coordinates the AI agents already on your Mac. Write one brief; Relay plans the steps, hands each one to an agent, streams the work into one thread, and saves the process as a reusable workflow. There's no server and no API keys: every agent runs under its own install and sign-in.

The three-column workspace keeps Home, Workflows and Settings on the left, a floating composer in the conversation, and setup cards on the right in this order: Mode, Working folder, AI agents, System, AI usage. Skills and connected agents are available from Settings. Roles can be edited directly in the agent cards. The folder card distinguishes the recorded run folder from a changed selection for the next run.

System readings are sampled natively every five seconds while the window is visible: whole-Mac CPU, active + wired + compressed RAM, Relay's own resident memory, and available disk space. Relay process memory excludes WebView and agent processes. Browser preview cannot read these values and labels them unavailable.

AI usage comes only from provider output: Claude Code result usage and cost estimate, Codex `turn.completed` usage, Gemini result stats, and Ollama completion counts. Missing values say “not reported.” Claude's reported cost is an API-equivalent estimate, not a subscription balance or a billed total. Counts cover the current thread: every step, delegated helper steps, the planner's call, and attempts replaced by Retry (each counted once). Failed calls that never reported usage stay "not reported", never zero. Relay can't see plan allowances or reset times; it doesn't estimate them. Optional persisted usage fields keep older thread files readable.

## Attaching files

Use the paperclip in the composer, or drag files onto it: images, videos, PDFs, Word documents, text, CSV or code (up to 20 files, 2 GB each). Relay works on its own copy. It pulls out the text of documents and stills from videos, so every agent gets something it can use. Claude Code, Codex and Gemini CLI can open the files. Apple on-device and Ollama get the documents' text. Audio has no transcript yet.

## Preview and comment

When a task builds a website, **Preview** opens it in a separate window. Switch **Browse → Edit**, select an element, describe the change, and **Add change**. The native panel lets you edit/remove queued requests, choose a connected coding agent and explicit file access, then **Apply** changes to the original task's source folder. The floating outline follows scroll/resize; Escape clears selection while keeping your draft. Short/narrow windows use a bottom panel. Browse restores normal page interaction, and **Open in browser** remains available.

Applying runs the agent against source files; it does not pretend that temporary DOM changes are saved. The run and queue reservation are saved together, preventing duplicate Apply. Confirmed file changes mark requests applied and reload the preview. Failed, stopped, blocked, or unverified changes keep requests available for retry. Read-only access is never silently upgraded. Local dev-server previews are pinned to the task's recorded source folder when opened. The preview has no main Relay bridge or shared storage; its isolated selection channel accepts main-frame, bounded context only. Form values are omitted and form areas are not captured.

## Desktop apps through your accounts

App steps don't have to be copy and paste:
- **ChatGPT:** steps run with Codex on the same ChatGPT account.
- **Claude:** steps run with Claude Code on the same Claude account.
- **Manus:** steps run through Manus's official API after you connect an API key. The key is kept in your Keychain, and tasks use your Manus credits.
- **Cardboard:** steps run with Claude Code or Codex using Cardboard's own agent tools. Install them first in Cardboard via File › Install Agent Tools….
- **Freebuff:** stays copy and paste.

Each app's card shows **Automatic** or **Copy and paste**, and you can switch between them.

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

## Voice mode

Click the microphone beside Attach or press ⌘⇧V to talk. Choose **Answer with** to use Relay’s usual route or a ready agent. Relay sends each finished utterance to the same thread, reads a short reply aloud, then listens again. Use **Show in thread** to review a plan or read the full answer. **End** or Esc closes voice mode.
