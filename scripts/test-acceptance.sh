#!/usr/bin/env bash
# Runs the acceptance cases of sdk-specs against the SDK, through the second protocol of the SDK
# test harness. It fails when a case that is not in compliance/acceptance-expected.txt does not
# pass, and when a case in that file passes. Usage:
#   scripts/test-acceptance.sh HARNESS SPECS
# with checkouts of PostHog/posthog-sdk-test-harness and PostHog/sdk-specs. Needs uv.
set -euo pipefail

harness=$(cd "${1:?usage: scripts/test-acceptance.sh HARNESS SPECS}" && pwd)
specs=$(cd "${2:?usage: scripts/test-acceptance.sh HARNESS SPECS}" && pwd)
root=$(cd "$(dirname "$0")/.." && pwd)
port=${PORT:-8087}
work=$(mktemp -d)
adapter=""
trap '[ -z "$adapter" ] || kill "$adapter" 2>/dev/null || true; rm -rf "$work"' EXIT

cd "$root"
# With symbols, because the exception cases look for stack frames.
blood build compliance.main --symbols -o "$work/adapter"
PORT=$port "$work/adapter" 2> "$work/adapter.log" &
adapter=$!
sleep 1
# An adapter that an earlier run left on the port would answer in place of this one.
kill -0 "$adapter" || { echo "the adapter did not start on port $port:" >&2; cat "$work/adapter.log" >&2; exit 1; }

# The harness exits with 1 while any case does not pass, which the comparison below decides.
status=0
(cd "$harness" && uv run posthog-test-harness-v2 run --specs "$specs" --acceptance-suite \
  --adapter-url "http://127.0.0.1:$port" --profile posthog-blood --timeout-ms 60000 \
  --report "$work/report.json") > "$work/run.log" 2>&1 || status=$?
if [ "$status" -gt 1 ] || [ ! -f "$work/report.json" ]; then
  echo "the harness ended with status $status:" >&2; cat "$work/run.log" >&2; exit 1
fi

python3 - "$work/report.json" > "$work/actual" <<'PYTHON'
import json, sys
results = json.load(open(sys.argv[1]))["results"]
passed = sum(1 for r in results if r["result"]["status"] == "passed")
for r in results:
    status = r["result"]["status"]
    if status not in ("passed", "not_selected"):
        print(f"{status} | {r['case_id']}")
# With the count, a case that is no longer selected shows as well as one that fails.
print(f"passed | {passed} cases")
PYTHON
grep -v '^#' "$root/compliance/acceptance-expected.txt" | grep -v '^$' | LC_ALL=C sort > "$work/expected"
LC_ALL=C sort "$work/actual" -o "$work/actual"
diff -u "$work/expected" "$work/actual" ||
  { echo "the cases that do not pass are not those of compliance/acceptance-expected.txt (- expected, + now)" >&2; exit 1; }
grep '^passed' "$work/actual"
echo "the acceptance cases are as expected"
