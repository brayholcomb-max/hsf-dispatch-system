#!/bin/bash
# THE ROUND VERDICT OF ONE SHARDED CI ROUND (gate-shards-1, 2026-10-19).
#
#   bash scripts/gate-shards-ci-merge.sh <round> <shards> <artifacts dir> <run id>
#
# Run by the merge job of .github/workflows/release-gate-sharded.yml, after every shard job of the
# round has uploaded shard-r<round>-s<k>-<run id>/ {record.json, round.log, exit, leak}. Merges them
# (scripts/gate-shards.mjs merge) into the round log and round record a serial round writes, then
# applies EXACTLY the checks scripts/gate-two-rounds.sh applies to a round: the log's last
# "ROUND VERDICT: " line is GREEN on this sha, and the record is green, GREEN, this sha, clean, with
# no FAIL, NOT RUN, HARNESS FAILURE or missing gate. A shard whose result never arrived, or whose
# leak count is unknown, fails the round.
set -u
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)" || exit 1
ROUND="${1:?round}"; N="${2:?shards}"; DIR="${3:?artifacts dir}"; RUN="${4:?run id}"
case "$N" in [2-8]) ;; *) echo "shards must be 2..8"; exit 1 ;; esac
PLAN="release/shards/plan.json"
[ -s "$PLAN" ] || { echo "=== ROUND $ROUND NOT GREEN: no plan ==="; exit 1; }
WANT=$(git rev-parse HEAD | cut -c1-7)
LABEL=$(grep -o "OPERATOR_BUILD = 'Operator [^']*'" operator/operator.js | sed "s/.*Operator \([^']*\)'/\1/" | tr '.' '_')

ARGS=()
LEAK=0
K=1
while [ "$K" -le "$N" ]; do
  D="$DIR/shard-r$ROUND-s$K-$RUN"
  ARGS+=(--shard-record "$K=$D/record.json" --shard-log "$K=$D/round.log" --shard-exit "$K=$D/exit")
  L=$(cat "$D/leak" 2>/dev/null || echo "")
  case "$L" in ''|*[!0-9]*) echo "shard $K: leak count unknown — counted as a leak"; L=1 ;; esac
  LEAK=$((LEAK + L))
  K=$((K + 1))
done

node scripts/gate-shards.mjs merge --round "$ROUND" --plan "$PLAN" --machine-leak "$LEAK" "${ARGS[@]}"
CODE=$?

# The checks scripts/gate-two-rounds.sh makes, unchanged.
LOG=/tmp/gate-round-$ROUND.log
REC="release/RELEASE_RESULTS_${LABEL}_round$ROUND.json"
VERDICT=$(grep -E "^ROUND VERDICT: " "$LOG" 2>/dev/null | tail -1)
echo "gate round $ROUND exit=$CODE  ${VERDICT:-NO VERDICT LINE}"
grep -E "^suites:" "$LOG" 2>/dev/null | tail -1
grep -E "^(FAIL|NOT RUN|HARNESS FAILURE|SHARD PROBLEM) " "$LOG" 2>/dev/null | head -10
RECORD_OK=0
if [ -f "$REC" ]; then
  node -e "
    const d = JSON.parse(require('fs').readFileSync('$REC', 'utf8'));
    const good = d.green === true && d.verdict === 'GREEN' && d.source && d.source.short === '$WANT'.slice(0, 7)
      && d.source.dirty === false && d.suites && d.suites.fail === 0 && d.suites.not_run === 0
      && d.suites.harness_failure === 0 && (d.suites.missing || []).length === 0;
    console.log('round $ROUND record:', d.verdict, 'planned', d.suites && d.suites.planned, 'pass', d.suites && d.suites.pass, 'sha', d.source && d.source.short);
    process.exit(good ? 0 : 1);" && RECORD_OK=1
else
  echo "round $ROUND record: MISSING"
fi
if [ "$CODE" != "0" ] || [ "$VERDICT" != "ROUND VERDICT: GREEN ON $WANT" ] || [ "$RECORD_OK" != "1" ]; then
  echo "=== ROUND $ROUND NOT GREEN ==="; exit 1
fi
echo "=== ROUND $ROUND GREEN ==="
