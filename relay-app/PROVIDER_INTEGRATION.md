# Relay — provider integration status

Audit of Relay against the *Direct AI Provider Integration* brief (29 Nov 2026), what changed, and what still needs a real account to verify.

## Versions checked

| Provider | Version on this Mac | Interface Relay uses | Checked against |
|---|---|---|---|
| Claude Code | 2.1.300 | `claude -p --output-format stream-json --verbose --include-partial-messages`, `auth status` (JSON), `--permission-mode`, `--allowedTools/--disallowedTools`, `--model`, `--effort`, `--resume`, `--mcp-config` | `claude --help` and `claude auth status` on this Mac |
| Codex CLI | not installed | `codex exec --json --sandbox … -C … --output-last-message …`, `exec resume <id>`, `login status`, `-c model_reasoning_effort=…`, `-c mcp_servers.relay.*` | Codex docs (non-interactive mode, authentication), fetched 29 Nov 2026 |
| Gemini CLI | not installed | `--output-format stream-json --approval-mode …` | Earlier docs; not re-verified |

Claude Code 2.1.300 no longer accepts `--permission-mode default`; Relay's read-only mode used it and now uses `dontAsk` (refuse anything not on the allow list, never wait for an approval).

## Requirement audit

| Req | Before | Now |
|---|---|---|
| FR-01 honest connection states | Claude status that couldn't be parsed counted as signed in; Codex always said "ChatGPT plan"; Gemini counted as ready when installed | `authState` = not_installed · signed_out · connected · needs_attention · unknown, plus `authMethod` and `checkedAt`. Unreadable or timed-out status is **unknown**, never ready. Claude: method from `auth status` (subscription / API key / provider), email and plan only when it reports them. Codex: **Codex via ChatGPT**, **Codex via API key**, or **method unknown**. Gemini: no status command, so it's unknown until **Test connection** gets a real answer (kept 24 h, metadata only). Relay no longer reads any credential file. |
| Signed-out agents can't run | Only the UI filtered | `startRun` re-checks every agent against detection (≤ 60 s old) and refuses signed-out, unknown or missing agents with the next step. |
| FR-02 adapters | Unbounded line buffer; cancel only killed the top process | Lines over 16 MB are cut; Stop and timeouts SIGTERM the whole process tree (shells, MCP servers, helpers), SIGKILL after 3 s. |
| FR-03 models / effort | Model field only | Effort per agent (`claude --effort` low…max; Codex `model_reasoning_effort` minimal…xhigh); unsupported efforts and malformed model IDs are refused before the run. Claude Code defaults to `claude-opus-5-5`. |
| GPT-6 Astra / GPT-6.1 Sol preset | — | Shown in Codex's role editor as your preset. Codex's docs publish no model IDs for these names, so Relay doesn't guess: enter the exact ID Codex accepts and pick the effort. Nothing is substituted. |
| FR-04 access | "Full" gave Codex `danger-full-access`; labels claimed things agents don't enforce | Matrix below; the access picker shows it per agent. Codex never gets full disk access. Project paths must be absolute, are canonicalised (symlinks resolved), and two runs that could write to the same folder can't run at once. The WebView now refuses to load anything except Relay's own bundled pages. |
| FR-05 stop / retry / restart / resume | Retry discarded earlier output; restart marked runs "failed"; follow-ups only replayed text | Retry keeps up to 10 earlier attempts (usage counted once via `extraUsage`). Runs live at quit load as **interrupted** and are never re-run. Follow-ups continue the provider session (`--resume` / `exec resume`) when agent, folder, access, model and effort match; otherwise a new session with bounded context and a visible note. If the saved session is gone, Relay starts fresh and says so. |
| FR-06 delegation | 8 handoffs per step, depth 1, run-scoped tokens | Plus: task size limit (20,000 chars), one helper at a time per run (no competing writers), tokens revoked the moment Stop is pressed, helpers inherit the run's access level (no escalation). Planner output that names agents outside the run is dropped with a visible note. |
| FR-07 artifacts | Agents' own "files created" claims only | Relay snapshots the working folder before and after each step and lists only files that exist and changed (created / modified, size, path), with Open, Reveal and Copy path. `openPath` only opens files inside a task's working folder and reveals (never runs) apps and scripts. A read-only step that changed files is flagged. |
| FR-08 usage / system | Already scoped | Unchanged: Mac CPU/RAM/disk and Relay-process memory with scope labels and staleness. Plan allowances aren't available from any provider interface Relay uses, so they aren't shown. |

## Access levels

| Agent | Read only | Edit files | Run commands |
|---|---|---|---|
| Claude Code | Read/search tools only; edit tools and Bash blocked (`dontAsk`) — **enforced** | Edits auto-accepted inside the folder; Bash blocked — **enforced** | Edits + Bash. Commands run as your Mac user, not confined to the folder — **partial** |
| Codex | `read-only` sandbox; may run read-only commands, no network — **enforced** | `workspace-write`: edits, and Codex can also run commands inside the folder sandbox — **partial** (Codex can't turn commands off) | `workspace-write` + network, still folder-limited — **enforced** |
| Gemini CLI | Approval-only tools refused without a terminal — **partial** | Edits auto-approved, shell refused — **partial** | YOLO: any tool, not confined — **not enforced** |
| Ollama, Apple on-device, model servers | Text only — no file access at any level | | |
| Other command-line agents | Relay can't limit them — **not enforced** at any level | | |
| Desktop apps | You do the step by hand | | |

## Remaining limits

- **Codex and Gemini CLI were not run.** Neither is installed here. Codex flags follow its current docs; `exec resume <id> -` with the prompt on stdin, the `-c mcp_servers.relay.*` overrides and the effort key are unverified against a real install.
- **Real Claude Code was not run.** When checked from this session's shell, `claude auth status` reported `loggedIn: false`, so Relay would show it as signed out until you sign in. All execution tests use the stand-in CLI.
- **Subscription use by a third-party app.** Relay starts each provider's own CLI under the user's own sign-in; it never handles tokens. Whether a given plan's terms cover automated use through another app is the provider's policy — check before distributing Relay.
- Claude Code's "Run commands" isn't sandboxed. Turning on Claude Code's own sandbox setting would confine it, but Relay doesn't change your Claude Code settings.
- Interactive approvals: none of the adapters can surface an approval mid-run, so each runs in a mode that refuses instead of waiting (Claude `dontAsk`/allow lists, Codex `exec`, Gemini without a terminal).
- File detection skips `.git`, `node_modules`, build folders and stops at 20,000 files; changes inside skipped folders aren't listed.
- Cardboard automation (optional milestone) was not started.

## Tests

`tests/run-autotest.sh` — builds, launches the real app with stand-in agents and a throwaway data folder, and drives the UI. Last run: **71 PASS, 0 FAIL** (plus the two shell checks: every Claude Code run used `claude-opus-5-5`; the interrupted run wasn't re-run). Native UI coverage is real (the app window, WebView and bridge); provider coverage is fixture-only.

## Live tests (you run these; they use your plan)

Each sends real requests and counts toward your provider allowance. Expect a few thousand tokens for the read-only test and tens of thousands for the coding test.

1. **Connect.** Settings → Connected agents. Claude Code and Codex should say CONNECTED with the method ("Claude subscription sign-in", "Codex via ChatGPT"). If not, press **Sign in** and finish in Terminal; the card updates by itself.
2. **Test connection** on each. Expected: "Answered in N s · <model>". Gemini CLI turns CONNECTED only after this.
3. **Read-only test.** New task, Research mode, Read only, any folder, team = Claude Code + Codex: *"List the files in this folder and say what each is for. Don't change anything."* Expected: two or more steps, no "files changed" list, Codex activity shows read-only commands at most.
4. **Coding test in a disposable folder.** `mkdir ~/relay-live-test`, choose it as the working folder, Coding mode, **Edit files**, team = Claude Code + Codex: *"Create hello.py that prints the current date, then have Codex review it."* Expected: `hello.py` listed under the step with Open / Reveal, a Codex step (or a "Handed work to Codex" helper) with review notes. Then send a follow-up *"Add a --utc flag."* — the Claude step should say "continued session".
5. **Stop.** Start the coding test again and press Stop mid-step. Expected: run shows Stopped and nothing in the folder changes afterwards.

If a step fails, the error shown is the provider's own message.
