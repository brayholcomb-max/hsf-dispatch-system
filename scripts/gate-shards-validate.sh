#!/bin/bash
# PROVE A SHARDED ROUND IS THE SERIAL ROUND (gate-shards-1, 2026-10-19).
#
#   bash scripts/gate-shards-validate.sh <baseline sha> <baseline evidence dir> [shards=3]
#   e.g. bash scripts/gate-shards-validate.sh d9af36b718c98b3781de65d56453c8bcf71076f0 ~/Desktop/HSF_QUALIFICATION/d9af36b 3
#
# Takes a commit that has ALREADY been through a serial round (its evidence directory holds that
# round's record), runs ONE sharded round of the same product and suites, and compares the two:
# the same gate list, every gate PASS, and the same assertion count per suite — every difference
# listed and classified (the suite file itself differs / the count differs between the two serial
# rounds too / unexplained).
#
# THE VALIDATION COMMIT. The baseline commit does not contain the shard machinery (the gate scripts
# are read from the commit under test, as local-qualify.sh does), so this builds one: the baseline
# tree with ONLY the harness files brought over from this branch, by a three-way merge against
# their common ancestor so the release line's own harness edits are kept (e.g. its test server's
# name-enrolment binding, its deploy/ file list). Product code and every suite file other than the
# two harness-owned ones (api-contract's port fix, test-harness's tag scope) are the baseline's,
# byte for byte; the report lists every tests/ file that differs. The commit is made detached in a
# fresh checkout beside this one and is never pushed.
#
# SAFETY. Takes the qualification lock exactly as local-qualify.sh does (an official gate waiting
# with --wait-ready waits for this, and this refuses while one runs). Refuses if any dev server or
# harness browser is already running. Runs at nice 19, on ports 8790+ only. Every server it starts
# is stopped by the shards' own round traps; it checks the ports are free at the end.
set -u
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_IN="${1:?usage: gate-shards-validate.sh <baseline sha> <baseline evidence dir> [shards]}"
EVBASE="${2:?usage: gate-shards-validate.sh <baseline sha> <baseline evidence dir> [shards]}"
N="${3:-3}"
case "$N" in [2-4]) ;; *) echo "shards must be 2..4 on this machine"; exit 2 ;; esac
QROOT="${HSF_QUAL_ROOT:-$HOME/Desktop/HSF_QUALIFICATION}"
LOCK="$QROOT/.qualify.lock"
DEVVARS_FROM="${HSF_DEVVARS_FROM:-$HOME/Desktop/hsf-gr2/.dev.vars}"
cd "$SRC" || exit 1
BASE=$(git rev-parse --verify "$BASE_IN^{commit}" 2>/dev/null) || { echo "unknown sha $BASE_IN"; exit 2; }
BSHORT=${BASE:0:7}
HARN=$(git rev-parse HEAD)
VAL="$(dirname "$SRC")/hsf-shardval-$BSHORT"
EVID="$QROOT/shard-validation-$BSHORT-n$N"
fail() { echo "VALIDATION REFUSED: $*"; exit 1; }

# ---- what is ours to bring over --------------------------------------------------------------
# Three-way merged onto the baseline (the release line may have edited them too):
MERGE_FILES="scripts/gate-round.sh scripts/gate-two-rounds.sh scripts/release-gate.mjs scripts/gate-accounting.mjs
scripts/test-server.mjs scripts/run-targeted.mjs tests/browser/_chrome.mjs tests/browser/api-contract.browser.mjs
tests/backend/test-harness.test.mjs"
# Harness-only files that the baseline may not have at all:
COPY_FILES="scripts/local-qualify.sh scripts/machine-sleep.mjs tests/browser/_dev-proxy.mjs scripts/gate-shard-plan.mjs
scripts/gate-shards.mjs scripts/gate-round-sharded.sh scripts/gate-shards-ci-merge.sh scripts/gate-durations.json
scripts/gate-shards-validate.sh tests/harness/gate-shards.test.mjs tests/harness/local-qualify.test.mjs
tests/harness/machine-sleep.test.mjs tests/harness/dev-proxy.test.mjs tests/harness/dev-proxy-browser.test.mjs"

# ---- the baseline's serial round -------------------------------------------------------------
BREC1=""; BREC2=""
for f in "$EVBASE"/RELEASE_RESULTS_*_round1.json; do
  [ -e "$f" ] || continue
  node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(d.source&&d.source.sha===process.argv[2]?0:1)' "$f" "$BASE" && BREC1="$f"
done
for f in "$EVBASE"/RELEASE_RESULTS_*_round2.json; do
  [ -e "$f" ] || continue
  node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.exit(d.source&&d.source.sha===process.argv[2]?0:1)' "$f" "$BASE" && BREC2="$f"
done
[ -n "$BREC1" ] || fail "no round-1 record for $BASE in $EVBASE"
echo "baseline: $BASE round 1 record $BREC1${BREC2:+ (round 2: $BREC2)}"

# ---- the machine -----------------------------------------------------------------------------
lock_pid() { sed -n 's/^pid=//p' "$LOCK/info" 2>/dev/null | head -1; }
if [ -d "$LOCK" ]; then
  P=$(lock_pid)
  if [ -n "$P" ] && kill -0 "$P" 2>/dev/null; then fail "a qualification holds $LOCK (pid $P, $(sed -n 's/^sha=//p' "$LOCK/info"))"; fi
fi
pgrep -f "pages dev" >/dev/null && fail "a dev server is running (pgrep 'pages dev'); not killing somebody else's server"
pgrep -f workerd >/dev/null && fail "a workerd is running; not killing somebody else's server"
ps ax -o command= | grep "hsf-chrome-" | grep -v grep >/dev/null && fail "a harness Chrome is running"
node -v | grep -q '^v24\.' || fail "node is $(node -v), the gate uses 24.x"
[ -s "$HOME/.hsf/routes-key" ] || fail "~/.hsf/routes-key missing (the map suite would be NOT RUN)"
[ -f "$DEVVARS_FROM" ] || fail "no .dev.vars at $DEVVARS_FROM (HSF_DEVVARS_FROM)"
NAMES=$(grep -E '^[A-Z_]+=' "$DEVVARS_FROM" | cut -d= -f1 | sort | tr '\n' ' ')
[ "$NAMES" = "HSF_BRIDGE_SECRET HSF_MAPS_BROWSER_KEY HSF_OPERATOR_TOKEN HSF_TEST_CONTROLS " ] || fail ".dev.vars names are [$NAMES]"
[ -e "$VAL" ] && fail "$VAL exists (a previous validation; git worktree remove it first)"
for k in 1 2 3 4; do [ -e "$VAL-s$k" ] && fail "$VAL-s$k exists (git worktree remove it first)"; done

mkdir -p "$QROOT"
if ! mkdir "$LOCK" 2>/dev/null; then
  # Only a STALE lock (its pid is not running) is ever cleared, and only after reading it again.
  P=$(lock_pid)
  { [ -n "$P" ] && kill -0 "$P" 2>/dev/null; } && fail "a qualification just took $LOCK (pid $P)"
  [ -z "$P" ] && fail "$LOCK exists with no pid (being taken right now, or a crash); look before clearing it"
  rm -rf "$LOCK"; mkdir "$LOCK" 2>/dev/null || fail "cannot take $LOCK"
  echo "cleared stale lock (pid $P is not running)"
fi
printf 'pid=%s\nsha=%s\nstarted=%s\nargs=%s\n' "$$" "$BASE" "$(date -u +%FT%TZ)" "gate-shards-validate $BSHORT n$N" > "$LOCK/info"
release() { [ "$(lock_pid)" = "$$" ] && rm -rf "$LOCK"; }
trap 'release' EXIT
trap 'release; exit 130' INT TERM HUP
echo "lock taken: $LOCK"

# ---- the validation commit ---------------------------------------------------------------------
git worktree add --detach "$VAL" "$BASE" >/dev/null 2>&1 || fail "worktree add $VAL failed"
MB=$(git merge-base "$BASE" "$HARN")
CONFLICTS=""
for f in $MERGE_FILES; do
  mkdir -p "$(dirname "$VAL/$f")"
  if ! git cat-file -e "$BASE:$f" 2>/dev/null; then git show "$HARN:$f" > "$VAL/$f"; continue; fi
  git show "$MB:$f" > "$VAL/.mb.tmp" 2>/dev/null || : > "$VAL/.mb.tmp"
  git show "$HARN:$f" > "$VAL/.theirs.tmp"
  git merge-file -q "$VAL/$f" "$VAL/.mb.tmp" "$VAL/.theirs.tmp" || CONFLICTS="$CONFLICTS $f"
done
rm -f "$VAL/.mb.tmp" "$VAL/.theirs.tmp"
[ -z "$CONFLICTS" ] || fail "three-way merge conflicts in:$CONFLICTS (resolve by hand in $VAL)"
for f in $COPY_FILES; do
  git cat-file -e "$HARN:$f" 2>/dev/null || continue
  mkdir -p "$(dirname "$VAL/$f")"; git show "$HARN:$f" > "$VAL/$f"
  case "$f" in *.sh) chmod +x "$VAL/$f" ;; esac
done
( cd "$VAL" && for f in $(git ls-files -m -o --exclude-standard); do
    case "$f" in
      *.mjs|*.js) node --check "$f" || { echo "SYNTAX: $f"; exit 1; } ;;
      *.sh) bash -n "$f" || { echo "SYNTAX: $f"; exit 1; } ;;
    esac
  done ) || fail "a merged file does not parse"
( cd "$VAL" && git add -A scripts tests && git -c user.name="gate-shards validation" -c user.email="noreply@anthropic.com" \
    commit -q -m "VALIDATION ONLY (never pushed): $BSHORT + gate-shards-1 harness ${HARN:0:8}" ) || fail "commit failed"
VSHA=$(git -C "$VAL" rev-parse HEAD)
echo "validation commit: $VSHA ($BSHORT + harness from ${HARN:0:8})"
( umask 077; cp "$DEVVARS_FROM" "$VAL/.dev.vars" )
mkdir -p "$EVID"
git -C "$VAL" diff --name-only "$BASE" "$VSHA" > "$EVID/changed-files.txt"
grep '^tests/' "$EVID/changed-files.txt" > "$EVID/changed-tests.txt"
echo "files changed vs baseline: $(wc -l < "$EVID/changed-files.txt" | tr -d ' ') ($(wc -l < "$EVID/changed-tests.txt" | tr -d ' ') under tests/)"

# ---- one sharded round -----------------------------------------------------------------------
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
T0=$(date +%s)
( cd "$VAL" && caffeinate -dimsu nice -n 19 bash scripts/gate-round-sharded.sh 1 "$N" ) 2>&1 | tee "$EVID/round-1.txt"
CODE=${PIPESTATUS[0]}
T1=$(date +%s)
echo "sharded round 1 exit=$CODE in $(( (T1 - T0) / 60 )) min $(( (T1 - T0) % 60 )) s" | tee -a "$EVID/round-1.txt"

# Every server stopped? (the shards' round traps stop what they started)
LEFT=$(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | grep -iE "wrangler|workerd" || true)
if [ -n "$LEFT" ]; then echo "WARNING: still listening after the round:"; echo "$LEFT"; else echo "no wrangler/workerd listening"; fi | tee -a "$EVID/round-1.txt"

LABEL=$(grep -o "OPERATOR_BUILD = 'Operator [^']*'" "$VAL/operator/operator.js" | sed "s/.*Operator \([^']*\)'/\1/" | tr '.' '_')
cp "/tmp/gate-round-1.log" "$EVID/gate-round-1.log" 2>/dev/null
cp "$VAL/release/RELEASE_RESULTS_${LABEL}_round1.json" "$EVID/" 2>/dev/null
cp -R "$VAL/release/shards" "$EVID/shards" 2>/dev/null

# ---- the comparison --------------------------------------------------------------------------
node scripts/gate-shards.mjs compare --baseline "$BREC1" ${BREC2:+--baseline2 "$BREC2"} \
  --candidate "$VAL/release/RELEASE_RESULTS_${LABEL}_round1.json" \
  --changed-tests "$EVID/changed-tests.txt" --history "$QROOT" --out "$EVID/compare.json" | tee "$EVID/compare.txt"
CMP=${PIPESTATUS[0]}
echo "evidence: $EVID"
echo "validation checkout: $VAL (and $VAL-s1..s$N); remove with git worktree remove when done"
[ "$CODE" = "0" ] && [ "$CMP" = "0" ] && { echo "=== SHARDED ROUND EQUIVALENT TO THE SERIAL ROUND ON $BSHORT ==="; exit 0; }
echo "=== NOT SHOWN EQUIVALENT (round exit $CODE, compare exit $CMP) ==="
exit 1
