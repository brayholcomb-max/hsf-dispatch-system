#!/bin/bash
# LOCAL RELEASE QUALIFICATION (path C), in the repository (gate-fixture-reliability, 2026-09-30).
#
#   bash scripts/local-qualify.sh <sha> [--preflight-only] [--allow-battery] [--wait-ready] [--shards N]
#   bash scripts/local-qualify.sh --probe            # print what the watcher sees, run nothing
#
# Adapted from ~/Desktop/HSF_QUALIFICATION/local-qualify.reference.sh. Runs the SAME canonical gate
# the GitHub workflow runs (scripts/gate-two-rounds.sh -> scripts/gate-round.sh ->
# scripts/release-gate.mjs over every suite on disk), on a fresh detached checkout of the exact
# frozen SHA. Two rounds, sequential, round 2 only if round 1 is green.
#
#   SRC       the repository this script is in (override: HSF_QUAL_SRC). Any clone with the commit.
#   evidence  ~/Desktop/HSF_QUALIFICATION/<short sha>   (root override: HSF_QUAL_ROOT)
#   lock      ~/Desktop/HSF_QUALIFICATION/.qualify.lock (a directory; `info` holds pid, sha, start)
#
# --wait-ready     wait until the machine can take a round: AC power (unless --allow-battery), load
#                  average < 5, memory free >= 40%, all held for 60 s, and NO active qualification
#                  and no dev server. Then qualify. It never launches a duplicate.
# --allow-battery  explicit: run (or wait) on battery. Without it, battery power refuses.
# --preflight-only run every check and stop. Takes no lock.
# --shards N       (gate-shards-1) run each round as N shards side by side (scripts/gate-round-sharded.sh):
#                  one checkout per shard beside the qualification checkout (hsf-qual-<short>-s<k>), each
#                  with its own port (8790+), database, browsers and logs, merged into one round log and
#                  record that scripts/gate-two-rounds.sh judges exactly as it judges a serial round.
#                  Default 1 = the serial round, unchanged. 2-4 on this Mac (memory); more is for CI.
#                  The commit under test must itself contain the shard machinery.
#
# WHY THE WATCHER CANNOT SEE ITSELF (2026-09-30). An ad-hoc watcher used
# `pgrep -f "run-targeted|gate-round|pages dev"`. That pattern was part of the watcher's own shell
# command line, so pgrep always matched the watcher, and the gate never started. Detection here
# never greps a command line for a word. It reads `ps -o pid=,ppid=,args=`, takes argv[0] and
# argv[1] as tokens, and counts a process only when argv[0] is an interpreter (node, bash, sh) and
# argv[1] IS one of the gate scripts. The watcher's own PID and every ancestor are excluded, and a
# pipeline like `ps | awk '...release-gate.mjs...'` cannot match because awk is not an interpreter
# of a gate script. Plus the lock file, verified alive with kill -0.
#
# TEST-ONLY OVERRIDES (tests/harness/local-qualify.test.mjs; never set them for a real run):
#   HSF_QUAL_FAKE_POWER, HSF_QUAL_FAKE_LOAD, HSF_QUAL_FAKE_MEMFREE   mock the machine readings
#   HSF_QUAL_FAKE_DEV_SERVERS=none   ignore dev servers (so the test can run beside a targeted run)
#   HSF_QUAL_STABLE_SECS (60), HSF_QUAL_POLL_SECS (10), HSF_QUAL_WAIT_MAX_SECS (0 = forever)
#   HSF_QUAL_TEST_HOLD_SECS   take the lock, hold it this long, release, exit 0 — no gate
set -u

ORIG_ARGS="$*"
SHA_IN=""; PRE_ONLY=0; ALLOW_BATTERY=0; WAIT_READY=0; PROBE=0; SHARDS=1
NEXT_IS_SHARDS=0
for a in "$@"; do
  if [ "$NEXT_IS_SHARDS" = "1" ]; then SHARDS="$a"; NEXT_IS_SHARDS=0; continue; fi
  case "$a" in
    --preflight-only) PRE_ONLY=1 ;;
    --allow-battery)  ALLOW_BATTERY=1 ;;
    --wait-ready)     WAIT_READY=1 ;;
    --probe)          PROBE=1 ;;
    --shards)         NEXT_IS_SHARDS=1; SHARDS="" ;;
    --shards=*)       SHARDS="${a#--shards=}" ;;
    --*) echo "unknown flag $a"; exit 2 ;;
    *) SHA_IN="$a" ;;
  esac
done
case "$SHARDS" in [1-4]) ;; *) echo "--shards must be 1..4 on this machine (got '${SHARDS}'); more shards is a CI matrix"; exit 2 ;; esac

SRC="${HSF_QUAL_SRC:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
QROOT="${HSF_QUAL_ROOT:-$HOME/Desktop/HSF_QUALIFICATION}"
LOCK="$QROOT/.qualify.lock"
STABLE_SECS="${HSF_QUAL_STABLE_SECS:-60}"
POLL_SECS="${HSF_QUAL_POLL_SECS:-10}"
WAIT_MAX_SECS="${HSF_QUAL_WAIT_MAX_SECS:-0}"
LOAD_MAX=5
MEMFREE_MIN_WAIT=40
MEMFREE_MIN_PREFLIGHT=25
HOLDING_LOCK=0

fail() { echo "PREFLIGHT REFUSED: $*"; exit 1; }
now() { date +%s; }

# ---------------------------------------------------------------- machine readings
power_line() {
  if [ -n "${HSF_QUAL_FAKE_POWER:-}" ]; then echo "$HSF_QUAL_FAKE_POWER"; return; fi
  if command -v pmset >/dev/null 2>&1; then pmset -g batt 2>/dev/null | head -1; return; fi
  # Linux: AC if any mains supply reports online; no battery at all counts as AC.
  local on=""; for f in /sys/class/power_supply/*/online; do [ -r "$f" ] && on="$on$(cat "$f")"; done
  case "$on" in *1*|"") echo "AC Power" ;; *) echo "Battery Power" ;; esac
}
on_ac() { power_line | grep -q "AC Power"; }
load1() {
  if [ -n "${HSF_QUAL_FAKE_LOAD:-}" ]; then echo "$HSF_QUAL_FAKE_LOAD"; return; fi
  if [ -r /proc/loadavg ]; then cut -d' ' -f1 /proc/loadavg; return; fi
  sysctl -n vm.loadavg 2>/dev/null | tr -d '{}' | awk '{print $1}'
}
memfree_pct() {
  if [ -n "${HSF_QUAL_FAKE_MEMFREE:-}" ]; then echo "$HSF_QUAL_FAKE_MEMFREE"; return; fi
  if command -v memory_pressure >/dev/null 2>&1; then
    memory_pressure 2>/dev/null | awk -F': ' '/free percentage/{gsub("%","",$2); print $2+0}'; return
  fi
  awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if (t) printf "%d\n", a*100/t; else print 0}' /proc/meminfo 2>/dev/null
}
lt() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0 < b+0)}'; }
ge() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0 >= b+0)}'; }

# ---------------------------------------------------------------- what else is running
# PIDs never to count: this script and every ancestor up to init.
self_and_ancestors() {
  local p=$$ out=""
  while [ -n "$p" ] && [ "$p" != "0" ] && [ "$p" != "1" ]; do
    out="$out $p"
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  done
  echo "$out "
}
# One line per active gate process: "<pid> <args>". argv[0] must be an interpreter and argv[1] must
# be the gate script itself (relative or absolute), so no grep of a command line can ever match.
gate_processes() {
  local skip; skip=$(self_and_ancestors)
  ps -axo pid=,args= 2>/dev/null | awk -v skip="$skip" '
    {
      pid = $1; a0 = $2; a1 = $3
      if (index(skip, " " pid " ")) next
      n = split(a0, p0, "/"); b0 = p0[n]
      if (b0 != "node" && b0 != "bash" && b0 != "sh") next
      if (a1 ~ /(^|\/)scripts\/(release-gate\.mjs|gate-round\.sh|gate-round-sharded\.sh|gate-two-rounds\.sh)$/ || \
          a1 ~ /^(release-gate\.mjs|gate-round\.sh|gate-round-sharded\.sh|gate-two-rounds\.sh)$/) {
        line = $0; sub(/^[ \t]*/, "", line); print line
      }
    }'
}
# Dev servers a round would kill (gate-round.sh kills every workerd / pages dev on the machine).
dev_servers() {
  [ "${HSF_QUAL_FAKE_DEV_SERVERS:-}" = "none" ] && return 0
  local skip; skip=$(self_and_ancestors)
  ps -axo pid=,args= 2>/dev/null | awk -v skip="$skip" '
    {
      pid = $1; a0 = $2
      if (index(skip, " " pid " ")) next
      n = split(a0, p0, "/"); b0 = p0[n]
      hit = 0
      if (b0 == "workerd") hit = 1
      if (b0 == "node" || b0 == "wrangler") {
        w = (b0 == "wrangler")
        for (i = 3; i <= NF; i++) if ($i ~ /(^|\/)wrangler(\.js)?$|^wrangler@/) w = 1
        for (i = 3; i < NF; i++) if (w && $i == "pages" && $(i+1) == "dev") hit = 1
      }
      if (hit) { line = $0; sub(/^[ \t]*/, "", line); print line }
    }'
}
lock_field() { sed -n "s/^$1=//p" "$LOCK/info" 2>/dev/null | head -1; }
# Prints a reason and returns 0 when a qualification is active (other than this process).
active_qualification() {
  if [ -d "$LOCK" ]; then
    local lpid; lpid=$(lock_field pid)
    if [ -n "$lpid" ] && [ "$lpid" != "$$" ] && kill -0 "$lpid" 2>/dev/null; then
      echo "lock held by pid $lpid (sha $(lock_field sha), started $(lock_field started))"; return 0
    fi
  fi
  local g; g=$(gate_processes)
  if [ -n "$g" ]; then echo "gate process running: $(echo "$g" | head -1 | cut -c1-160)"; return 0; fi
  return 1
}

# ---------------------------------------------------------------- the lock (mkdir is atomic)
release_lock() {
  [ "$HOLDING_LOCK" = "1" ] || return 0
  [ "$(lock_field pid)" = "$$" ] && rm -rf "$LOCK"
  HOLDING_LOCK=0
}
acquire_lock() {
  mkdir -p "$QROOT" || fail "cannot create $QROOT"
  local tries=0
  while [ $tries -lt 3 ]; do
    tries=$((tries + 1))
    if mkdir "$LOCK" 2>/dev/null; then
      HOLDING_LOCK=1
      printf 'pid=%s\nsha=%s\nstarted=%s\nargs=%s\n' "$$" "${SHA:-none}" "$(date -u +%FT%TZ)" "$ORIG_ARGS" > "$LOCK/info"
      trap 'release_lock' EXIT
      trap 'release_lock; exit 130' INT TERM HUP
      return 0
    fi
    local lpid; lpid=$(lock_field pid)
    if [ -z "$lpid" ]; then
      # Just created by someone else and not yet written, or a crash between mkdir and write.
      # Young: somebody is taking it. Old (> 60 s) with no pid: stale.
      local age; age=$(( $(now) - $(stat -c %Y "$LOCK" 2>/dev/null || stat -f %m "$LOCK" 2>/dev/null || now) ))
      if [ "$age" -lt 60 ]; then echo "REFUSED: another qualification is taking the lock right now ($LOCK)"; exit 1; fi
    elif kill -0 "$lpid" 2>/dev/null; then
      echo "REFUSED: another qualification is active — lock held by pid $lpid (sha $(lock_field sha), started $(lock_field started)). Not launching a duplicate."
      exit 1
    fi
    # STALE: clear it only under a second mkdir mutex, and only after re-reading that the pid is
    # still the dead one — two watchers clearing the same stale lock must not remove a fresh one.
    if mkdir "$LOCK.clearing" 2>/dev/null; then
      local again; again=$(lock_field pid)
      if [ "$again" = "$lpid" ] && { [ -z "$again" ] || ! kill -0 "$again" 2>/dev/null; }; then
        echo "cleared stale lock (pid ${lpid:-none} is not running; sha $(lock_field sha), started $(lock_field started))"
        rm -rf "$LOCK"
      fi
      rmdir "$LOCK.clearing" 2>/dev/null
    else
      sleep 1
    fi
  done
  echo "REFUSED: could not take $LOCK"; exit 1
}

# ---------------------------------------------------------------- probe
if [ "$PROBE" = "1" ]; then
  echo "power: $(power_line | sed 's/.*from //')"
  echo "load1: $(load1)"
  echo "memfree_pct: $(memfree_pct)"
  if why=$(active_qualification); then echo "active: YES — $why"; else echo "active: NO"; fi
  d=$(dev_servers); if [ -n "$d" ]; then echo "dev_servers: YES — $(echo "$d" | head -1 | cut -c1-160)"; else echo "dev_servers: NO"; fi
  exit 0
fi

[ -n "$SHA_IN" ] || { echo "usage: local-qualify.sh <sha> [--preflight-only] [--allow-battery] [--wait-ready] [--shards N] | --probe"; exit 2; }
cd "$SRC" || exit 1
SHA=$(git rev-parse --verify "$SHA_IN^{commit}" 2>/dev/null) || { echo "REFUSED: unknown sha $SHA_IN"; exit 1; }
SHORT=${SHA:0:7}
DIR="$(dirname "$SRC")/hsf-qual-$SHORT"
EVID="$QROOT/$SHORT"

# ---------------------------------------------------------------- --wait-ready
if [ "$WAIT_READY" = "1" ]; then
  echo "== waiting until the machine is ready for $SHORT (AC$( [ "$ALLOW_BATTERY" = 1 ] && echo ' not required'), load < $LOAD_MAX, memory free >= $MEMFREE_MIN_WAIT%, for ${STABLE_SECS}s; no active qualification) =="
  WAIT_START=$(now); READY_SINCE=""; LAST_WHY=""
  while true; do
    WHY=""
    if [ "$ALLOW_BATTERY" != "1" ] && ! on_ac; then WHY="not on AC power"; fi
    L=$(load1); M=$(memfree_pct)
    [ -z "$WHY" ] && ! lt "${L:-99}" "$LOAD_MAX" && WHY="load $L >= $LOAD_MAX"
    [ -z "$WHY" ] && ! ge "${M:-0}" "$MEMFREE_MIN_WAIT" && WHY="memory free ${M}% < ${MEMFREE_MIN_WAIT}%"
    if [ -z "$WHY" ] && A=$(active_qualification); then WHY="active qualification: $A"; fi
    if [ -z "$WHY" ]; then D=$(dev_servers); [ -n "$D" ] && WHY="a dev server is running: $(echo "$D" | head -1 | cut -c1-120)"; fi
    T=$(now)
    if [ -z "$WHY" ]; then
      [ -z "$READY_SINCE" ] && { READY_SINCE=$T; echo "$(date -u +%T) ready (load $L, memory free ${M}%) — holding for ${STABLE_SECS}s"; }
      if [ $((T - READY_SINCE)) -ge "$STABLE_SECS" ]; then echo "$(date -u +%T) READY for ${STABLE_SECS}s"; break; fi
    else
      [ -n "$READY_SINCE" ] && echo "$(date -u +%T) no longer ready: $WHY"
      READY_SINCE=""
      [ "$WHY" != "$LAST_WHY" ] && echo "$(date -u +%T) waiting: $WHY"
    fi
    LAST_WHY="$WHY"
    if [ "$WAIT_MAX_SECS" != "0" ] && [ $((T - WAIT_START)) -ge "$WAIT_MAX_SECS" ]; then
      echo "WAIT TIMED OUT after ${WAIT_MAX_SECS}s: ${WHY:-ready but not yet for ${STABLE_SECS}s}"; exit 3
    fi
    sleep "$POLL_SECS"
  done
fi

# ---------------------------------------------------------------- the lock, before anything else
# --preflight-only takes no lock; it reports an active qualification as a refusal instead.
if [ "$PRE_ONLY" = "1" ]; then
  if A=$(active_qualification); then fail "a qualification is active: $A"; fi
else
  acquire_lock
  # The lock is ours; a gate process that is not ours still means somebody launched a round
  # without the lock. Never run beside it.
  if G=$(gate_processes) && [ -n "$G" ]; then fail "a gate is already running without the lock: $(echo "$G" | head -1 | cut -c1-160)"; fi
  echo "lock taken: $LOCK (pid $$, sha $SHORT)"
  if [ -n "${HSF_QUAL_TEST_HOLD_SECS:-}" ]; then
    echo "TEST HOLD: holding the lock ${HSF_QUAL_TEST_HOLD_SECS}s, no gate"
    # In the background and waited on: bash runs a trap only after a FOREGROUND child returns, so a
    # foreground sleep would hold the lock through a SIGTERM for the whole hold.
    sleep "$HSF_QUAL_TEST_HOLD_SECS" & HOLD=$!
    trap 'kill $HOLD 2>/dev/null; release_lock; exit 143' INT TERM HUP
    wait $HOLD; exit 0
  fi
fi

echo "== preflight for $SHA =="
# Power and sleep.
if ! on_ac; then
  [ "$ALLOW_BATTERY" = "1" ] || fail "not on AC power (plug the Mac in, or pass --allow-battery explicitly)"
  echo "WARNING: on battery, allowed by --allow-battery. Keep the lid open (a closed lid on battery sleeps the Mac)."
fi
# Toolchain equivalence.
node -v | grep -q '^v24\.' || fail "node is $(node -v), CI uses 24.x"
SQV=$(sqlite3 --version | cut -d' ' -f1); node -e "const [a,b]='$SQV'.split('.').map(Number);process.exit(a>3||(a===3&&b>=47)?0:1)" || fail "sqlite3 $SQV < 3.47"
sqlite3 :memory: "CREATE TABLE t(x); CREATE TRIGGER p BEFORE UPDATE ON t BEGIN SELECT RAISE(ABORT, 'a ' || 'b'); END; SELECT 1;" >/dev/null || fail "sqlite3 cannot read the HSF schema construct"
command -v lsof >/dev/null || fail "lsof missing"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -x "$CHROME" ] || fail "Chrome not found"
[ -s ~/.hsf/routes-key ] || fail "~/.hsf/routes-key missing (map suite would be NOT RUN)"
# .dev.vars: exactly the four names CI writes.
NAMES=$(grep -E '^[A-Z_]+=' "$SRC/.dev.vars" 2>/dev/null | cut -d= -f1 | sort | tr '\n' ' ')
[ "$NAMES" = "HSF_BRIDGE_SECRET HSF_MAPS_BROWSER_KEY HSF_OPERATOR_TOKEN HSF_TEST_CONTROLS " ] \
  || fail ".dev.vars names are [$NAMES], CI writes exactly the four dev vars"
# Nothing else may be using the test machinery: gate-round.sh kills EVERY workerd / pages dev.
D=$(dev_servers); [ -n "$D" ] && fail "a dev server is running (an agent may still be testing): $(echo "$D" | head -1 | cut -c1-120)"
ps ax -o command= | grep "hsf-chrome-" | grep -v grep >/dev/null && fail "a harness Chrome is running"
# Memory: pressure, not 'free RAM'. macOS reports % free after compression/purgeable.
FREEPCT=$(memfree_pct)
ge "${FREEPCT:-0}" "$MEMFREE_MIN_PREFLIGHT" || fail "memory free percentage ${FREEPCT}% < ${MEMFREE_MIN_PREFLIGHT}% (close heavy apps)"
DISK=$(df -g ~ 2>/dev/null | awk 'NR==2{print $4}'); [ "${DISK:-0}" -ge 20 ] || fail "only ${DISK} GB disk free"
echo "ok: $(power_line | sed 's/.*from //') | node $(node -v) | sqlite3 $SQV | $("$CHROME" --version) | load $(load1) | mem free ${FREEPCT}% | swap $(sysctl -n vm.swapusage 2>/dev/null | awk '{print $6}') used | disk ${DISK} GB"
[ "$PRE_ONLY" = "1" ] && { echo "PREFLIGHT OK (no round run)"; exit 0; }

# A fresh checkout of the exact frozen sha. Never reuse an agent worktree.
[ -e "$DIR" ] && fail "$DIR already exists (remove it with git worktree remove, it is a prior qualification)"
if [ "$SHARDS" != "1" ]; then
  # Each shard gets its own checkout beside this one; a leftover one is a prior qualification's.
  for k in 1 2 3 4; do [ -e "$DIR-s$k" ] && fail "$DIR-s$k already exists (remove it with git worktree remove, it is a prior qualification's shard)"; done
  git cat-file -e "$SHA:scripts/gate-round-sharded.sh" 2>/dev/null \
    || fail "$SHORT predates gate shards (no scripts/gate-round-sharded.sh in that commit); qualify it with --shards 1"
fi
git worktree add --detach "$DIR" "$SHA" >/dev/null || fail "worktree add failed"
( umask 077; grep -E '^(HSF_OPERATOR_TOKEN|HSF_BRIDGE_SECRET|HSF_TEST_CONTROLS|HSF_MAPS_BROWSER_KEY)=' "$SRC/.dev.vars" > "$DIR/.dev.vars" )
cd "$DIR" || exit 1
[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "checkout is not $SHA"
[ -z "$(git status --porcelain | grep -v '^??')" ] || fail "checkout is dirty"
mkdir -p "$EVID"
export CHROME_PATH="$CHROME"

# Machine sampler (the Mac equivalent of the CI step).
( while true; do
    echo "$(date -u +%T) load=$(sysctl -n vm.loadavg | tr -d '{}') memfree=$(memory_pressure | awk -F': ' '/free percentage/{print $2}') swap=$(sysctl -n vm.swapusage | awk '{print $6}') power=$(pmset -g batt | head -1 | sed 's/.*from //')"
    ps -axo rss=,pcpu=,comm= | sort -rn | head -3 | awk '{printf "   %6d MB %5s%% %s\n",$1/1024,$2,$3}'
    sleep 5
  done ) > "$EVID/gate-machine.log" 2>&1 &
SAMPLER=$!
trap 'kill $SAMPLER 2>/dev/null; release_lock' EXIT

{
  echo "qualification path: LOCAL CANONICAL (path C), scripts/local-qualify.sh from $SRC"
  echo "sha: $SHA"
  echo "operator build: $(grep -o "OPERATOR_BUILD = 'Operator [^']*'" operator/operator.js | head -1)"
  echo "driver build:   $(grep -o 'Driver build [0-9.]*' app.js | head -1)"
  echo "driver cache:   $(grep -o 'hsf-driver-v[0-9]*' precache-manifest.js | head -1)"
  echo "migrations:     $(ls migrations/*.sql | tail -1)"
  echo "power:          $(power_line | sed 's/.*from //')$( [ "$ALLOW_BATTERY" = 1 ] && echo ' (--allow-battery)')"
  [ "$SHARDS" != "1" ] && echo "shards:         $SHARDS per round (scripts/gate-round-sharded.sh; checkouts $DIR-s1..s$SHARDS, ports 8790+)"
  echo "machine: $(sysctl -n machdep.cpu.brand_string) $(sysctl -n hw.ncpu) cpu, $(( $(sysctl -n hw.memsize) / 1073741824 )) GB, macOS $(sw_vers -productVersion)"
  echo "started: $(date -u +%FT%TZ)"
} | tee "$EVID/QUALIFICATION.txt"

# Sleep prevention for the whole run; the rounds run sequentially inside.
if [ "$SHARDS" = "1" ]; then
caffeinate -dimsu bash scripts/gate-two-rounds.sh "$SHORT" 2>&1 | tee "$EVID/two-rounds.txt"
RESULT=${PIPESTATUS[0]}
else
# No earlier sharded run's shard logs may be copied in as this one's (the lock is ours: nothing
# else is writing them).
rm -f /tmp/gate-round-[0-9]-s[0-9].log /tmp/gate-shard-[0-9]-s[0-9].txt
caffeinate -dimsu bash scripts/gate-two-rounds.sh "$SHORT" --shards "$SHARDS" 2>&1 | tee "$EVID/two-rounds.txt"
RESULT=${PIPESTATUS[0]}
[ -d release/shards ] && cp -R release/shards "$EVID/shards"
fi

cp /tmp/gate-round-*.log /tmp/gate-migrate-*.log /tmp/gate-seed-*.log /tmp/gate-cutover-*.log "$EVID/" 2>/dev/null
cp release/RELEASE_RESULTS_*_round*.json release/RELEASE_PROGRESS_*_round*.json "$EVID/" 2>/dev/null
for f in release/test-server*.log release/proxy-drop-*.log; do [ -e "$f" ] && sed -E 's/AIza[0-9A-Za-z_-]{20,}/[REDACTED]/g' "$f" > "$EVID/$(basename "$f")"; done
echo "finished: $(date -u +%FT%TZ) exit=$RESULT" | tee -a "$EVID/QUALIFICATION.txt"
grep -q "=== BOTH ROUNDS GREEN ON $SHORT ===" "$EVID/two-rounds.txt" \
  && echo "QUALIFIED: both rounds green on $SHA (evidence $EVID)" \
  || echo "NOT QUALIFIED on $SHA (evidence $EVID)"
exit $RESULT
