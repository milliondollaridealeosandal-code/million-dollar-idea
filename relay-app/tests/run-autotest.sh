#!/bin/bash
# Builds Relay.app and drives its real UI with a stand-in Claude Code CLI. Results land in /tmp/relay-test.
set -euo pipefail
cd "$(dirname "$0")/.."
./build.sh
T=/tmp/relay-test
rm -rf "$T"; mkdir -p "$T/shots" "$T/data"
cp tests/fake-claude "$T/fake-claude"; chmod +x "$T/fake-claude"
RELAY_AUTOTEST="$PWD/tests/autotest.js" RELAY_AUTOTEST_LOG="$T/log.txt" RELAY_AUTOTEST_OUT="$T/shots" \
RELAY_DATA_DIR="$T/data" RELAY_CLAUDE_PATH="$T/fake-claude" \
  dist/Relay.app/Contents/MacOS/Relay &
PID=$!
for i in $(seq 1 240); do sleep 1; kill -0 $PID 2>/dev/null || break; done
kill $PID 2>/dev/null || true
echo "---- log"; cat "$T/log.txt" 2>/dev/null || echo "(no log)"
