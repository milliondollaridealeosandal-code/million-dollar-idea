# Relay — end-to-end design (desktop app)

Relay is a Mac app that coordinates the AI agents already on your computer. You write one brief. Relay plans the work, hands each step to the right local agent (Claude Code, Codex, Gemini CLI, Apple's on-device model, Ollama), streams every handoff into one thread, and saves the process as a reusable workflow.

**Nobody pays Relay anything.** Relay has no server, no API keys and no model bill. Each agent runs under the user's own install and sign-in, the same way Cardboard works with the AI on your system.

## 1. What "fully functional" means

1. Open Relay.app. It finds the agents installed on the Mac and shows what's ready: *Installed · Signed in*, *Installed · needs sign-in*, or *Not installed (how to get it)*.
2. Pick a mode (Research, Code, MVP, Launch, Marketing), optionally pick a **project folder**, and write a brief.
3. Press **Run**. Relay makes a plan (a list of steps, each with an agent and a role), shows it, and runs it. Every step's output streams live into the thread.
4. Coding steps work inside the chosen project folder. Research steps can search the web through the agent's own tools.
5. Save a run as a **workflow**, edit its steps, and run it again on a new brief.
6. **Skills** are instructions that are actually injected into the agents' prompts.
7. Apps with no command line (ChatGPT, Claude desktop, Manus Studio, Cardboard) get a **handoff**: Relay prepares the brief, copies it, and opens the app.
8. Everything is saved on the Mac: threads, workflows, skills and settings.

## 2. Architecture

```
Relay.app  (Swift · AppKit · WKWebView)
├── Web UI (the existing agent-workbench HTML/CSS/JS, bundled)
│      window.relay.call(method, params)  ──►  Swift bridge
│      window.relay.on(event)             ◄──  streamed events
├── AgentRegistry ... finds the agent CLIs and apps, checks versions and sign-in
├── Orchestrator .... plan → steps → handoffs → review; one run at a time per thread
├── Adapters ........ ClaudeCode · Codex · GeminiCLI · AppleOnDevice · Ollama · AppHandoff
└── Store ........... ~/Library/Application Support/Relay/  (JSON files)
```

- **Swift, not Electron:** this keeps the app small and native, and it builds with the Apple tools already on the Mac (no Node needed). The current UI is reused as-is inside a WebView.
- **Bridge:** JavaScript calls Swift through `WKScriptMessageHandlerWithReply` (async request/response). Swift pushes run events back into the page.

## 3. Local agents (adapters)

| Agent | How Relay drives it | Streaming | Notes |
|---|---|---|---|
| **Claude Code** (`claude`) | `claude -p --output-format stream-json --verbose --include-partial-messages --append-system-prompt <role + skills> [--model] [--permission-mode] [--resume <session>]`, run in the project folder | ✅ JSON lines | Uses the user's own Claude login. Found on this Mac (2.1.300). |
| **Codex CLI** (`codex`) | `codex exec --json <prompt>` in the project folder | ✅ JSON lines | Uses the user's ChatGPT sign-in. Relay shows the install steps if it's missing. |
| **Gemini CLI** (`gemini`) | `gemini -p <prompt> --output-format stream-json` | ✅ | Free tier with a Google sign-in. |
| **Apple on-device** | `FoundationModels` framework, inside Relay | ✅ | Free, private and offline. Good for planning, summaries and rewrites. Needs Apple Intelligence turned on. |
| **Ollama** | `http://localhost:11434/api/chat` when Ollama is running | ✅ | Any local model the user has pulled. |
| **App handoff** | Copies the brief and runs `open -a "ChatGPT"`, "Claude", "Manus Studio" or "Cardboard" | — | For apps without a command line. The step waits until the user pastes the result back or marks it done. |
| **Freebuff** | Handoff only (its terms forbid relaying it) | — | Same as App handoff. |

Each adapter implements one interface: `detect() → status`, `run(step, context, onEvent) → result`, `cancel()`. Adding a new local agent means adding one adapter file.

## 4. How a run works

1. **Plan.** If the user picked a workflow, its steps are the plan. If not, the **planner agent** (default: Apple on-device, else Claude Code in read-only mode) reads the brief, the mode and the ready agents, and returns JSON steps: `{agent, role, instruction}`. If the plan can't be parsed, Relay falls back to the mode's default route.
2. **Review the plan** (setting: *review first* or *auto-run*). The user can reorder steps, change an agent, or delete a step.
3. **Execute** steps in order. Each step gets:
   - a system prompt made from the agent's **role** and its **enabled skills**
   - a handoff message with the brief, the plan, the outputs of earlier steps (trimmed to fit), and this step's instruction
   - the project folder as its working directory (coding agents)
   - a **permission level** chosen by the user for each project: *Read only* (no file edits), *Edit files* (edits allowed, no shell), or *Full* (edits and commands). Relay maps these to each agent's own flags.
4. **Stream** events into the thread: `step.started`, `text`, `tool` (for example "Read src/app.ts" or "Web search: …"), `step.finished`, `step.failed`, `run.finished`.
5. **Controls:** Stop (ends the agent process), Retry step, Skip step, and Continue (a follow-up message that resumes the last agent's session).
6. **Save** the whole thread to disk after every step.

## 5. Data on disk

`~/Library/Application Support/Relay/`

| File | Contents |
|---|---|
| `settings.json` | name, default agents, roles, planner choice, permission defaults |
| `skills.json` | built-in skill overrides, custom skills, on/off state |
| `workflows.json` | built-in overrides and custom workflows (`steps: [{agent, role, instruction}]`) |
| `projects.json` | project folders and their permission levels |
| `threads/<id>.json` | the brief, plan, steps, outputs, tool events, agent session ids, timestamps |

Nothing leaves the Mac except what each agent itself sends to its own provider.

## 6. Built-in content

- **Roles:** Planner, Research analyst, Builder, Reviewer, Writer, Document architect.
- **Skills:** Research analyst, PDF architect, Code review, MVP planner, Launch planner (real instructions).
- **Workflows:**
  - Research → brief: plan → research (Claude Code with web tools) → cross-check → write the brief as Markdown, then PDF in the project folder
  - Idea → MVP plan: problem → scope → core flow → build tickets
  - Launch week: audience → positioning → assets → calendar
  - Code change: plan → build (Claude Code or Codex, edits) → review (the other agent, read-only)

## 7. Safety

- Agents run only inside the folder the user chose, at the permission level the user set. The default is *Read only*.
- Relay never reads or stores anyone's tokens or passwords. Each CLI keeps its own login.
- Output is shown as sanitized Markdown, and Stop always ends the process tree.
- Handoffs never send anything automatically. The user pastes the brief and runs it themselves.

## 8. Build order

1. Swift app shell: window, WebView, bundled UI, bridge, store. Build script → `Relay.app`.
2. AgentRegistry and adapters: Claude Code first (it's installed and testable), then Apple on-device, Codex, Gemini, Ollama and handoff.
3. Orchestrator: plan, run, stream, stop and retry, saved threads.
4. UI wiring: the Work thread, project picker, agent status on Connections, workflows that run, real skills, thread history.
5. Test end to end on this Mac with Claude Code, then package it (app icon, `Relay.app` in `dist/`).
