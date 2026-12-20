#!/bin/bash
# Saves a screenshot of every Relay page, driven with stand-in agents and sample data (no real accounts, no network AI).
# Usage: tests/run-screenshot-tour.sh [output folder]
set -uo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-$PWD/../video-research/assets/relay-screens-$(date +%F)}"
./build.sh >/dev/null || { echo "build failed"; exit 1; }
T=/tmp/relay-test
rm -rf "$T"; mkdir -p "$T/shots" "$T/data/threads"
for f in fake-claude fake-agent fake-codex fake-gemini fake-manus fake-cb; do cp "tests/$f" "$T/$f"; chmod +x "$T/$f"; done
: > "$T/claude-prompts.log"; : > "$T/claude-args.log"
echo '{"security":{"auth":{"selectedType":"oauth-personal"}}}' > "$T/gemini-settings.json"
RELAY_AUTOTEST="$PWD/tests/screenshot-tour.js" RELAY_AUTOTEST_LOG="$T/log.txt" RELAY_AUTOTEST_OUT="$T/shots" \
RELAY_DATA_DIR="$T/data" RELAY_CLAUDE_PATH="$T/fake-claude" RELAY_CLAUDE_SETTINGS="$T/claude-settings.json" \
RELAY_CODEX_PATH="$T/fake-codex" RELAY_GEMINI_PATH="$T/fake-gemini" RELAY_CB_PATH="$T/fake-cb" RELAY_CARDBOARD_PATH=/nonexistent \
RELAY_MANUS_BASE="http://127.0.0.1:9" RELAY_TEST_KEYCHAIN="$T/keychain.json" RELAY_GEMINI_SETTINGS="$T/gemini-settings.json" \
RELAY_TEST_VOICE=fake RELAY_TEST_AGENTS="claude,codex,gemini,manus,handoff:chatgpt,handoff:claude,handoff:cardboard" \
  dist/Relay.app/Contents/MacOS/Relay &
PID=$!
for _ in $(seq 1 240); do sleep 1; kill -0 $PID 2>/dev/null || break; done
kill $PID 2>/dev/null
cat "$T/log.txt"
# The window is see-through (macOS glass), so the PNGs are too: flatten them onto Relay's dark canvas.
mkdir -p "$T/tools" && swiftc -O tests/flatten-png.swift -o "$T/tools/flatten" && "$T/tools/flatten" "$T"/shots/*.png
mkdir -p "$OUT"; cp "$T"/shots/*.png "$OUT"/ && echo "Saved to $OUT"
