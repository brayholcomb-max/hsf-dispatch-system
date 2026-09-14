#!/bin/bash
# RECORD A D1 RECOVERY POINT, OR REFUSE (5.0H.83).
#
#   bash scripts/d1-recovery-point.sh <label> [<timestamp YYYY-MM-DDTHH:MM:SSZ>]
#
# Prints "RECOVERY POINT <label> <timestamp> <bookmark>" and writes
# release/RECOVERY_POINT_<label>.json, exit 0. Anything else exits non-zero and
# leaves NO record behind.
#
# WHY THIS IS ITS OWN SCRIPT. The 5.0H.82 ship ran
#
#     wrangler d1 time-travel info ... > log || true
#     grep -o "bookmark is '...'" log | head -1 || die
#
# Wrangler answered Cloudflare authentication error 10000. `|| true` hid the
# exit code, and `head` exits 0 on empty input, so the guard passed with no
# bookmark and the release carried on. The bookmark was recovered afterwards,
# by timestamp. A recovery point nobody can restore to is not a recovery point.
#
# So every way this can be wrong is a refusal:
#   * wrangler's exit code is read, never masked;
#   * an error in the output refuses even when the exit code says 0;
#   * no bookmark, a malformed one, or two different ones refuses;
#   * the previous run's log and record are deleted FIRST, so a stale answer
#     can never be read as this run's;
#   * the record is read back and must carry the bookmark before success.
#
# It is READ-ONLY. It never restores anything; it prints the restore command a
# person would run, and that is all.
set -u

LABEL="${1:-}"
TS="${2:-}"
DB="${HSF_D1_NAME:-hsf-shared-data}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUTDIR="${HSF_RECOVERY_DIR:-$ROOT/release}"
# Overridable ONLY so the release-safety suite can prove the refusals with a
# stub. Production uses the pinned wrangler.
WRANGLER="${HSF_WRANGLER:-npx --yes wrangler@4.121.0}"

refuse() { echo "NO RECOVERY POINT: $*" >&2; rm -f "$REC"; exit 1; }

if ! echo "$LABEL" | grep -qE '^[A-Za-z0-9._-]+$'; then
  echo "NO RECOVERY POINT: usage: d1-recovery-point.sh <label> [<timestamp>]" >&2; exit 2
fi
mkdir -p "$OUTDIR" || { echo "NO RECOVERY POINT: cannot create $OUTDIR" >&2; exit 2; }
LOG="$OUTDIR/recovery-point-$LABEL.log"
REC="$OUTDIR/RECOVERY_POINT_$LABEL.json"

rm -f "$LOG" "$REC"
{ [ -e "$LOG" ] || [ -e "$REC" ]; } && refuse "could not clear the previous answer"

[ -n "$TS" ] || TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "$TS" | grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' \
  || refuse "timestamp '$TS' is not YYYY-MM-DDTHH:MM:SSZ"

CI=true CLOUDFLARE_ACCOUNT_ID="${CLOUDFLARE_ACCOUNT_ID:-00000000000000000000000000000000}" \
  $WRANGLER d1 time-travel info "$DB" --timestamp="$TS" > "$LOG" 2>&1
CODE=$?
[ "$CODE" -eq 0 ] || { tail -8 "$LOG" >&2; refuse "wrangler exited $CODE"; }
[ -s "$LOG" ] || refuse "wrangler printed nothing"
if grep -qiE 'ERROR|Authentication error|not authorized|code: [0-9]{4,}' "$LOG"; then
  tail -8 "$LOG" >&2; refuse "wrangler reported an error (exit code was 0)"
fi

HEX='[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}'
FOUND="$(grep -oE "bookmark (is )?'$HEX'" "$LOG" | grep -oE "$HEX" | sort -u)"
[ -n "$FOUND" ] || { tail -8 "$LOG" >&2; refuse "no bookmark in wrangler's answer"; }
[ "$(printf '%s\n' "$FOUND" | wc -l | tr -d ' ')" = "1" ] || refuse "more than one bookmark in the answer"
BOOKMARK="$FOUND"

cat > "$REC" <<EOF
{
  "label": "$LABEL",
  "database": "$DB",
  "timestamp": "$TS",
  "bookmark": "$BOOKMARK",
  "recorded_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "restore_command_not_run": "npx wrangler@4.121.0 d1 time-travel restore $DB --bookmark=$BOOKMARK"
}
EOF
grep -q "\"bookmark\": \"$BOOKMARK\"" "$REC" || refuse "the record did not keep the bookmark"

echo "RECOVERY POINT $LABEL $TS $BOOKMARK"
exit 0
