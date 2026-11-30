#!/bin/bash
# Proves tests/run-autotest.sh fails when it should: a failed assertion, a crash, a missing completion marker
# and a hang must each exit non-zero. Run after changing the runner.
cd "$(dirname "$0")/.."
ok=0
for mode in fail crash nodone hang; do
  RELAY_TEST_INJECT=$mode RELAY_TEST_TIMEOUT=25 ./tests/run-autotest.sh > "/tmp/relay-runner-$mode.txt" 2>&1
  code=$?
  if [ $code -ne 0 ]; then echo "PASS runner exits $code when the suite is made to $mode: $(grep '^RESULT' /tmp/relay-runner-$mode.txt)"
  else echo "FAIL runner exited 0 for $mode"; ok=1; fi
done
exit $ok
