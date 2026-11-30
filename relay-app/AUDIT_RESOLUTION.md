# Relay — audit resolution (29 Nov 2026)

Response to *Relay — Frontend and Backend Audit / Claude Fix Brief*. Each row gives the fix and the regression check that now covers it. Checks marked **native suite** run in `tests/run-autotest.sh`, which drives the real app with stand-in agents. Results are in the last section.

| ID | Fix | Regression check |
|---|---|---|
| R01 Done ≠ work done | `Step.outcome` (completed · needs_verification · blocked) is separate from `Step.status`. Evidence: the agent's structured `RELAY_OUTCOME` line, files that really changed, and failed tools (Codex `command_execution` failures are now tool errors). A blocked step stops later steps, which are marked skipped with the reason. Run status can be `blocked` or `needs_attention`. Plans record `needs` (files/web/commands); steps that need them are moved off text-only models, and text-only models are told not to claim file work. | Native suite: Codex build with a failed `codex-code-mode-host` command → **Blocked**, reviewer not run. Claimed-but-missing file → **Needs attention**. |
| R01 (cause) | The missing `codex-code-mode-host` came from Relay's own Codex installer, which installed the bare binary. It now installs the full `codex-package` (codex, codex-code-mode-host, codex-exec-server, rg) behind a small launcher. This Mac's install was repaired; the sign-in was kept. | `codex login status` → "Logged in using ChatGPT"; helpers present in `~/.local/share/codex-package/bin`. A real Codex command run is part of the live test. |
| R02 Stop before launch | `ProcessRunner` checks cancellation and launches under one lock; a runner cancelled first never spawns. The orchestrator re-checks Stop/Skip after the folder scan and before the resume fallback. HTTP, Apple and handoff adapters remember an early cancel. | Native suite: `testPrecancel` — no marker file, `CancelledByUser`. |
| R03 Retry vs. busy folder | One `checkFolderFree` for Start and Retry; canonical paths (symlinks resolved, `..` removed) and parent/child folders count as the same project. | Native suite: second writer (other spelling), writer in parent folder, retry of an old writer — all refused; retry succeeds after Stop. |
| R04 Wrong folder | The folder for the next run comes from the open task's last run (empty = private workspace) unless the user picks another while that task is open. New tasks use the folder chosen with no task open. A follow-up without a folder clears `thread.projectPath`. | Native suite: custom-folder task → private task → follow-up runs in `workspace/<B>`. |
| R05 Delete all | `deleteAll` stops runs, drops in-memory threads (late callbacks find nothing to save), deletes, waits for runs to end (≤ 15 s), deletes again. Scope unchanged: Relay's data and private workspaces; never project folders. | Native suite: delete during a streaming run → 0 threads after 6 s. |
| R06 Silent save failures | `Store.saveThread` throws. Start refuses if the first save fails. Later failures keep the thread in memory, mark it unsaved and show **Save again** / **Copy its history**. `storageHealth` tells "no history" from unreadable files. | Native suite: history folder replaced by a file → Start refused, health not ok. |
| R07 Partial text hides errors | Claude, Codex, Gemini and generic CLIs: explicit errors, non-zero exits, timeouts and a missing final result are `AgentRunFailure` (partial text and known usage kept); never success. | Native suite: Codex `turn.failed`, Gemini `status: error`, generic exit 3 — all **Failed** with partial text kept. |
| R08 Runner false success | Runner waits for the app, propagates exit status, requires `SUITE COMPLETE`, counts FAIL / SCRIPT FAILURE, fails on timeout or missing logs, and treats a missing prompt log as missing evidence. `RELAY_TEST_AGENTS` hides every real agent on the Mac. | `tests/check-runner.sh` injects a failed assertion, a crash, a missing marker and a hang — each must exit non-zero. |
| R09 Pipe deadlock | stdout/stderr are drained by poll-based readers while stdin is written on its own thread. The timeout starts at launch. stderr is capped at 64 KB. Readers stop 2 s after the child exits even if a grandchild holds the pipe. SIGPIPE is ignored. | Native suite: 1 MiB each way completes, a child that never reads stops at its 1 s timeout, and a grandchild holding the pipe returns in about 2 s. |
| R10 Interrupted Retry | Retry is offered for `interrupted` steps. A missing private folder is recreated; a missing project folder gets a clear error. | Native suite: seeded interrupted run → Retry → done. |
| R11 Edited plans | `approvePlan` checks team membership, step count, instructions, roles and needs, then re-runs sign-in and access validation for the agents used. The editor lists only the run's team. | Native suite: outsider agent and empty instruction refused; editor options are team-only. |
| R12 Negative index | All index entry points use `indices.contains`. | Native suite: skip −1 and retry 99 → errors, app keeps running. |
| R13 Delegation cut | The whole accepted task (≤ 20,000 chars) reaches the helper. | Native suite: a 5,040-character delegated task with a sentinel after character 5,000 reaches the helper, which echoes `SENTINEL_SEEN`. |
| R14 Background streams | Deltas are cached for every task, not only the one on screen. Native keeps partial text per running step, serves it in `getThread`, and writes it into the thread at most every 10 s (crash policy). | Native suite: text keeps growing while another task is open; nothing lost on return. |
| R15 Focused editors | The thread always re-renders. Drafts and focus of a still-pending plan/handoff are restored; approve/complete clears them, blurs, and re-renders immediately. | Native suite: approve with focus in the instruction → editor gone at once. |
| R16 Planner replaced | An unavailable selected planner stays as a labelled option. | Native suite: saving timeout keeps `gone-agent`. |
| R17 Modal focus | Background marked `inert`, Tab/Shift-Tab wrap inside the dialog, Escape closes, focus returns to the opener, ⌘N/⌘1–5 blocked while a dialog is open. | Native suite: wrap, inert, restore. VoiceOver not tested. |
| R18 Link targets | Links become opaque tokens before emphasis runs. | Native suite and JS check: `**`, `_`, `~~` in hrefs preserved; HTML still escaped. |
| R19 Gemini promise | Copy says Test connection is needed (and that it sends a real request). The accounts sheet shows **Test connection** for Gemini when sign-in is unknown. | Native suite: Gemini is ready only after a successful test. |
| R20 Enter vs. button | One `composerAction`: the button stops an active run, Enter only explains; a `submitting` guard blocks duplicate starts. | Native suite: Enter ×3 → one task. |

## Limitations from the audit

1. **Custom CLI access:** where Relay can't limit an agent at the chosen level (custom and auto-detected CLIs; Gemini at Run commands), it now refuses to run it until you allow it: on its card, or by ticking "Let it run without limits" when adding it. Covered in the native suite.
2. **Resumed-session cost:** a resumed step stores `costUsd = reported − previous session total`, with the raw figure in `reportedCostUsd`. Native suite: 0.0123 then a cumulative 0.03 → 0.0123 + 0.0177. Token fields are still stored as reported; their scope for resumed sessions isn't verified against the real CLI.
3. **Failed-call usage:** kept on the failed step from `AgentRunFailure`.
4. **Narrow browser layouts:** not changed. The native minimum is 980 px.
5. **Artifact limits:** unchanged (skips build/dependency folders, 20,000 files, 200 results, size + mtime). Outcome checks also use the agent's own file list, validated on disk.
6. **Swift 6 warnings:** unchanged; still builds in Swift 5 mode.
7. **Capability routing:** implemented (see R01).

## Results

| Check | Result |
|---|---|
| Build (`./build.sh`) | Passed. Swift 5 concurrency warnings remain, as before. |
| Native suite (`tests/run-autotest.sh`) | **PASSED: 110 assertions, 0 failed, `SUITE COMPLETE` reached, exit 0.** Stand-in Claude Code, Codex, Gemini and generic CLI; isolated data folder; every real agent on this Mac hidden by `RELAY_TEST_AGENTS`. |
| Runner self-check (`tests/check-runner.sh`) | **Passed.** Injected failed assertion, crash (status 134), missing marker and hang (25 s) each exit 1. |
| Suite stalls found on the way | Two things stalled earlier runs: macOS App Nap pausing the test window's JavaScript timers, and the native confirm dialog waiting for a click. In test mode the app now keeps itself active, sets `inactiveSchedulingPolicy = .none`, and accepts confirms with a log line. |
| Window sizes 1380 × 880 and 980 × 640 | **Not run** in this pass. |
| VoiceOver | **Not run.** |
| Live Codex / Claude Code coding smoke test | **Not run**; it needs your go-ahead and uses your plan. Claude Code also needs your gateway running. Steps: `PROVIDER_INTEGRATION.md` → Live tests. |

This fixes the 20 reported defects with regression coverage. It doesn't guarantee there are no other defects.
