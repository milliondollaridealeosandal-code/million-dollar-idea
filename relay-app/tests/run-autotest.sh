#!/bin/bash
# Builds Relay.app and drives its real UI with stand-in agents. Results land in /tmp/relay-test.
#
# Exits 0 only when the whole suite ran to its completion marker with zero failed assertions.
# A crash, hang, missing log, missing marker, FAIL line or SCRIPT FAILURE all exit 1.
set -uo pipefail
cd "$(dirname "$0")/.."
./build.sh || { echo "RESULT: FAILED (build)"; exit 1; }
T=/tmp/relay-test
TIMEOUT=${RELAY_TEST_TIMEOUT:-600}
rm -rf "$T"; mkdir -p "$T/shots" "$T/data/threads" "$T/My Project ü" "$T/Project B"
# A thread that was mid-run when Relay last quit: it must load as interrupted and never re-run.
cat > "$T/data/threads/thr_seeded.json" <<'JSON'
{"id":"thr_seeded","title":"Seeded","mode":"research","createdAt":1,"updatedAt":1,"runs":[{"id":"run_seeded","brief":"SEEDEDBRIEF do not rerun","mode":"research","status":"running","permission":"read","planSource":"planner","steps":[{"id":"step_seeded","agent":"claude","role":"Researcher","instruction":"x","status":"running","output":"partial","tools":[]}],"startedAt":1,"workingFolder":"/tmp/relay-test/data/workspace/thr_seeded","config":{"mode":"research","brief":"SEEDEDBRIEF do not rerun","permission":"read","reviewPlan":false,"planner":"none","readyAgents":["claude"],"profiles":[],"skillsPrompt":"","fallbackPlan":[]}}]}
JSON
for f in fake-claude fake-agent fake-codex fake-gemini fake-manus fake-cb; do cp "tests/$f" "$T/$f"; chmod +x "$T/$f"; done
: > "$T/claude-prompts.log"; : > "$T/claude-args.log"
# Gemini CLI set to "Sign in with Google" (the only Gemini sign-in Relay hands work to); the test switches it.
echo '{"security":{"auth":{"selectedType":"oauth-personal"}}}' > "$T/gemini-settings.json"; rm -f "$T/fake-codex-auth"

# A stand-in Manus API on a local port: no real Manus account or credits are touched.
"$T/fake-manus" 18766 "$T/manus.log" & MANUS_PID=$!
trap 'kill $MANUS_PID 2>/dev/null' EXIT
# RELAY_TEST_AGENTS limits Relay to the stand-in Claude Code, Codex and Gemini CLI, and agents the test adds itself: no real CLI,
# local model, model server or desktop app on this Mac can be discovered or run.
RELAY_AUTOTEST="$PWD/tests/autotest.js" RELAY_AUTOTEST_LOG="$T/log.txt" RELAY_AUTOTEST_OUT="$T/shots" \
RELAY_DATA_DIR="$T/data" RELAY_CLAUDE_PATH="$T/fake-claude" RELAY_CLAUDE_SETTINGS="$T/claude-settings.json" \
RELAY_CODEX_PATH="$T/fake-codex" RELAY_GEMINI_PATH="$T/fake-gemini" RELAY_CB_PATH="$T/fake-cb" RELAY_CARDBOARD_PATH=/nonexistent \
RELAY_MANUS_BASE="http://127.0.0.1:18766" RELAY_TEST_KEYCHAIN="$T/keychain.json" RELAY_GEMINI_SETTINGS="$T/gemini-settings.json" \
RELAY_TEST_VOICE=fake RELAY_STALL_SECONDS=8 RELAY_TEST_AGENTS="claude,codex,gemini,manus,handoff:chatgpt,handoff:cardboard" \
  dist/Relay.app/Contents/MacOS/Relay &
PID=$!
TIMED_OUT=0
for _ in $(seq 1 "$TIMEOUT"); do sleep 1; kill -0 $PID 2>/dev/null || break; done
if kill -0 $PID 2>/dev/null; then TIMED_OUT=1; kill $PID 2>/dev/null; sleep 2; kill -9 $PID 2>/dev/null; fi
wait $PID 2>/dev/null; APP_STATUS=$?

echo "---- log"
FAILS=()
if [ -s "$T/log.txt" ]; then cat "$T/log.txt"; else echo "(no log)"; FAILS+=("no test log: the app never ran the suite"); fi
[ $TIMED_OUT = 1 ] && FAILS+=("timed out after ${TIMEOUT}s")
[ $TIMED_OUT = 0 ] && [ $APP_STATUS -ne 0 ] && FAILS+=("app exited with status $APP_STATUS")
grep -q '^SUITE COMPLETE' "$T/log.txt" 2>/dev/null || FAILS+=("no completion marker")
N_FAIL=$(grep -c '^FAIL' "$T/log.txt" 2>/dev/null || true); N_FAIL=${N_FAIL:-0}
N_PASS=$(grep -c '^PASS' "$T/log.txt" 2>/dev/null || true); N_PASS=${N_PASS:-0}
[ "$N_FAIL" -gt 0 ] && FAILS+=("$N_FAIL failed assertions")
grep -q '^SCRIPT FAILURE' "$T/log.txt" 2>/dev/null && FAILS+=("script failure")

echo "---- shell checks"
# Every real Claude Code run (planner and steps, not auth/version checks) must ask for Opus 5.5.
RUNS=$(grep -c 'stream-json' "$T/claude-args.log" || true)
BAD=$(grep 'stream-json' "$T/claude-args.log" | grep -vc 'claude-opus-5-5' || true)
if [ "$RUNS" -gt 0 ] && [ "$BAD" -eq 0 ]; then echo "PASS all $RUNS Claude Code runs used --model claude-opus-5-5"; else echo "FAIL $BAD of $RUNS Claude Code runs did not use claude-opus-5-5"; FAILS+=("model check"); fi
# The prompt log must show real calls, or the suite's "interrupted run was not re-run" check proved nothing.
if [ -s "$T/claude-prompts.log" ]; then echo "PASS prompt log recorded $(wc -l < "$T/claude-prompts.log" | tr -d ' ') prompts"
else echo "FAIL no prompts recorded"; FAILS+=("missing prompt log"); fi

# Cooper offline: one command and one saved fact, with networking denied by the macOS sandbox for the whole process.
CD="$T/cooper-offline"; rm -rf "$CD"; mkdir -p "$CD"
NONET='(version 1)(allow default)(deny network*)'
cooper() { RELAY_DATA_DIR="$CD" /usr/bin/sandbox-exec -p "$NONET" dist/Relay.app/Contents/MacOS/Relay --cooper "$1"; }
C1=$(cooper "what can you do"); C2=$(cooper "Remember that the investor demo is on Friday"); C3=$(cooper "what do you know about the demo"); C4=$(cooper "what is the capital of France")
NET=$(/usr/bin/sandbox-exec -p "$NONET" /usr/bin/curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com 2>/dev/null || true)
if [[ "$C1" == *'"kind":"answer"'*'remember that'* ]] && [[ "$C2" == *'"notesChanged":true'* ]] && [[ "$C3" == *'investor demo is on Friday'* ]] \
   && [[ "$C4" == *'"kind":"offline"'* ]] && [ "$NET" = "000" ] && grep -q 'investor demo' "$CD/cooper/notes.json"; then
  echo "PASS Cooper offline with networking denied: a command, a saved fact recalled, and an unsupported question refused (network check: $NET)"
else echo "FAIL Cooper offline: $C1 | $C2 | $C3 | $C4 | net=$NET"; FAILS+=("cooper offline"); fi

echo "----"
if [ ${#FAILS[@]} -eq 0 ]; then
  echo "RESULT: PASSED ($N_PASS assertions)"
  exit 0
fi
echo "RESULT: FAILED — $(IFS='; '; echo "${FAILS[*]}") ($N_PASS passed)"
exit 1
