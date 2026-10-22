#!/bin/bash
# Connect the automatic Google review feed (review-feed-1). Run it yourself, once, from anywhere:
#
#   bash scripts/connect-google-reviews.sh
#
# It asks for three values with hidden typing (read -s) and stores each as a Cloudflare secret in two places:
#   - the Pages project "sop"          (the Operator's "Check reviews now" and the Help status line)
#   - the notifier Worker hsf-notifier (the 15-minute automatic check)
# The values never appear on screen, in shell history, in a command line or in any file: they live only in this
# script's memory and are handed to wrangler on standard input (printf is a shell builtin, so no process ever
# carries them as an argument). It does nothing else: no deploy, no database, no other secret.
#
# Before running: wrangler must be logged in as highschool.firewood@gmail.com (npx wrangler login), and you need the
# OAuth client ID, client secret and refresh token from docs/ops/GOOGLE_REVIEWS_FEED.md.
set -euo pipefail
cd "$(dirname "$0")/.."

WRANGLER="npx --yes wrangler@4.121.0"
PAGES_PROJECT="sop"
NOTIFIER_CONFIG="workers/notifier/wrangler.toml"

set +o history 2>/dev/null || true
trap 'unset GBP_CLIENT_ID GBP_CLIENT_SECRET GBP_REFRESH_TOKEN' EXIT

read -r -s -p "Google OAuth client ID: " GBP_CLIENT_ID; echo
read -r -s -p "Google OAuth client secret: " GBP_CLIENT_SECRET; echo
read -r -s -p "Refresh token (from OAuth Playground): " GBP_REFRESH_TOKEN; echo

for name in GBP_CLIENT_ID GBP_CLIENT_SECRET GBP_REFRESH_TOKEN; do
  if [ -z "${!name// /}" ]; then echo "Nothing was typed for $name. Nothing was stored." >&2; exit 1; fi
done

put() {
  local name="$1"
  local value="${!name}"
  echo "Storing $name for the Pages project $PAGES_PROJECT..."
  printf '%s' "$value" | $WRANGLER pages secret put "$name" --project-name "$PAGES_PROJECT" >/dev/null
  echo "Storing $name for the notifier Worker..."
  printf '%s' "$value" | $WRANGLER secret put "$name" --config "$NOTIFIER_CONFIG" >/dev/null
}

put GBP_CLIENT_ID
put GBP_CLIENT_SECRET
put GBP_REFRESH_TOKEN

echo "Done. Three secrets stored in both places. The Operator shows it in Help > Google reviews"
echo "(it says connected once the release with the review feed is live)."
