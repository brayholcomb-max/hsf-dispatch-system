#!/bin/bash
# Deploy the High School Firewood app to Cloudflare Pages — ON DEMAND ONLY.
# Never runs automatically. Run it yourself, or tell Claude Code "deploy it".
#
# Target: Pages project "sop"  →  https://sop-20i.pages.dev
# Auth:   wrangler OAuth login (highschool.firewood@gmail.com), already configured.
#
# Since Pass 5.0A this one deploy carries three things:
#   1. the Driver app static files      (byte-identical unless YOU changed them)
#   2. the Operator prototype at /operator/
#   3. the /api/* Pages Functions bound to D1 (hsf-shared-data)
set -euo pipefail
cd "$(dirname "$0")"

WRANGLER="npx --yes wrangler@4.121.0"
export CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000000

echo "== 0/6 Release safety: exact, clean, on main =="
# PRODUCTION WAS NOT ON MAIN (10/3). Friday night's fixes went live from a side branch, and the next deploy
# from anywhere else would have silently removed them. A deploy now has to be a commit that is ON origin/main,
# with no modified product file, and the deployment records that exact commit.
git fetch -q origin main || { echo "REFUSING TO DEPLOY: cannot fetch origin/main to check the commit."; exit 1; }
SHA=$(git rev-parse HEAD)
if ! git merge-base --is-ancestor "$SHA" origin/main; then
  if [ "${HSF_DEPLOY_ALLOW_UNMERGED:-}" != "I-UNDERSTAND-THIS-IS-NOT-ON-MAIN" ]; then
    echo "REFUSING TO DEPLOY: $SHA is not on origin/main. Merge it to main, push, and deploy main."
    exit 1
  fi
  echo "WARNING: deploying a commit that is not on origin/main (explicit override)."
fi
# Generated test artifacts and release records are rewritten by every test run; they are not deployed.
DIRTY=$(git status --porcelain --untracked-files=no -- . ':(exclude)tests/browser/artifacts' ':(exclude)release' || true)
if [ -n "$DIRTY" ]; then
  echo "REFUSING TO DEPLOY: tracked files differ from $SHA:"; echo "$DIRTY" | head -20 | sed "s/^/  /"; exit 1
fi
echo "Deploying exactly $SHA (on origin/main, no modified product file) — ok"

# DURABLE AUTH (10/3): the OAuth login expired twice on Friday night. If a Cloudflare API token (Pages Write +
# D1 Edit on this account) is in the macOS Keychain as "hsf-cloudflare-api-token", use it; never print it.
if [ -z "${CLOUDFLARE_API_TOKEN:-}" ] && command -v security >/dev/null 2>&1; then
  if TOKEN_FROM_KEYCHAIN=$(security find-generic-password -s hsf-cloudflare-api-token -w 2>/dev/null); then
    export CLOUDFLARE_API_TOKEN="$TOKEN_FROM_KEYCHAIN"; unset TOKEN_FROM_KEYCHAIN
    echo "Auth: Cloudflare API token from the Keychain (not printed)"
  else
    echo "Auth: wrangler OAuth login (no hsf-cloudflare-api-token in the Keychain)"
  fi
fi

echo "== 1/6 Rebuilding deploy/ from current source =="
# deploy/ is generated and gitignored, so it may legitimately not exist yet.
mkdir -p deploy deploy/operator
cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js manifest.webmanifest business-date-client.js deploy/
# Response headers (5.0H.56). Cloudflare Pages reads _headers from the output root.
cp _headers deploy/
cp driver-shared.mjs driver-sync.mjs event-queue.mjs driver-location.mjs deploy/
# The HSF Driver iPhone app's privacy policy and support page. App Store Connect links to
# https://sop-20i.pages.dev/privacy.html and /support.html, so they ship with every deploy.
cp privacy.html support.html deploy/
# Pages answers ANY missing path with the Driver shell (200), so a missing page would still look
# served. Refuse unless each one is in the upload with its own title.
grep -q '<title>HSF Driver Privacy Policy</title>' deploy/privacy.html || { echo "REFUSING: deploy/privacy.html missing or wrong title"; exit 1; }
grep -q '<title>HSF Driver Support</title>' deploy/support.html || { echo "REFUSING: deploy/support.html missing or wrong title"; exit 1; }
rsync -a --delete assets/ deploy/assets/
rm -f deploy/assets/img/qr-zelle-original.jpeg deploy/assets/img/qr-google-review-original.png
mkdir -p deploy/operator
cp operator/index.html operator/operator.js operator/operator.css operator/manifest.webmanifest operator/sw.js deploy/operator/

echo "== 2/6 Driver sanity checks =="
node --check app.js && node --check pricing.js && node --check sop-data.js && node --check precache-manifest.js && node --check service-worker.js
node tests/pricing.test.js | tail -1

echo "== 3/6 Proving source and deploy payload agree =="
# Refuses to deploy if what is staged differs from what was tested.
node tests/backend/driver-untouched.test.mjs | tail -1

echo "== 3.5/6 Cache-generation gate =="
# 5.0F: the service worker now serves code strictly from ONE cache generation —
# no more per-file background refresh, which is what let a phone end up running
# a new shell against an old app.js and boot to a blank screen. The trade is
# that a code change ONLY reaches phones when the cache version changes, so
# shipping changed driver code without a bump would silently strand every
# installed phone on the old build. Refuse to do that.
CACHE_NOW=$(grep -o "hsf-driver-v[0-9]*" precache-manifest.js | head -1)
LIVE_CACHE_BEFORE=$(curl -s -m 15 https://sop-20i.pages.dev/precache-manifest.js | grep -o "hsf-driver-v[0-9]*" | head -1 || true)
# AGAINST WHAT IS LIVE, NOT AGAINST deploy/ (CR1, 2026-09-21). Step 1 has just
# rebuilt deploy/ from source, and every test run syncs it too, so comparing the
# two could never find a change: this guard passed vacuously and P2R nearly
# shipped new Driver code under the live cache generation. The question is
# whether the Driver code being uploaded differs from the Driver code PHONES HAVE.
DRIVER_CHANGED=0
for f in index.html app.js sop-data.js pricing.js styles.css driver-shared.mjs driver-sync.mjs event-queue.mjs; do
  LIVE_F=$(mktemp)
  # -L: Pages answers /index.html with a 308 to /, and an empty body was read as "cannot
  # read the live file", which demanded a cache bump on a release that changed no Driver
  # code (OCP1). Follow the redirect and compare what phones are actually served.
  if curl -sL -m 15 -H 'Cache-Control: no-cache' "https://sop-20i.pages.dev/$f?cachegate=$RANDOM" -o "$LIVE_F" \
     && [ -s "$LIVE_F" ]; then
    cmp -s "$f" "$LIVE_F" || DRIVER_CHANGED=1
  else
    DRIVER_CHANGED=1   # cannot read the live file: assume it changed, which demands a bump
  fi
  rm -f "$LIVE_F"
done
if [ "$DRIVER_CHANGED" = "1" ] && [ -n "$LIVE_CACHE_BEFORE" ] && [ "$CACHE_NOW" = "$LIVE_CACHE_BEFORE" ]; then
  echo "REFUSING TO DEPLOY: driver code changed but the cache version is still $CACHE_NOW."
  echo "Installed phones would keep serving the old build from cache."
  echo "Bump HSF_CACHE in precache-manifest.js (and the marker in service-worker.js) first."
  exit 1
fi
echo "Cache generation: $CACHE_NOW (live now: ${LIVE_CACHE_BEFORE:-unknown}) — ok"

echo "== 3.55/6 Every service worker the apps register is in the upload, as JavaScript =="
# THE OPERATOR COULD NEVER TURN ON ALERTS (CR1, 2026-09-21). operator.js registers
# /operator/sw.js; this script never copied it, so Pages answered that URL with
# the Driver's index.html (text/html). A browser refuses a worker served as HTML,
# so no phone could ever subscribe, and production held zero subscriptions — the
# P4 screen was honest about the symptom and could not reach the cause. Every
# path passed to serviceWorker.register() must exist in deploy/ and be script.
for SRC in operator/operator.js app.js; do
  for SW in $(grep -o "serviceWorker\.register('[^']*'" "$SRC" | sed "s/.*register('\(.*\)'/\1/"); do
    case "$SW" in /*) REL="${SW#/}" ;; *) REL="$(dirname "$SRC")/$SW"; REL="${REL#./}" ;; esac
    F="deploy/$REL"
    if [ ! -s "$F" ]; then
      echo "REFUSING TO DEPLOY: $SRC registers '$SW' but $F is not in the upload."; exit 1
    fi
    if head -c 200 "$F" | grep -qi "<!doctype\|<html"; then
      echo "REFUSING TO DEPLOY: $F is HTML, not a service worker."; exit 1
    fi
    if ! grep -q "addEventListener" "$F"; then
      echo "REFUSING TO DEPLOY: $F does not look like a service worker (no addEventListener)."; exit 1
    fi
    echo "  $SW → $F — ok"
  done
done

echo "== 3.6/6 Does production have the schema this code needs? =="
# THE CHECK THAT WAS MISSING (5.0H.50).
#
# Migrations 0047 and 0048 shipped two passes ago and were never applied to the
# production database. The code tolerated it — the geometry cache reads are
# wrapped in catch — so nothing crashed, no test failed, and the map quietly
# paid Google for every road route it had already fetched. The only visible
# symptom was a usage meter reading zero, which looks like good news.
#
# A deploy that adds a table and forgets to create it is not a deploy. This asks
# the real database, before uploading anything, and refuses if the answer is no.
# `|| true`: with pipefail set, grep finding nothing (which is the GOOD case —
# no pending migrations) fails the pipeline and would abort the deploy.
#
# AND THE GUARD ITSELF HAS TO HAVE ACTUALLY RUN (5.0H.56 continuation).
#
# The version below this comment asked wrangler, threw away stderr, and treated
# an empty answer as "nothing pending". Those are not the same thing. On the
# 5.0H.56 deploy the command produced no output at all — and the script printed
# "Production schema is up to date", uploaded code that needs a table
# production did not have, and reported success.
#
# A check that cannot fail is not a check. So the raw output is captured once
# and the script refuses unless it can SEE one of wrangler's two real answers.
# Silence is now a refusal, not a pass.
MIGRATION_OUT=$(npx --yes wrangler@4.121.0 d1 migrations list hsf-shared-data --remote 2>&1 || true)
if ! echo "$MIGRATION_OUT" | grep -qiE "Migrations to be applied|No migrations to apply"; then
  echo "REFUSING TO DEPLOY: could not read production's migration state."
  echo ""
  echo "$MIGRATION_OUT" | tail -12 | sed "s/^/  /"
  echo ""
  echo "This is not the same as 'nothing is pending'. Fix the connection or the"
  echo "credentials and run this again — deploying now could put code live"
  echo "against a schema that does not have what it needs."
  exit 1
fi
PENDING=$(echo "$MIGRATION_OUT" | grep -oE "[0-9]{4}_[a-z0-9_]+\.sql" | sort -u || true)
if [ -n "$PENDING" ]; then
  echo "REFUSING TO DEPLOY: production has not run these migrations:"
  echo "$PENDING" | sed "s/^/  /"
  echo ""
  echo "Apply them first, then deploy again:"
  echo "  npx wrangler@4.121.0 d1 migrations apply hsf-shared-data --remote"
  echo ""
  echo "Read each one before you do. A migration is a change to the live"
  echo "database and this script will not make one for you."
  exit 1
fi
echo "Production schema is up to date with migrations/ — ok"

echo "== 4/6 Backend checks =="
node tests/backend/unit.test.mjs | tail -1
node tests/backend/candidate.test.mjs | tail -1
BUILD=$(grep -o "Driver build [0-9.]*" app.js | head -1)
CACHE=$(grep -o "hsf-driver-v[0-9]*" precache-manifest.js | head -1)
# Read the assignment itself — matching the bare words "Operator <n>" picked up
# a comment first and printed an empty build in the deploy log.
OPBUILD=$(grep -o "OPERATOR_BUILD = '[^']*'" operator/operator.js | head -1 | sed "s/.*'\(.*\)'/\1/")
echo "Deploying: $BUILD / cache $CACHE  ·  $OPBUILD  ·  /api/* functions"

echo "== 5/6 Uploading to Cloudflare Pages (project: sop) =="
# No positional directory: wrangler.toml supplies pages_build_output_dir = "deploy",
# and compiles functions/ into the deployment.
# The deployment records the exact commit. --commit-dirty only silences wrangler about regenerated test
# artifacts; step 0 already refused any modified product file.
$WRANGLER pages deploy --project-name=sop --branch=main --commit-hash="$SHA" \
  --commit-message="$(git log -1 --format=%s "$SHA" | cut -c1-200)" --commit-dirty=true

echo "== 6/6 Verifying live site =="
# THE VERIFICATION MUST NOT READ A CACHE (5.0H.64).
#
# On the 5.0H.63 deploy this step printed "Live driver cache : hsf-driver-v32"
# while the live file was actually v33, and then told the reader to expect v33 —
# reporting a stale edge copy as production truth in the same breath as the
# correct expectation. Two faults, and neither was the deploy:
#
#   every read here was a plain GET, so an edge or intermediary cache could
#   answer it with the previous generation; and
#
#   when the wait loop gave up, the script printed whatever it last saw and
#   carried on. A verification that cannot fail is not a verification — the
#   same lesson the migration guard learned in 5.0H.56.
#
# So every read is cache-busted with a unique query and no-cache headers, and a
# generation that never appears is a hard failure.
fetch_fresh() {
  curl -s -m 15 -H 'Cache-Control: no-cache, no-store' -H 'Pragma: no-cache' \
    "$1?deploycheck=$(date +%s)-$RANDOM" || true
}

# WAIT FOR EVERY FILE, NOT JUST THE FIRST ONE (5.0H.65).
#
# The 5.0H.64 fix waited for the cache generation and then read app.js once. The
# alias carried them at slightly different moments, so a good deploy was
# reported as a failure: cache v34 live, app.js still 4.9.8 — and a second later
# app.js was 4.9.9 too. Failing loudly on that was better than the stale-read it
# replaced, but it is still the wrong answer.
#
# So the loop waits for BOTH to be the build being shipped before it decides.
LIVE_CACHE=""
LIVE_BUILD=""
for i in $(seq 1 30); do
  LIVE_CACHE=$(fetch_fresh "https://sop-20i.pages.dev/precache-manifest.js" | grep -o "hsf-driver-v[0-9]*" | head -1)
  LIVE_BUILD=$(fetch_fresh https://sop-20i.pages.dev/app.js | grep -o "Driver build [0-9.]*" | head -1)
  [ "$LIVE_CACHE" = "$CACHE" ] && [ "$LIVE_BUILD" = "$BUILD" ] && break
  sleep 3
done
LIVE_OP=$(fetch_fresh https://sop-20i.pages.dev/operator/operator.js | grep -o "OPERATOR_BUILD = '[^']*'" | tail -1 | sed "s/.*'\(.*\)'/\1/")
LIVE_API=$(fetch_fresh https://sop-20i.pages.dev/api/health)
echo "Live driver build : ${LIVE_BUILD:-unreachable}"
echo "Live driver cache : ${LIVE_CACHE:-unreachable}"
echo "Live operator     : ${LIVE_OP:-unreachable}"
echo "Live API health   : ${LIVE_API:-unreachable}"

# AND IT EITHER PROVES THE LIVE GENERATION OR FAILS.
if [ "$LIVE_CACHE" != "$CACHE" ]; then
  echo ""
  echo "DEPLOY VERIFICATION FAILED: the live cache generation is"
  echo "  '${LIVE_CACHE:-unreadable}' and this build is '$CACHE'."
  echo ""
  echo "The upload may have succeeded and the alias may still be catching up,"
  echo "or the upload may not have carried precache-manifest.js at all. Do NOT"
  echo "report this as deployed. Re-run this script, or read the file yourself:"
  echo "  curl -s -H 'Cache-Control: no-cache' 'https://sop-20i.pages.dev/precache-manifest.js?x=1' | grep hsf-driver-v"
  exit 1
fi
# THE OPERATOR SERVICE WORKER MUST BE SCRIPT ON THE LIVE SITE (CR1).
LIVE_SW_TYPE=$(curl -s -m 15 -o /dev/null -w "%{content_type}" -H 'Cache-Control: no-cache' \
  "https://sop-20i.pages.dev/operator/sw.js?deploycheck=$RANDOM" || true)
LIVE_SW_BODY=$(fetch_fresh https://sop-20i.pages.dev/operator/sw.js)
echo "Live operator sw  : ${LIVE_SW_TYPE:-unreachable}"
if ! echo "$LIVE_SW_TYPE" | grep -qi "javascript" || ! echo "$LIVE_SW_BODY" | grep -q "addEventListener('push'"; then
  echo ""
  echo "DEPLOY VERIFICATION FAILED: /operator/sw.js is '${LIVE_SW_TYPE:-unreadable}', not the"
  echo "Operator service worker. Operator phones cannot register for alerts."
  exit 1
fi
if [ -n "$BUILD" ] && [ "$LIVE_BUILD" != "$BUILD" ]; then
  echo ""
  echo "DEPLOY VERIFICATION FAILED: live driver build is '${LIVE_BUILD:-unreadable}',"
  echo "this build is '$BUILD'. Not reporting a deploy that cannot be seen."
  exit 1
fi
mkdir -p "$HOME/.hsf"
printf '%s\t%s\t%s\t%s\t%s\n' "$(date -u +%FT%TZ)" "$SHA" "$BUILD" "$CACHE" "$OPBUILD" >> "$HOME/.hsf/deploys.tsv"
echo "Recorded in ~/.hsf/deploys.tsv: $SHA"
echo ""
echo "Done. Phones pick up the Driver app on their next launch with signal."
echo "Verify on any phone: Settings → About should show: $BUILD / cache $CACHE"
echo "Operator app: https://sop-20i.pages.dev/operator/"
