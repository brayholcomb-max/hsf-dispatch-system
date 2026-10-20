#!/bin/bash
# TWO FRESH-DATABASE GATE ROUNDS ON ONE EXACT COMMIT (5.0H.83).
#
#   bash scripts/gate-two-rounds.sh <short sha>
#   bash scripts/gate-two-rounds.sh <short sha> --shards N     (N >= 2: each round runs as N shards
#                                                               side by side; scripts/gate-round-sharded.sh)
#
# Round 2 runs only if round 1 is green. The last line is always
# "=== GATE SCRIPT DONE ===", and "=== BOTH ROUNDS GREEN ON <sha> ===" is
# printed only when BOTH of these hold for BOTH rounds:
#
#   * the round log ends with "ROUND VERDICT: GREEN ON <sha>", and
#   * the round record written by THIS run (newer than the start of this
#     script) says green: true, verdict GREEN, source.short <sha>, dirty false.
#
# WHY BOTH. The log alone can be stale (82's first attempt showed an old
# "202 PASS"). The record alone can be an older round's. And a process killed
# mid-round writes neither, which is exactly why neither may be assumed.
set -u
cd "$(dirname "$0")/.." || exit 1
WANT="${1:?usage: gate-two-rounds.sh <short sha>}"
done_() { echo "=== GATE SCRIPT DONE ==="; exit "$1"; }
# SHARDED ROUNDS (gate-shards-1, 2026-10-19). Without --shards, or with 1, nothing in this script
# changes. With N >= 2 only the command that RUNS a round changes: the sharded round writes its
# merged log and record exactly where a serial round writes its own, and every check below is
# applied to them unchanged — the same verdict line, the same record conditions.
SHARDS=1
if [ "${2:-}" = "--shards" ]; then SHARDS="${3:-}"; fi
case "$SHARDS" in [1-8]) ;; *) echo "REFUSING: --shards must be 1..8, got '$SHARDS'"; done_ 1 ;; esac

HEAD=$(git rev-parse --short HEAD)
DIRTY=$(git status --porcelain | grep -v -E "^\?\?" | grep -v -E "tests/browser/artifacts/|release/" | wc -l | tr -d ' ')
echo "HEAD $HEAD | dirty source files: $DIRTY | power: $(pmset -g batt 2>/dev/null | head -1 | sed "s/Now drawing from //")"
# THE SHA BY PREFIX, NOT BY git's ABBREVIATION (2026-10-20). `git rev-parse --short` grows to 8+
# characters when 7 are ambiguous in this repository (a7cb2d6c, 7a8898d8, f54c8815), while
# local-qualify.sh passes the 7-character short and the round records/verdict lines carry 7. The
# comparison is now "HEAD starts with WANT", which is exact for any WANT of 7+ characters.
case "$WANT" in [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;; *) echo "REFUSING: '$WANT' is not a 7+ character sha"; done_ 1 ;; esac
[ "$(git rev-parse HEAD | cut -c1-${#WANT})" = "$WANT" ] || { echo "REFUSING: HEAD $HEAD is not $WANT"; done_ 1; }
[ "$DIRTY" = "0" ] || { echo "REFUSING: $DIRTY dirty source files"; done_ 1; }

# deploy/ is what the browser suites load; it must be this commit's source.
mkdir -p deploy/operator
cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js manifest.webmanifest business-date-client.js _headers deploy/
cp driver-shared.mjs driver-sync.mjs event-queue.mjs driver-location.mjs deploy/
cp privacy.html support.html deploy/
rsync -a --delete assets/ deploy/assets/
cp operator/index.html operator/operator.js operator/operator.css operator/manifest.webmanifest deploy/operator/
for f in index.html app.js operator/operator.js operator/operator.css; do
  cmp -s "$f" "deploy/$f" || { echo "REFUSING: deploy/$f does not match source"; done_ 1; }
done

LABEL=$(grep -o "OPERATOR_BUILD = 'Operator [^']*'" operator/operator.js | sed "s/.*Operator \([^']*\)'/\1/" | tr '.' '_')
STAMP=$(mktemp)
for ROUND in 1 2; do
  touch "$STAMP"; sleep 1
  if [ "$SHARDS" = "1" ]; then
    bash scripts/gate-round.sh "$ROUND"
  else
    bash scripts/gate-round-sharded.sh "$ROUND" "$SHARDS"
  fi
  CODE=$?
  LOG=/tmp/gate-round-$ROUND.log
  REC="release/RELEASE_RESULTS_${LABEL}_round$ROUND.json"
  VERDICT=$(grep -E "^ROUND VERDICT: " "$LOG" 2>/dev/null | tail -1)
  echo "gate round $ROUND exit=$CODE  ${VERDICT:-NO VERDICT LINE}"
  grep -E "^suites:" "$LOG" 2>/dev/null | tail -1
  grep -E "^(FAIL|NOT RUN|HARNESS FAILURE) " "$LOG" 2>/dev/null | head -10
  RECORD_OK=0
  if [ -f "$REC" ] && [ "$REC" -nt "$STAMP" ]; then
    node -e "
      const d = JSON.parse(require('fs').readFileSync('$REC', 'utf8'));
      const good = d.green === true && d.verdict === 'GREEN' && d.source && d.source.short === '$WANT'.slice(0, 7)
        && d.source.dirty === false && d.suites && d.suites.fail === 0 && d.suites.not_run === 0
        && d.suites.harness_failure === 0 && (d.suites.missing || []).length === 0;
      console.log('round $ROUND record:', d.verdict, 'planned', d.suites && d.suites.planned, 'pass', d.suites && d.suites.pass, 'sha', d.source && d.source.short);
      process.exit(good ? 0 : 1);" && RECORD_OK=1
  else
    echo "round $ROUND record: MISSING or older than this round"
  fi
  if [ "$CODE" != "0" ] || [ "$VERDICT" != "ROUND VERDICT: GREEN ON $WANT" ] || [ "$RECORD_OK" != "1" ]; then
    echo "=== ROUND $ROUND NOT GREEN — stopping ==="; rm -f "$STAMP"; done_ 1
  fi
  echo "=== ROUND $ROUND GREEN ==="
done
rm -f "$STAMP"
echo "=== BOTH ROUNDS GREEN ON $WANT ==="
done_ 0
