#!/usr/bin/env bash
# The whole backend regression, with a per-suite count.
#
# WHY THIS EXISTS: running the suites by hand and eyeballing the tails made it
# far too easy to report "everything passed" for a suite that never ran — a
# crashed suite prints no summary line at all, which looks the same as silence.
# Here a suite that produces no counts is reported as NOT RUN, separately from
# passing, and it fails the run.
#
#   npx wrangler pages dev --port 8788        (in another terminal)
#   bash scripts/run-regression.sh [round-label]

set -u
cd "$(dirname "$0")/.."

ROUND="${1:-round}"
OUT="${TMPDIR:-/tmp}/hsf-regression-$ROUND"
mkdir -p "$OUT"

total_pass=0
total_fail=0
not_run=0

printf '%-34s %8s %8s   %s\n' "SUITE" "PASSED" "FAILED" "STATUS"
printf '%s\n' "--------------------------------------------------------------------"

for f in tests/backend/*.test.mjs; do
  name="$(basename "$f")"
  log="$OUT/$name.log"
  node "$f" > "$log" 2>&1
  code=$?

  # Two summary shapes are in use across the suites.
  counted="$(grep -Eo 'PASSED [0-9]+ +FAILED [0-9]+' "$log" | tail -1)"
  if [ -n "$counted" ]; then
    p="$(echo "$counted" | awk '{print $2}')"
    fl="$(echo "$counted" | awk '{print $4}')"
  else
    p="$(grep -c '^PASS ' "$log")"
    fl="$(grep -c '^FAIL ' "$log")"
  fi

  if [ "$p" -eq 0 ] && [ "$fl" -eq 0 ]; then
    printf '%-34s %8s %8s   %s\n' "$name" "-" "-" "NOT RUN (exit $code)"
    not_run=$((not_run + 1))
    continue
  fi

  status="ok"
  if [ "$fl" -gt 0 ] || [ "$code" -ne 0 ]; then status="FAILING (exit $code)"; fi
  printf '%-34s %8s %8s   %s\n' "$name" "$p" "$fl" "$status"
  total_pass=$((total_pass + p))
  total_fail=$((total_fail + fl))
done

printf '%s\n' "--------------------------------------------------------------------"
printf '%-34s %8s %8s   %s\n' "TOTAL ($ROUND)" "$total_pass" "$total_fail" "not run: $not_run"
echo "logs: $OUT"

if [ "$total_fail" -gt 0 ] || [ "$not_run" -gt 0 ]; then exit 1; fi
exit 0
