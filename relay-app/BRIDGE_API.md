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

relay.native   // true inside Relay.app. In a plain browser app.js installs a stand-in that returns empty
               // lists and rejects every action with "This only works in Relay.app…". Nothing is simulated.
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
  extraUsage?: UsageRecord[];  // usage not on a current step: the planner call, and earlier attempts replaced by Retry
};

type UsageRecord = { agent: string; kind: "planner" | "retry"; usage?: ProviderUsage; costUsd?: number; at: number };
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
  costUsd?: number;        // only when the agent reports it (Claude Code). API-equivalent estimate, not a bill.
  usage?: ProviderUsage;   // token counts the agent reported, set when the step finishes
  delegatedBy?: string;    // set on a helper step: the id of the step whose agent handed this work off
                           // (see "Agents handing work to each other"). Helpers sit right after that step.
  startedAt?: number;
  finishedAt?: number;
};
```

### ProviderUsage
```ts
type ProviderUsage = {
  inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteTokens?: number; totalTokens?: number;
  source: string;          // where the numbers came from, e.g. "Claude Code result", "Codex turn.completed", "Ollama completion"
};
```
Any field can be missing: show "not reported", never 0. Apple's on-device model and desktop apps report nothing.
To total a thread: every step's `usage`/`costUsd` plus every run's `extraUsage`.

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
  setupAction?: "install" | "signin" | "start" | "model" | "download";
                           // set only when not ready: the one step that gets it working. Pass the id to setupAgent
  setupLabel?: string;     // button text for it: "Install", "Sign in", "Start Ollama", "Get a model", "Get it"
  custom?: CustomAgent;    // only on agents the user added; use it to fill the edit form
};

type CustomAgent = {
  id: string;              // "custom:<slug>", made from the name when first saved
  name: string;
  kind: "cli" | "server";
  command?: string;        // cli: a command line; "{prompt}" marks where the task goes, otherwise it's sent on stdin
  baseURL?: string;        // server: OpenAI-compatible address, e.g. "http://127.0.0.1:1234/v1"
  model?: string;          // server: optional; empty uses the server's loaded model
  about: string;           // what it's good at, ≤ 200 chars; shown to the planner and to agents that delegate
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
| `opencode`, `cursor`, `qwen`, `copilot`, `goose`, `aider`, `amp`, `crush`, `llm` | Other command-line agents (opencode, Cursor Agent, Qwen Code, GitHub Copilot CLI, Goose, Aider, Amp, Crush, llm). Listed only when installed | yes |
| `lmstudio`, `jan` | LM Studio / Jan local servers. Listed only while running | yes |
| `custom:<slug>` | Any agent the user added (`saveCustomAgent`) | yes |

New ids can appear at any time, so never hard-code the list: render whatever `detectAgents` returns, and fall back to a generic mark and role for ids you don't know.

### PlanStep
```ts
type PlanStep = { agent: string; role: string; instruction: string };
```
In a workflow or the mode's default route, `agent` may also be `"auto"` (best available agent) or `"auto-2"` (a second, different agent, for review). The UI resolves these before sending; see `startRun`.

## Methods

### App and settings

**`appInfo`** → `{ version: string; dataFolder: string; workspaceFolder: string; userName: string }`
`userName` is the first name of the Mac account, used as the default name until the user sets one.
`workspaceFolder` is the parent of the private per-task folders used when no project folder is chosen.

**`systemMetrics`** `{ path?: string }` → `{ available: true; sampledAt; memoryTotalBytes; memoryUsedBytes?; cpuPercent?; relayResidentBytes?; diskFreeBytes?; diskTotalBytes? }`
One reading of this Mac. `cpuPercent` needs two readings, so it's missing on the first call; poll every few seconds.
`memoryUsedBytes` = active + wired + compressed. `relayResidentBytes` is Relay's own process only (not WebView or agents).
Disk figures are for the volume holding `path` (default: Relay's data folder).

**`getState`** → `string | null`
The UI's saved settings as a JSON string (parse it), or `null` on first launch. The backend never reads this; the shape belongs to the UI.

**`saveState`** `{ state: object }` → `true`
Saves the UI's settings object to `state.json`. Debounce it; it writes to disk each call.

**`detectAgents`** → `AgentStatus[]`
Checks every agent and app on the Mac. Takes 1–5 seconds (it runs `--version` and sign-in checks), so show a loading state and don't call it on every render.

**`setupAgent`** `{ id }` → `{ message: string }`
Does the agent's `setupAction`: opens Terminal running the install or sign-in command (the command is chosen by the backend,
never sent from the page), starts Ollama, pulls a starter Ollama model, or opens the download page. Show `message`,
then let the user press Check again (`detectAgents`) once they've finished.
Rejects: `"Relay doesn't know that agent."`, `"<Name> can't be set up from Relay on this Mac. …"`

**`saveCustomAgent`** `{ agent: CustomAgent }` → `CustomAgent`
Adds an agent (send `id: ""`) or updates one (send its `id`). Checks that the command exists on this Mac or the address is a valid
http(s) URL; it doesn't contact the server. Call `detectAgents` afterwards to get its status, and `testAgent` to check it answers.
Rejects: `"Give the agent a name."`, `"Enter the command that runs the agent, e.g. opencode run {prompt}."`,
`"Relay can't find “x” on this Mac. Use the full path, e.g. /opt/homebrew/bin/x."`, `"Enter the server address, e.g. http://127.0.0.1:1234/v1."`

**`deleteCustomAgent`** `{ id }` → `true`. Removes it from Relay (nothing is uninstalled). Rejects `"That agent no longer exists."`

**`testAgent`** `{ id }` → `{ ok: boolean; seconds: number; reply?: string; model?: string; error?: string }`
Sends a one-line prompt to a runnable agent and reports whether a real answer came back (90 s limit). Use it to prove
an agent works end to end: "installed and signed in" can still fail, e.g. a network gateway that's down.
Rejects: `"Desktop apps are used by hand, so there's nothing to test."`, `"A test for this agent is already running."`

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
  allowDelegation?: boolean;    // default true: Claude Code and Codex may hand parts of their step to the other readyAgents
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
{ type: "delta"; threadId: string; runId: string; stepId: string; index: number; text: string }
```
New text for a running step. Append it to that step's live text. **Find the step by `stepId`**: helper steps can be
inserted while another step runs, so `index` can be stale (it's kept for older UIs).

### `replace`
```ts
{ type: "replace"; threadId: string; runId: string; stepId: string; index: number; text: string }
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
## Agents handing work to each other

When `allowDelegation` isn't false, Claude Code and Codex steps get a Relay tool (an MCP server, `Relay --mcp`) with two
functions: `list_agents` and `delegate(agent, task)`. When the agent calls `delegate`:

```
thread   steps gains a new step right after the caller: { agent: "codex", role: "Helper for <caller role>",
         instruction: <task>, delegatedBy: <caller step id>, status: "running" }; caller's tools += note "Handed a task to Codex"
delta*   stepId = the helper's id                      ← stream into the helper, exactly like any step
thread   helper status = "done" (output = its answer, which also goes back to the caller) | "failed" | "skipped"
         the caller keeps running and uses the answer in its own result
```
- Helpers can be any agent in `readyAgents` except the caller, including desktop apps (the helper is then `waiting` for a pasted answer).
- Helpers can't delegate further. A step can hand off at most 8 tasks.
- Skip works on a helper (the caller is told it was skipped). Retry doesn't: retry the caller, which removes its old helpers.
- A failed helper doesn't fail the run; the caller decides what to do.
- Number steps by counting only those without `delegatedBy`.

A failed step stops the run (`run.status = "failed"`, `step.error` says why and what to do). Offer Retry (`retryStep`) and, for later steps, Skip.

## Where things live on disk

`~/Library/Application Support/Relay/` (or `$RELAY_DATA_DIR`):
- `state.json` — the UI's settings (`saveState`)
- `threads/<threadId>.json` — one file per thread, the `Thread` shape above
- `workspace/<threadId>/` — the private working folder when no project folder is chosen
- `workspace/_agent-check/` — where `testAgent` runs
- `setup/*.command` — the scripts `setupAgent` opens in Terminal
- `agents.json` — agents the user added

When a run finishes while Relay is in the background, the Dock icon bounces once and its badge counts unseen results (cleared when Relay comes to the front). Stopped runs don't count.

## Test-only methods

Only available when Relay is launched by `tests/run-autotest.sh` (`RELAY_AUTOTEST` set); they reject otherwise: `testLog { line }`, `testSnapshot { name }`, `testResize { width, height }`, `testQuit`. The self-test in `tests/autotest.js` drives the real UI, so if Codex renames element ids or `data-action` names, update that script too.

## Connecting accounts

Relay works through the accounts the user already has. Each agent keeps its own sign-in; Relay never sees a password or key.

- `accounts()` → `[{ id, provider, account, name, via, kind: "cli"|"app", installed, connected, signedInAs?, action?, actionLabel?, watching }]`
  - CLI rows: `claude` (Claude account), `codex` (ChatGPT account), `gemini` (Google account). `connected` is true once the agent reports it is signed in; `signedInAs` is the email/plan it reports.
  - App rows: `handoff:chatgpt`, `handoff:claude`, `handoff:manus`. These are never `connected` (Relay can't see their sign-in); `action: "open"` opens the app to sign in.
  - `action` is the next step: `install`, `download`, `signin`, `open`.
- `connectAccount({ id })` → `{ message }`. Runs that next step (Terminal for install/sign-in, browser for downloads, the app for desktop apps), then watches the account every 3 s for up to 10 minutes.
- Events: `{ type: "accounts", accounts: [...] }` when a watched account changes (installed, signed in); `{ type: "accountConnected", id, name, account }` once it's connected.
- `AgentStatus` now also has `account?` (signed-in account) and `provider?` (Anthropic · OpenAI · Google).
- The UI opens the "Connect your accounts" sheet after onboarding, and on launch while no CLI account is connected. The Agents page has a "Connect accounts" button (`data-action="open-accounts"`).

## Claude model

`StartRunParams.claudeModel` (default `claude-opus-5-5`) is the model Claude Code uses for planning and for every step, unless the user set a model on Claude Code's role. Settings → Runs has a "Claude model" field (`state.settings.claudeModel`).

## Provider integration fields (29 Nov 2026)

All new fields are optional, so older thread files and settings still load. Full rationale: `PROVIDER_INTEGRATION.md`.

### AgentStatus additions
- `authState`: `not_installed` · `signed_out` · `connected` · `needs_attention` · `unknown`. Only `connected` agents are `ready`. Unknown is never ready.
- `authMethod?`: what the provider reports, e.g. "Claude subscription sign-in", "Anthropic API key (billed per use)", "Codex via ChatGPT", "Codex via API key (billed per use)", "Authentication method unknown", "Verified by a test request" (Gemini). Absent when not reported. Don't invent one.
- `account?`: email / plan only when the provider's status command gives it.
- `checkedAt`: ms timestamp of this detection.
- `access`: `{ read, edit, full } → AccessInfo { supported, label, enforcement: "enforced"|"partial"|"none", note }`. Show it wherever the access level is picked.
- `efforts?`: reasoning efforts the agent accepts (`claude`: low…max, `codex`: minimal…xhigh). Absent = no effort control; disable it with a reason.

### Run / Step additions
- `Run.status` can be `interrupted` (live when Relay quit; never re-run automatically). `Step.status` can be `interrupted` too.
- `Step.effort?`, `Step.resumedSession?` (provider session this step continued), `Step.contextNote?` (why a follow-up started a new session).
- `Step.files?: [{ path, change: "created"|"modified", bytes }]` — files Relay saw change on disk during the step. Only show these as deliverables.
- `Step.attempts?: [{ status, output, error?, model?, sessionId?, startedAt?, finishedAt?, files? }]` — earlier tries replaced by Retry. Their usage is in `Run.extraUsage` (kind `retry`); don't add it twice.

### StartRunParams additions
- `profiles[].effort?`: must be one of that agent's `efforts`, or the run is refused.
- `startRun` now refuses: agents that aren't connected (message names the next step), unknown access levels, malformed model IDs, unsupported efforts, and a second run that could write to a folder another live run is using.

### New methods
- `openPath({ path })` → `{ opened: true }` or `{ revealed: true }`. Opens a file inside a task's working folder with the user's default app; apps, scripts and executables are revealed in Finder instead. Errors if the file is gone or outside working folders.
- `revealPath` now errors if the path doesn't exist.
- `testAgent` result also has `checkedAt`. A successful test is recorded (agent, executable path, time) in `connections.json`; for Gemini CLI that's what makes it `connected` (for 24 h).

### Test-only (RELAY_AUTOTEST)
`testWrite({ path, text })` (under /tmp/relay-test only), `testFileInfo({ path })`, `testPidAlive({ pid })`.

### Installing agents
- `installRecommended()` → `{ message, installing: ["codex", "gemini"] }`. Opens one Terminal window that installs whichever of Codex and Gemini CLI is missing (official sources, into ~/.local), then runs each sign-in. Relay watches both and sends `accounts` / `accountConnected` events as they become ready. Show it while either is `not_installed` (the accounts sheet and Connected agents page do).
- Claude Code's `authState` is `needs_attention` when its settings point at a gateway that isn't answering; `authMethod` then names the gateway.

## Audit fixes (29 Nov 2026, second pass)

### Outcomes: "the turn finished" vs "the work happened"
- `Step.status` still says whether the agent's turn ran (`done`, `failed`, …). `Step.outcome` says whether the requested work happened: `completed` · `needs_verification` · `blocked`, with `Step.outcomeReason` in words. Show the outcome, not just the status.
- `Run.status` can now be `blocked` (a main step was blocked; later steps were not run and are `skipped` with an error saying why) or `needs_attention` (a step's work couldn't be confirmed).
- Evidence used: the agent's final `RELAY_OUTCOME {…}` line (stripped from `output`), files that really changed on disk, and failed tools (`ToolEvent.kind = "error"`). Never the agent's prose.
- `PlanStep.needs` / `Step.needs`: `files` · `web` · `commands`. Steps that need them are moved off text-only agents (Apple on-device, Ollama, model servers); the plan note says so.
- `Step.reportedCostUsd`: the provider's raw running total when a resumed session reports one; `costUsd` is then this step's share. Sum `costUsd` only.

### Failures keep their partial output
Explicit provider errors, non-zero exits and timeouts are always `failed`, even if text arrived first. `output` keeps that text, and `usage`/`costUsd` keep whatever the provider reported.

### Persistence
- `startRun` fails (and nothing runs) if the task can't be saved first.
- Events: `{ type: "saveError", threadId, message }` when a later save fails — the thread stays in memory; `{ type: "saved", threadId }` when it's on disk again.
- `retrySave({ threadId })`, `copyThreadJSON({ threadId })` (to the clipboard), `storageHealth()` → `{ ok, unreadable: [file], writable, folder, unsaved: { threadId: message }, error? }`.
- `getThread` returns the in-memory copy first (live or unsaved), with streamed text so far on running steps.

### Other contract changes
- `approvePlan` refuses steps whose agent isn't in the run's `readyAgents`, empty or over-long instructions, more than 8 steps, and re-checks sign-in/access for the agents used. The editor should offer only `run.config.readyAgents`.
- `retryStep`/`startRun` refuse a second writer for the same folder, a parent folder or a subfolder (after resolving symlinks).
- `retryStep`, `skipStep`, `completeHandoff` reject any index outside the step list.
- Delegated tasks are passed in full (up to 20,000 characters) — never cut.
- Steps with status `interrupted` can be retried.
- `deleteAllData` waits for running work to stop and can't be undone by late updates.

### Test-only additions
`testPrecancel`, `testPipes`, `testBreakStorage`, `testFixStorage`, `testInject`, `testCrash`. `RELAY_TEST_AGENTS` hides every agent not listed (plus `custom:` ones the test adds).

## Preview and comment

Websites a task built open in their own native preview window — never in Relay's main window, which has the bridge. The preview has no bridge, no shared storage (non-persistent data store), and can only navigate inside the task's folder (or the local address it was opened with); other links open in the browser.

- `previewTargets({ threadId })` → `[{ path, name, folder }]`: `.html` pages in the task's working folders (≤ 4 levels, build/dependency folders skipped), `index.html` first. Reload after a run finishes.
- `openPreview({ threadId, path })` opens one of those pages; `openPreview({ threadId, url })` opens a local dev server (`http(s)://localhost|127.0.0.1|[::1]` only). Errors for anything else.
- In the preview: **Browse / Edit** switches normal page interaction and persistent element selection. Native controls own the instruction field, editable queue, coding-agent/access selectors, Apply and Stop. Selection tracks scroll/resize and Escape clears it without deleting a draft. Desktop / Tablet / Mobile, Reload and Open in browser remain available. The overlay runs only in `.defaultClient` and the main frame; it never gets the main Relay bridge.
- `RelayThread.comments[]`: `{ id, target, workingFolder?, page, selector, element, note, screenshot?, viewport, status: "open"|"applying"|"sent", sentInRun?, createdAt }`. `workingFolder` pins new requests; older file comments resolve through the task's recorded folders. Form values are omitted; form areas are not captured. Screenshots are cropped PNGs under `previews/<threadId>/`.
- `updateComment({ threadId, id, note })` and `deleteComment({ threadId, id })` operate only on open requests. Notes are bounded to 2,000 characters.
- `commentsBrief({ threadId, ids })` → `{ brief, attachments, target, folder, permission }`. All IDs must be open and belong to one preview and source folder.
- `applyPreviewChanges({ threadId, ids, agent, permission })` → `{ runId }`: validates a connected local file-capable agent and explicit `edit`/`full` access; reuses the preview's original task and folder, with code mode and file-change requirements. Main composer selections are not consulted. Atomically saves the run plus `applying` reservations; duplicate requests cannot start another run. The native preview also checks its captured target/folder binding.
- Completion settles requests to `sent` only for confirmed source changes; failed/stopped/unverified outcomes return them to `open`. The exact finished run ID is used. Successful actual changes reload previews of that folder; other completions do not. Reopening recovers interrupted requests.
- `markCommentsSent` remains for legacy clients; new clients should use the atomic apply method instead of splitting Start and marking.
- `StartRunParams.attachments`: only Relay preview screenshots are accepted; atomic preview apply additionally restricts screenshots to the current task's screenshot folder.
- Test-only: `testPreviewComment`, `testPreviewState`, `testClosePreviews`.

## Attaching files

Images, videos, audio, PDFs, Word/RTF/ODT/HTML documents, text, CSV, JSON and code. Relay copies each file into `uploads/<id>/` (the original is never touched; nothing leaves the Mac except through the agents themselves), extracts text from documents (`extracted.txt`, up to 200,000 characters), and takes 6 stills from videos (`frame-NN-Ns.jpg`). Max 2 GB per file, 20 per message.

- `pickFiles()` → `[Upload]` from the native file picker.
- Drag and drop: `uploadBegin({ name, bytes })` → `{ token }`, then `uploadChunk({ token, data })` (base64, ~4 MB each, in order), then `uploadFinish({ token })` → `Upload`. Relay refuses more bytes than announced and incomplete files.
- `removeUpload({ id })` removes a file not yet sent; files that are part of a task can't be removed this way.
- `Upload`: `{ id, name, kind: image|video|audio|document|text|other, path, bytes, detail?, textPath?, textChars?, frames?, addedAt }`.
- Send with `startRun({ …, uploads: [id] })`; the run records them as `Run.uploads`. Unknown ids are refused.
- What agents get: every file attached anywhere in the task so far.
  - **Claude Code:** the uploads folders via `--add-dir`.
  - **Gemini CLI:** the same folders via `--include-directories`.
  - **Codex:** images and video stills via `--image=` (its sandbox can already read the files; Relay never uses its `--add-dir`, which would make the folder writable).
  - **Agents that can open files:** the paths plus a short excerpt of each document.
  - **Text-only models:** the documents' text inline (up to about 60,000 characters), and a note that they can't see images or videos.
  - **The planner:** the list of files, so steps that must look at images or videos go to agents that can.
- `openPath`/`revealPath` work on uploaded files.
- Test-only: `testIngest({ path })`, `testMakeSamples()`.

## Desktop apps through accounts

Each desktop app can run its steps automatically through the agent that shares its account. The user can switch this off per app; it's on by default wherever it works.

| App | Runs through | Needs |
|---|---|---|
| `handoff:chatgpt` | `codex` (same ChatGPT account) | Codex connected |
| `handoff:claude` | `claude` (same Claude account) | Claude Code connected |
| `handoff:manus` | `manus` (Manus API) | Manus connected |
| `handoff:cardboard` | `claude` or `codex` plus Cardboard's own `cb mcp` tools | `cb` installed (Cardboard → File › Install Agent Tools…), edit access |
| `handoff:freebuff` | — (no documented non-interactive mode) | stays copy and paste |

- `AgentStatus.runsVia`, `runsViaReady`, `runsViaNote` on app cards tell the UI what's possible and what's missing.
- `StartRunParams.handoffVia: { appId: agentId }` turns it on for a run. Validation refuses a pairing not in the table, an agent that isn't connected, Cardboard without `cb`, and Cardboard at Read only.
- `Step.ranAs` is the agent that actually ran an app step; the step's activity says so ("Ran automatically with Codex on your ChatGPT account").
- Cardboard steps: Claude Code gets Cardboard's MCP server (`--mcp-config`, `mcp__cardboard` allowed); Codex gets `-c mcp_servers.cardboard.*`. Agents are told not to generate media or export unless the brief asks, because that uses Cardboard credits.

### Manus
- New agent id `manus`, `kind: "api"`. Capabilities: web only — it works in Manus's cloud and can't touch files on this Mac (access matrix says so, enforced).
- `connectManus({ apiKey })` checks the key with `GET /v2/user.me` (no task, no credits), stores it in the macOS Keychain (service `online.milliondollaridea.relay`, account `manus-api-key`), and keeps only name/email in `connections.json`. → `{ connected, name, email }`. `disconnectManus()` deletes the Keychain item. `deleteAllData` deletes it too.
- Runs use `POST /v2/task.create`, poll `GET /v2/task.listMessages` (`start_event_id`, every 4 s), and stop with `POST /v2/task.stop` on Stop or timeout. `assistant_message` text streams in; attachment links are listed. `waiting` (a question or confirmation) fails the step with Manus's question and the task link — Relay never answers for the user. `error` fails it.
- `testAgent({ id: "manus" })` only calls `user.me`.
- Self-test: `RELAY_MANUS_BASE` (a local fake server) and `RELAY_TEST_KEYCHAIN` (a file instead of the Keychain) work only in test mode.

## Voice

Native speech in `Sources/Voice.swift` (Speech + AVFoundation). Relay listens only between `voiceStart` and the end of what the user says. Recognition stays on the Mac whenever the language supports on-device recognition (`onDevice`); otherwise Apple's speech service is used, as macOS does for dictation. Replies are read by the system voice. `Info.plist` declares the microphone and speech-recognition purposes, so macOS asks the first time.

- `voiceStatus({ locale? })` → `{ available, micPermission, speechPermission (granted|denied|notDetermined), onDevice, listening, speaking, locale, reason? }`
- `voiceStart({ locale? })` asks for permission the first time, then starts listening. Throws a readable message if the mic or speech recognition is off. Starting to talk stops any reply being spoken.
- `voiceStop()` stops listening; whatever was heard arrives as `final`.
- `voiceSpeak({ text, locale? })` speaks the text after stripping Markdown and links (about 600 characters at most). It stops listening first, so Relay never transcribes its own voice. `voiceStopSpeaking()`.
- `voiceOpenSettings({ pane: "microphone"|"speech" })` opens that Privacy & Security pane.
- Events (`type: "voice"`):
  - `level` (0–1, about 20 a second while listening);
  - `partial { text }`;
  - `final { text }`, after 1.2 s of silence or on stop;
  - `state { state: listening|idle|speaking, onDevice?, spoke? }`;
  - `error { message }`. "No speech detected" ends quietly instead of raising an error.
- Test-only: `RELAY_TEST_VOICE=fake` never touches the mic (events come from `testVoiceEvent`, and `voiceSpeak` logs `VOICE SPEAK:`). `testSpeakable({ text })` returns the spoken form of a text.

## Prompt optimizer

An agent the user has connected rewrites their prompt to say the same thing in fewer tokens before the run starts. The choices are Codex (ChatGPT plan) and Manus (Manus credits). Optimizing is itself a paid call, so Relay reports its usage. Codex runs read-only, in an empty temporary folder, at low effort.

- `optimizerChoices()` → `[{id: "relay"|"codex"|"manus", model?, name, ready, detail}]`. `relay` is Relay's own rules: no AI call, 0 tokens, always ready. Make it the default. Not-ready choices show `detail` (for example "Not connected"). Remember the user's pick in `state.settings.optimizer = {id}`.
- `optimizePrompt({prompt, optimizer, model?})` → `{original, optimized, optimizer, model, originalTokens, optimizedTokens, savedTokens, savedPercent, tokenSource: "estimate", optimizerTokens?, optimizerUsage?, ms, recommended, note?, missing: [string]}`.
  - `originalTokens` and `optimizedTokens` are estimates; label them "≈". `optimizerTokens` is what the optimizing call really used, as the provider reported it. Manus doesn't report tokens, so it is null there.
  - `recommended: false` → suggest keeping the original. `missing` lists names, numbers, paths, links or code the rewrite dropped.
  - When the rewrite isn't shorter, `optimized === original` and `savedTokens === 0`.
  - `note` explains anything to weigh, such as an optimization that cost more tokens than it saves.
  - Errors are user-facing strings, for example not connected or not Codex/Manus.
- `startRun` takes `optimization: {original, optimizer, originalTokens, optimizedTokens}` when `brief` is the optimized text. It is stored in `run.config.optimization`.
- From Terminal: `Relay.app/Contents/MacOS/Relay --optimize-prompt codex|manus < prompt.txt` prints the result as JSON.

Measured 6 Dec 2026 on a simple 130-word coding request, answered by Codex on ChatGPT:

| | Original | Optimized |
|---|---|---|
| Prompt (estimate) | ≈166 tokens | ≈77–80 tokens (52–54% shorter) |
| Real input tokens per Codex call | 21,269 | 21,194 (−75) |
| Output tokens | 65–66 | 66–67 (same answer) |
| Optimizing with Codex | — | 21,614–21,619 tokens, 6.5 s |

Codex sends about 21,100 tokens of its own instructions with every call. Optimizing a short prompt with Codex therefore costs about 290 times what it saves on one send. It pays off only for very long, wordy prompts, or for briefs that are re-sent many times (the planner, every step, follow-ups).

## Token saver

`startRun` takes `tokenSaver: true` (a Settings switch, on by default for new installs). Methods, from current research on prompt compression and agent context management:

1. **Relay rules** (`optimizePrompt` with `optimizer: "relay"`). Rule-based removal of greetings, politeness and filler phrases, with no AI call, so it costs 0 tokens and takes a few milliseconds. Code, links, quoted text, paths and numbers are protected and never changed. LLMLingua-style token pruning is reported to break code, so Relay doesn't use it.
2. **Planner skip.** A short task with one ask (no list of parts, no "then", no agent named, no attachments) goes straight to one agent. It skips the planning call, which is a whole agent call: about 21,000 tokens on Codex. The run gets `plannerSkipped: true`, and `planNote` says why.
3. **Read on demand.** Agents that can open files get a 1,500-character excerpt of each long earlier result, plus the path to the full text in `handoffs/<runId>/`. Relay grants the agent read access to that folder. `step.deferredChars` is how much text wasn't sent inline.
4. **Cache-friendly order** (always on). Stable instructions come first in the system prompt, and the step's role and custom instructions come last. Providers can then cache the shared start across steps and runs.
5. **Concise output.** Agents are asked to skip preambles and not restate the brief. Output tokens cost several times more than input.

Measured 6 Dec 2026 on the same simple prompt, answered by Codex:

| Optimizer | Prompt (estimate) | Real Codex input tokens | Cost of optimizing |
|---|---|---|---|
| none | ≈166 | 21,269 | 0 |
| Relay rules | ≈106 (−36%) | 21,236 (−33) | 0 tokens, 3 ms |
| Codex | ≈77–80 (−52–54%) | 21,194 (−75) | ≈21,600 tokens, 6.5 s |

All three gave the same answer. Planner skip saves the most: one full agent call per simple task.
