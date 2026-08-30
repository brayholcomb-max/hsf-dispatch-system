#!/usr/bin/env bash
# HSF off-site backup: export D1, put it in a private R2 bucket, prune old ones.
#
# NOT YET LIVE. R2 is not enabled on the Cloudflare account — `wrangler r2
# bucket list` answers "Please enable R2 through the Cloudflare Dashboard".
# Enabling it is one dashboard action and, at HSF's size, costs nothing:
# 34 retained backups is 0.083 GB against a 10 GB free tier, ~31 writes a month
# against a million, and R2 egress is free.
#
# Once R2 is on:
#     npx wrangler r2 bucket create hsf-backups
#     bash scripts/backup-to-r2.sh
#
# Then schedule it — cron on this laptop is fine to begin with:
#     0 2 * * *  cd ~/Desktop/hsf-driver-tool && bash scripts/backup-to-r2.sh
#
# RETENTION, chosen to be the simplest thing that actually protects HSF:
#   daily/    14 kept   covers "somebody broke it last week"
#   weekly/    8 kept   covers a quarter
#   monthly/  12 kept   covers a year, and a season is a year in this business
# D1 Time Travel already covers the last 30 days, so these exist for the
# window Time Travel does not reach, and for the day Cloudflare itself is the
# problem.

set -euo pipefail

DB="${HSF_DB_NAME:-hsf-shared-data}"
BUCKET="${HSF_BACKUP_BUCKET:-hsf-backups}"
STAMP="$(date -u +%Y-%m-%d)"
DOW="$(date -u +%u)"      # 7 = Sunday
DOM="$(date -u +%d)"
TMP="$(mktemp -d)"
FILE="$TMP/hsf-$STAMP.sql"

cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

echo "== exporting $DB =="
npx wrangler d1 export "$DB" --remote --output "$FILE"

# A truncated export restores into a database that is quietly missing rows,
# which is worse than no backup because it looks like one.
SIZE=$(wc -c < "$FILE" | tr -d ' ')
if [ "$SIZE" -lt 100000 ]; then
  echo "!! export is only ${SIZE} bytes — refusing to upload a suspect backup" >&2
  exit 1
fi
if ! tail -c 4000 "$FILE" | grep -qiE 'INSERT INTO|COMMIT|CREATE TABLE'; then
  echo "!! export does not end like a complete SQL dump — refusing to upload" >&2
  exit 1
fi
echo "   ${SIZE} bytes, looks complete"

put() {
  echo "== uploading $1 =="
  npx wrangler r2 object put "$BUCKET/$1" --file "$FILE" --remote
}

put "daily/hsf-$STAMP.sql"
[ "$DOW" = "7" ]  && put "weekly/hsf-$STAMP.sql"
[ "$DOM" = "01" ] && put "monthly/hsf-$STAMP.sql"

echo "== pruning =="
prune() {                      # $1 = prefix, $2 = how many to keep
  npx wrangler r2 object list "$BUCKET" --prefix "$1/" --remote 2>/dev/null \
    | grep -oE "$1/hsf-[0-9-]+\.sql" | sort -u | sort -r | tail -n +"$(( $2 + 1 ))" \
    | while read -r key; do
        echo "   removing $key"
        npx wrangler r2 object delete "$BUCKET/$key" --remote || true
      done
}
prune daily 14
prune weekly 8
prune monthly 12

echo "== done =="
echo "Restore with:  npx wrangler r2 object get $BUCKET/daily/hsf-$STAMP.sql --file restore.sql --remote"
echo "               sqlite3 check.db < restore.sql"
