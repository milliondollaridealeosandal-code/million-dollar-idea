#!/bin/sh
# MDI entry point for the isolated Harness² installation.
set -eu
HARNESS2_ROOT="${HARNESS2_ROOT:-$HOME/tools/harness2}"
if [ ! -x "$HARNESS2_ROOT/.venv/bin/python" ]; then
  printf 'Harness² is not installed at %s\n' "$HARNESS2_ROOT" >&2
  exit 1
fi
HARNESS2_ACTION="${1:-help}"
if [ "$#" -gt 0 ]; then shift; fi
case "$HARNESS2_ACTION" in
  demo) exec "$HARNESS2_ROOT/.venv/bin/harness2-demo" "$@" ;;
  check|setup|judge|report) exec "$HARNESS2_ROOT/.venv/bin/harness2-$HARNESS2_ACTION" "$@" ;;
  run) exec "$HARNESS2_ROOT/.venv/bin/harness2" "$@" ;;
  help) exec "$HARNESS2_ROOT/.venv/bin/harness2" --help ;;
  *) printf 'Use: %s [help|demo|check|setup|run|judge|report] [arguments]\n' "$0" >&2; exit 2 ;;
esac
