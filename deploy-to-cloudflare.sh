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

echo "== 1/6 Rebuilding deploy/ from current source =="
cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js manifest.webmanifest deploy/
cp driver-shared.mjs driver-sync.mjs event-queue.mjs deploy/
rsync -a --delete assets/ deploy/assets/
rm -f deploy/assets/img/qr-zelle-original.jpeg deploy/assets/img/qr-google-review-original.png
mkdir -p deploy/operator
cp operator/index.html operator/operator.js operator/operator.css operator/manifest.webmanifest deploy/operator/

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
DRIVER_CHANGED=0
for f in index.html app.js sop-data.js pricing.js styles.css driver-shared.mjs driver-sync.mjs event-queue.mjs; do
  if ! cmp -s "$f" "deploy/$f" 2>/dev/null; then DRIVER_CHANGED=1; fi
done
if [ "$DRIVER_CHANGED" = "1" ] && [ -n "$LIVE_CACHE_BEFORE" ] && [ "$CACHE_NOW" = "$LIVE_CACHE_BEFORE" ]; then
  echo "REFUSING TO DEPLOY: driver code changed but the cache version is still $CACHE_NOW."
  echo "Installed phones would keep serving the old build from cache."
  echo "Bump HSF_CACHE in precache-manifest.js (and the marker in service-worker.js) first."
  exit 1
fi
echo "Cache generation: $CACHE_NOW (live now: ${LIVE_CACHE_BEFORE:-unknown}) — ok"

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
CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000000 \
  $WRANGLER pages deploy --project-name=sop --branch=main --commit-dirty=true

echo "== 6/6 Verifying live site =="
# The alias can serve the PREVIOUS deployment for a short window after upload,
# which once produced a verification that looked like a missing endpoint and a
# stale build. Wait for the alias to actually carry this build before reading.
for i in $(seq 1 20); do
  SEEN=$(curl -s -m 15 "https://sop-20i.pages.dev/precache-manifest.js" | grep -o "hsf-driver-v[0-9]*" | head -1 || true)
  [ "$SEEN" = "$CACHE" ] && break
  sleep 3
done
LIVE_CACHE=$(curl -s -m 15 https://sop-20i.pages.dev/precache-manifest.js | grep -o "hsf-driver-v[0-9]*" | head -1 || true)
LIVE_BUILD=$(curl -s -m 15 https://sop-20i.pages.dev/app.js | grep -o "Driver build [0-9.]*" | head -1 || true)
LIVE_OP=$(curl -s -m 15 https://sop-20i.pages.dev/operator/operator.js | grep -o "OPERATOR_BUILD = '[^']*'" | tail -1 | sed "s/.*'\(.*\)'/\1/" || true)
LIVE_API=$(curl -s -m 15 https://sop-20i.pages.dev/api/health || true)
echo "Live driver build : ${LIVE_BUILD:-unreachable}"
echo "Live driver cache : ${LIVE_CACHE:-unreachable}"
echo "Live operator     : ${LIVE_OP:-unreachable}"
echo "Live API health   : ${LIVE_API:-unreachable}"
echo ""
echo "Done. Phones pick up the Driver app on their next launch with signal."
echo "Verify on any phone: Settings → About should show: $BUILD / cache $CACHE"
echo "Operator app: https://sop-20i.pages.dev/operator/"
