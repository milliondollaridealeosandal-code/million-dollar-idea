#!/bin/bash
# Builds Relay.app and drives its real UI with a stand-in Claude Code CLI. Results land in /tmp/relay-test.
set -euo pipefail
cd "$(dirname "$0")/.."
./build.sh
T=/tmp/relay-test
rm -rf "$T"; mkdir -p "$T/shots" "$T/data"
mkdir -p "$T/My Project ü" "$T/data/threads"
# A thread that was mid-run when Relay last quit: it must load as interrupted and never re-run.
cat > "$T/data/threads/thr_seeded.json" <<'JSON'
{"id":"thr_seeded","title":"Seeded","mode":"research","createdAt":1,"updatedAt":1,"runs":[{"id":"run_seeded","brief":"SEEDEDBRIEF do not rerun","mode":"research","status":"running","permission":"read","planSource":"planner","steps":[{"id":"step_seeded","agent":"claude","role":"Researcher","instruction":"x","status":"running","output":"partial","tools":[]}],"startedAt":1}]}
JSON
cp tests/fake-claude "$T/fake-claude"; cp tests/fake-agent "$T/fake-agent"; chmod +x "$T/fake-claude" "$T/fake-agent"
RELAY_AUTOTEST="$PWD/tests/autotest.js" RELAY_AUTOTEST_LOG="$T/log.txt" RELAY_AUTOTEST_OUT="$T/shots" \
RELAY_DATA_DIR="$T/data" RELAY_CLAUDE_PATH="$T/fake-claude" \
  dist/Relay.app/Contents/MacOS/Relay &
PID=$!
for i in $(seq 1 300); do sleep 1; kill -0 $PID 2>/dev/null || break; done
kill $PID 2>/dev/null || true
echo "---- log"; cat "$T/log.txt" 2>/dev/null || echo "(no log)"
# Every real Claude Code run (planner and steps, not auth/version checks) must ask for Opus 5.5.
RUNS=$(grep -c 'stream-json' "$T/claude-args.log" || true)
BAD=$(grep 'stream-json' "$T/claude-args.log" | grep -vc 'claude-opus-5-5' || true)
if [ "$RUNS" -gt 0 ] && [ "$BAD" -eq 0 ]; then echo "PASS all $RUNS Claude Code runs used --model claude-opus-5-5"; else echo "FAIL $BAD of $RUNS Claude Code runs did not use claude-opus-5-5"; fi
grep -q SEEDEDBRIEF "$T/claude-prompts.log" && echo "FAIL interrupted run was re-run" || echo "PASS interrupted run was not re-run"
