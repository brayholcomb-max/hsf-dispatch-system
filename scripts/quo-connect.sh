#!/bin/bash
# CONNECT QUO TO THE OPERATOR APP (quo-send-1). The OWNER runs this, once, on his own Mac.
#
#   bash scripts/quo-connect.sh +1XXXXXXXXXX
#
# The argument is the HSF Quo inbox in E.164 (the number customers text). The script:
#   1. asks for the Quo API key (Quo: Settings, API, Generate API key). It is typed or pasted, never shown,
#      never written to a file, and goes straight to Cloudflare as the Pages secret QUO_API_KEY.
#   2. sets QUO_FROM_NUMBER (the inbox HSF sends from) the same way.
#   3. asks Quo to send replies and delivery results to https://sop-20i.pages.dev/api/quo/webhook and stores the
#      signing key Quo returns as the Pages secret QUO_WEBHOOK_SECRET, again without showing it.
# Nothing here prints, logs or saves the key. Cloudflare applies new secrets to the NEXT deployment: when this
# finishes, the app needs one redeploy of the production commit before it says "Sends from ...".
set -euo pipefail

FROM="${1:-}"
PROJECT="sop"
HOOK_URL="https://sop-20i.pages.dev/api/quo/webhook"
[[ "$FROM" =~ ^\+1[2-9][0-9]{9}$ ]] || { echo "Give the HSF Quo number like +14045551234"; exit 2; }
command -v npx >/dev/null || { echo "npx is missing (install Node.js)"; exit 2; }
command -v curl >/dev/null || { echo "curl is missing"; exit 2; }
command -v node >/dev/null || { echo "node is missing"; exit 2; }

printf 'Paste the Quo API key (it will not show), then press Return: '
IFS= read -rs QUO_KEY; echo
[ -n "$QUO_KEY" ] || { echo "No key given. Nothing changed."; exit 1; }

# Check the key works before storing anything: list the workspace's numbers and find the inbox.
NUMS=$(curl -sS -m 20 -H @<(printf 'Authorization: %s\n' "$QUO_KEY") https://api.quo.com/v1/phone-numbers) || { echo "Could not reach Quo."; exit 1; }
FOUND=$(printf '%s' "$NUMS" | FROM="$FROM" node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const n=(j.data||[]).find(x=>x.number===process.env.FROM);console.log(n?"yes":(j.data?"no":"bad"))}catch{console.log("bad")}})')
case "$FOUND" in
  yes) echo "Quo accepted the key and has $FROM." ;;
  no)  echo "Quo accepted the key, but $FROM is not one of this workspace's numbers. Nothing changed."; exit 1 ;;
  *)   echo "Quo did not accept that key. Nothing changed."; exit 1 ;;
esac

printf '%s' "$QUO_KEY" | npx --yes wrangler@4.121.0 pages secret put QUO_API_KEY --project-name="$PROJECT" >/dev/null
echo "QUO_API_KEY stored in Cloudflare."
printf '%s' "$FROM" | npx --yes wrangler@4.121.0 pages secret put QUO_FROM_NUMBER --project-name="$PROJECT" >/dev/null
echo "QUO_FROM_NUMBER stored ($FROM)."

BODY=$(HOOK_URL="$HOOK_URL" node -e 'console.log(JSON.stringify({url:process.env.HOOK_URL,label:"HSF-Operator",events:["message.received","message.delivered","message.failed","message.undelivered"]}))')
CREATED=$(curl -sS -m 20 -X POST https://api.quo.com/webhooks -H @<(printf 'Authorization: %s\n' "$QUO_KEY") \
  -H 'Content-Type: application/json' -H 'Quo-Api-Version: 2026-03-30' -d "$BODY") || { echo "Could not reach Quo to set up replies."; exit 1; }
unset QUO_KEY
SIGNING=$(printf '%s' "$CREATED" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);const k=(j.data&&j.data.key)||j.key||"";process.stdout.write(k)}catch{}})')
if [ -z "$SIGNING" ]; then
  echo "Quo did not create the replies webhook. Sending works after the redeploy; replies do not yet. Quo said:"
  printf '%s' "$CREATED" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);console.log(j.message||j.title||"(no message)")}catch{console.log("(unreadable answer)")}})'
  exit 1
fi
printf '%s' "$SIGNING" | npx --yes wrangler@4.121.0 pages secret put QUO_WEBHOOK_SECRET --project-name="$PROJECT" >/dev/null
unset SIGNING
echo "QUO_WEBHOOK_SECRET stored. Quo will send replies to $HOOK_URL."
echo
echo "Done. Tell Claude \"Quo is connected\" so the production commit is redeployed and the secrets take effect."
