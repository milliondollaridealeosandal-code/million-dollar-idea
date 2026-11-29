# Relay bridge API

The contract between the interface (`web/`, built in Codex) and the backend (`Sources/*.swift`).
If the backend changes, this file changes with it. If something here doesn't match what the app does, the code is the bug.

## How calls work

Relay.app injects `window.relay` before any page script runs.

```js
// Call the backend. Resolves with the result, rejects with an Error whose message is ready to show the user.
const result = await relay.call("methodName", { ...params });

// Listen for live updates. Returns a function that removes the listener.
const off = relay.on(event => { /* event.type: "thread" | "delta" | "replace" */ });

relay.native   // true inside Relay.app. Undefined in a plain browser (app.js then installs its demo bridge).
```

- Params and results are plain JSON. Times are milliseconds since 1970 (`Date.now()` style).
- Errors: every failure rejects with a short, user-facing sentence, e.g. `"Describe the outcome first."`. Show `err.message` as is.
- Calls run on the main thread and return quickly. Long work (agent runs) happens in the background and reports through events.
- Never call a method not listed here: it rejects with `"Unknown action: …"`.

## Data shapes

### Thread
One conversation. Each message the user sends starts a new **run** in the thread.
```ts
type Thread = {
  id: string;              // "thr_ab12cd34"
  title: string;           // first line of the first brief, ≤ 70 chars (renameable, ≤ 80)
  mode: string;            // research | code | mvp | launch | marketing
  projectPath?: string;    // folder the user chose, if any
  createdAt: number;
  updatedAt: number;
  runs: Run[];             // oldest first
};
```

### Run
```ts
type Run = {
  id: string;              // "run_ab12cd34"
  brief: string;           // what the user typed
  mode: string;
  status: "planning" | "awaiting_approval" | "running" | "done" | "failed" | "cancelled";
  permission: "read" | "edit" | "full";
  projectPath?: string;
  planSource: "planner" | "workflow" | "default";
  planNote?: string;       // e.g. "Planned by Claude Code." or why the default route was used
  workflowTitle?: string;  // set when a workflow drove the run
  steps: Step[];           // empty while status is "planning"
  startedAt: number;
  finishedAt?: number;
  error?: string;          // run-level summary: "Step 2 failed: …", "Relay couldn't make a plan.",
                           // or "Relay was closed while this was running. Retry a step to continue."
  workingFolder?: string;  // absolute path the agents worked in
  config?: object;         // the StartRunParams used; backend-internal, don't rely on it
};
```

### Step
```ts
type Step = {
  id: string;
  agent: string;           // agent id, see Agent ids below
  role: string;            // "Researcher", ≤ 40 chars
  instruction: string;     // ≤ 600 chars
  status: "pending" | "running" | "waiting" | "done" | "failed" | "skipped" | "cancelled";
                           // "waiting" = a desktop-app handoff waiting for the user to paste the answer
  output: string;          // Markdown. Final text once done; see "Live text" for while running
  tools: { kind: "tool" | "note" | "error"; label: string; at: number }[];
                           // activity feed, e.g. "Web search: habit apps", "Edited app.ts"
  sessionId?: string;      // the agent's own session id (Claude Code, Codex)
  model?: string;          // model the agent reported
  error?: string;          // user-facing reason, set when status is "failed"
  costUsd?: number;        // only when the agent reports it (Claude Code). Counts against the user's own plan.
  startedAt?: number;
  finishedAt?: number;
};
```

### ThreadSummary (sidebar list)
```ts
type ThreadSummary = { id: string; title: string; mode: string; status: Run["status"]; updatedAt: number };
```

### AgentStatus
```ts
type AgentStatus = {
  id: string;              // see Agent ids
  name: string;            // "Claude Code"
  maker: string;           // "Anthropic"
  kind: "cli" | "builtin" | "local-server" | "app";
  installed: boolean;
  ready: boolean;          // installed AND signed in / available — safe to put in a route
  canRun: boolean;         // true: Relay runs it and streams output. false: handoff app (copy, open, paste back)
  path?: string;           // where it was found
  version?: string;
  detail: string;          // one-line status, e.g. "Signed in · uses your Claude plan" or why it isn't ready
  installHint?: string;    // shell command to install it, e.g. "brew install gemini-cli"
  installURL?: string;     // web page with setup steps
};
```

### Agent ids
| id | What it is | Runs in Relay |
|---|---|---|
| `claude` | Claude Code CLI | yes |
| `codex` | OpenAI Codex CLI | yes |
| `gemini` | Gemini CLI | yes |
| `ollama` | Ollama local server | yes |
| `apple` | Apple on-device model (macOS 26+) | yes |
| `handoff:chatgpt` | ChatGPT app | handoff |
| `handoff:claude` | Claude app | handoff |
| `handoff:manus` | Manus app | handoff |
| `handoff:cardboard` | Cardboard app | handoff |
| `handoff:freebuff` | Freebuff app | handoff |

### PlanStep
```ts
type PlanStep = { agent: string; role: string; instruction: string };
```
In a workflow or the mode's default route, `agent` may also be `"auto"` (best available agent) or `"auto-2"` (a second, different agent, for review). The UI resolves these before sending; see `startRun`.

## Methods

### App and settings

**`appInfo`** → `{ version: string; dataFolder: string; userName: string }`
`userName` is the macOS full name, useful as the onboarding default.

**`getState`** → `string | null`
The UI's saved settings as a JSON string (parse it), or `null` on first launch. The backend never reads this; the shape belongs to the UI.

**`saveState`** `{ state: object }` → `true`
Saves the UI's settings object to `state.json`. Debounce it; it writes to disk each call.

**`detectAgents`** → `AgentStatus[]`
Checks every agent and app on the Mac. Takes 1–5 seconds (it runs `--version` and sign-in checks), so show a loading state and don't call it on every render.

**`pickFolder`** → `string | null`
Opens the macOS folder picker. Returns the absolute path, or `null` if cancelled.

### Threads

**`listThreads`** → `ThreadSummary[]`, newest first.

**`getThread`** `{ id }` → `Thread`
Always the freshest copy. A run that was live when Relay quit comes back as `failed` with a run `error`, and its running steps as `failed` with error `"Interrupted."`; Retry continues it.
Rejects: `"That thread no longer exists."`

**`renameThread`** `{ id, title }` → `true`. Emits a `thread` event. Empty titles are ignored.

**`deleteThread`** `{ id }` → `true`. Stops any run in it first, then deletes the file. No event; refresh `listThreads`.

### Running work

**`startRun`** `StartRunParams` → `{ threadId: string; runId: string }`
Starts a new run. Pass a `threadId` to follow up in an existing thread; omit it to start a new thread. It returns immediately; everything after that arrives as events.

```ts
type StartRunParams = {
  threadId?: string;            // follow-up in this thread
  mode: string;                 // research | code | mvp | launch | marketing
  brief: string;                // what the user typed (required, non-empty)
  projectPath?: string;         // folder agents work in. Omit → Relay makes a private folder per thread
  permission: "read" | "edit" | "full";
  reviewPlan: boolean;          // true → stop at "awaiting_approval" before running steps
  planner?: string;             // "auto" (Claude Code if ready, else first runnable) | "none" (use fallbackPlan) | an agent id
  readyAgents: string[];        // agent ids the user selected AND that are ready. Planner and steps only use these
  profiles: { id: string; role?: string; instructions?: string; model?: string }[];
                                // per-agent default role, standing instructions, model override ("" or omit = agent default)
  skillsPrompt: string;         // enabled skills, already formatted as text ("" if none)
  workflow?: { title: string; steps: PlanStep[] };  // when set, these steps are used and the planner is skipped
  fallbackPlan: PlanStep[];     // the mode's default route, used if planning is off or fails
  stepTimeoutSeconds?: number;  // per step; default 1800
};
```
Agents in `workflow` / `fallbackPlan` must be real ids (resolve `auto` / `auto-2` first). Any step whose agent isn't in `readyAgents` is swapped for a ready one.
Rejects: `"Describe the outcome first."`, `"No agents are ready. Open Connections to set one up."`, `"This thread is still running. Stop it or wait for it to finish."`, `"The project folder can't be found. Choose it again."`

**`approvePlan`** `{ runId, steps: PlanStep[] }` → `true`
Only while the run is `awaiting_approval`. Send the steps as the user edited them (order, agents, roles, instructions; add or remove freely).
Rejects: `"This plan is no longer waiting for approval."`

**`stopRun`** `{ runId }` → `true`
Stops the running step and cancels the rest. The run ends `cancelled`; a step stopped mid-way keeps its partial `output`. Also works on a plan waiting for approval (that's "Cancel").

**`retryStep`** `{ threadId, runId, index }` → `true`
Re-runs step `index` and everything after it, keeping earlier results. Works on failed, cancelled and interrupted runs, including after a restart.
Rejects: `"This run is still going."`, `"That run no longer exists."`, `"That step no longer exists."`, `"This run was made by an older Relay and can't be retried. Start a new task instead."`

**`skipStep`** `{ threadId, runId, index }` → `true`
A `pending` step is marked `skipped`. A `running` or `waiting` step is stopped, marked `skipped` (partial output kept) and the run moves on.
Rejects: `"Only a step that hasn't finished can be skipped."`, `"That step no longer exists."`

**`completeHandoff`** `{ runId, index, text }` → `true`
Finishes a `waiting` handoff step with the answer the user pasted. Empty text is accepted and recorded as "(Completed in <app> with no notes.)".
Rejects: `"That step isn't waiting for a handoff."`

### Mac helpers

| Method | Params | Does |
|---|---|---|
| `copyText` | `{ text }` | Puts text on the clipboard |
| `openApp` | `{ appId }` | Opens a handoff app; `appId` is the full id, e.g. `"handoff:chatgpt"`. Rejects `"Unknown app."` / `"<App> isn't installed."` |
| `revealPath` | `{ path }` | Shows a file or folder in Finder (use with `run.workingFolder`) |
| `openDataFolder` | — | Opens Relay's data folder in Finder |
| `openURL` | `{ url }` | Opens an `http(s)` link in the default browser; anything else rejects |
| `deleteAllData` | — | Stops all runs, deletes every thread and `state.json`. Confirm with the user first |

All return `true`.

## Events

Subscribe once with `relay.on`. Every event has a `type`.

### `thread`
```ts
{ type: "thread"; thread: Thread }
```
The whole thread, sent after any change: run created, status change, plan ready, step started or finished, a tool line added, model reported, rename. **Treat it as the source of truth**: replace your copy of that thread and re-render. If it isn't the open thread, just refresh that sidebar row.

### `delta`
```ts
{ type: "delta"; threadId: string; runId: string; index: number; text: string }
```
New text for the step at `index` while it runs. Append it to that step's live text.

### `replace`
```ts
{ type: "replace"; threadId: string; runId: string; index: number; text: string }
```
The step's full live text so far; replace what you have. (Some agents send whole snapshots rather than pieces.)

### Live text
While a step is `running`, `step.output` in `thread` events stays `""`; the text only comes through `delta` / `replace`. Keep live text in a map keyed by `step.id` (look it up as `run.steps[index].id`). When a `thread` event shows the step `done`, `failed`, `skipped` or `cancelled`, `step.output` has the final text: use it and drop the live copy.

## A run, start to finish

```
startRun ──► { threadId, runId }
thread   run.status = "planning", steps = []
thread   run.status = "awaiting_approval", steps = [...]     ← only if reviewPlan; UI shows the editor
             approvePlan / stopRun
thread   run.status = "running", steps[0].status = "running"
delta*   index 0 …                                          ← stream into step 0
thread   steps[0].tools += "Web search: …"                  ← any number of these
thread   steps[0].status = "done", output = final text
thread   steps[1].status = "running" … (same again)
           handoff step: status = "waiting", tools += note "Copied the brief and opened ChatGPT…"
           UI shows a paste box → completeHandoff
thread   run.status = "done" | "failed" | "cancelled", finishedAt set
```
A failed step stops the run (`run.status = "failed"`, `step.error` says why and what to do). Offer Retry (`retryStep`) and, for later steps, Skip.

## Where things live on disk

`~/Library/Application Support/Relay/` (or `$RELAY_DATA_DIR`):
- `state.json` — the UI's settings (`saveState`)
- `threads/<threadId>.json` — one file per thread, the `Thread` shape above
- `workspace/<threadId>/` — the private working folder when no project folder is chosen

## Test-only methods

Only available when Relay is launched by `tests/run-autotest.sh` (`RELAY_AUTOTEST` set); they reject otherwise: `testLog { line }`, `testSnapshot { name }`, `testQuit`. The self-test in `tests/autotest.js` drives the real UI, so if Codex renames element ids or `data-action` names, update that script too.
