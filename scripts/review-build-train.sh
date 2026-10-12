#!/bin/bash
# OWNER REVIEW TRAIN BUILD (branch owner-review-train-1, -2 or -3, or operator-release-b-N, ONLY). Builds deploy/ for a Pages PREVIEW of "sop"
# (branch alias owner-review) and stamps it with a build marker. It DEPLOYS NOTHING and talks to no
# Cloudflare account. Same shape as review-world-1's scripts/review-build-deploy.sh.
#
#   bash scripts/review-build-train.sh     # then run the deploy command it prints
#
# 1. refuses unless HEAD is a clean commit on owner-review-train-N (1, 2 or 3) or operator-release-b-N that is on origin/<branch>
# 2. refuses unless wrangler.toml's [env.preview] binds the review D1 and the review R2 (never production)
# 3. rebuilds deploy/ exactly as deploy-to-cloudflare.sh step 1 does, plus the Driver sanity checks
# 4. writes deploy/operator/build-info.json (commit, branch, labels, preview D1/R2 names; no secret)
#
# Production is never built from here: deploy-to-cloudflare.sh refuses any commit not on origin/main.
set -euo pipefail
cd "$(dirname "$0")/.."

BRANCH=$(git rev-parse --abbrev-ref HEAD)
SHA=$(git rev-parse HEAD)
case "$BRANCH" in owner-review-train-1|owner-review-train-2|owner-review-train-3|operator-release-b-*) ;; *) echo "REFUSING: this builds the owner review train and the Operator release B candidate only (branch is $BRANCH)."; exit 1;; esac
DIRTY=$(git status --porcelain --untracked-files=no -- . ':(exclude)tests/browser/artifacts' ':(exclude)release' || true)
[ -z "$DIRTY" ] || { echo "REFUSING: tracked files differ from $SHA:"; echo "$DIRTY" | head -20 | sed 's/^/  /'; exit 1; }
git fetch -q origin "$BRANCH" || { echo "REFUSING: cannot fetch origin/$BRANCH"; exit 1; }
git merge-base --is-ancestor "$SHA" "origin/$BRANCH" || { echo "REFUSING: $SHA is not pushed to origin/$BRANCH."; exit 1; }
PREVIEW_D1=$(awk '/^\[\[env\.preview\.d1_databases\]\]/{f=1;next} /^\[/{f=0} f&&/database_name/{gsub(/.*= *"|".*/,"");print;exit}' wrangler.toml)
PREVIEW_R2=$(awk '/^\[\[env\.preview\.r2_buckets\]\]/{f=1;next} /^\[/{f=0} f&&/bucket_name/{gsub(/.*= *"|".*/,"");print;exit}' wrangler.toml)
[ "$PREVIEW_D1" = "hsf-review-train" ] || { echo "REFUSING: [env.preview] D1 is '$PREVIEW_D1', expected hsf-review-train."; exit 1; }
[ "$PREVIEW_R2" = "hsf-photos-review" ] || { echo "REFUSING: [env.preview] R2 is '$PREVIEW_R2', expected hsf-photos-review."; exit 1; }

echo "== 1/3 Rebuilding deploy/ from current source (deploy-to-cloudflare.sh step 1) =="
mkdir -p deploy deploy/operator
cp index.html styles.css pricing.js app.js sop-data.js precache-manifest.js service-worker.js manifest.webmanifest business-date-client.js deploy/
cp _headers deploy/
cp driver-shared.mjs driver-sync.mjs event-queue.mjs driver-location.mjs deploy/
rsync -a --delete assets/ deploy/assets/
rm -f deploy/assets/img/qr-zelle-original.jpeg deploy/assets/img/qr-google-review-original.png
mkdir -p deploy/operator
cp operator/index.html operator/operator.js operator/operator.css operator/manifest.webmanifest operator/sw.js deploy/operator/

echo "== 2/3 Driver sanity checks (deploy-to-cloudflare.sh steps 2 + 3) =="
node --check app.js && node --check pricing.js && node --check sop-data.js && node --check precache-manifest.js && node --check service-worker.js
node tests/pricing.test.js | tail -1
node tests/backend/driver-untouched.test.mjs | tail -1

echo "== 3/3 Build marker: deploy/operator/build-info.json =="
OPERATOR_BUILD=$(grep -o "OPERATOR_BUILD = '[^']*'" operator/operator.js | head -1 | sed "s/OPERATOR_BUILD = '\(.*\)'/\1/")
DRIVER_BUILD=$(grep -o "APP_BUILD = '[^']*'" app.js | head -1 | sed "s/APP_BUILD = '\(.*\)'/\1/")
CACHE=$(grep -o "hsf-driver-v[0-9]*" precache-manifest.js | head -1)
MIGRATIONS=$(ls migrations/*.sql | sort | tail -1 | xargs basename)
node -e '
const [sha, branch, op, drv, cache, mig, d1, r2] = process.argv.slice(1);
const out = { purpose: "REVIEW WORLD PREVIEW - fake data only - not production", branch, commit: sha,
  commit_short: sha.slice(0, 7), built_at: new Date().toISOString(), operator_build: op, driver_build: drv,
  driver_cache: cache, latest_migration: mig, preview_d1: d1, preview_r2: r2 };
require("fs").writeFileSync("deploy/operator/build-info.json", JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 2));
' "$SHA" "$BRANCH" "$OPERATOR_BUILD" "$DRIVER_BUILD" "$CACHE" "$MIGRATIONS" "$PREVIEW_D1" "$PREVIEW_R2"

echo ""
echo "deploy/ is ready for $SHA. NOTHING WAS DEPLOYED. The coordinator runs (Pages preview, never main):"
echo "  CI=true npx --yes wrangler@4.147.0 pages deploy --project-name=sop --branch=owner-review --commit-hash=$SHA"
