# Relay — Mac app

Relay coordinates the AI agents already on your Mac. Write one brief; Relay plans the steps, hands each one to an agent, streams the work into one thread, and saves the process as a reusable workflow. There's no server and no API keys: every agent runs under its own install and sign-in.

The design is in [`../agent-workbench/RELAY_DESIGN.md`](../agent-workbench/RELAY_DESIGN.md).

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

Access levels map to each agent's own controls: **Read only** (no edits or commands), **Edit files** (no commands), **Full**. Agents are started with a clean environment, so they use their own logins.

## Where things live

- `Sources/` — Swift: app window and menus (`main.swift`), JS bridge (`Bridge.swift`), agent detection and adapters (`Agents.swift`), planning and runs (`Orchestrator.swift`), storage (`Store.swift`).
- `web/` — the interface (HTML/CSS/JS, no build step). Opened in a normal browser it runs a labelled demo mode.
- Data: `~/Library/Application Support/Relay/` (`state.json`, `threads/`, and `workspace/<task>/` when no project folder is chosen).

## Tests

```bash
tests/run-autotest.sh
```

This builds the app, starts it with a stand-in Claude Code CLI (`tests/fake-claude`) and a throwaway data folder, and drives the real UI through `tests/autotest.js`: planning, streaming, handoffs between steps, follow-ups, plan review, errors, retry, stop, and workflows. Screenshots land in `/tmp/relay-test/shots`. The test hooks only switch on when `RELAY_AUTOTEST` is set.
