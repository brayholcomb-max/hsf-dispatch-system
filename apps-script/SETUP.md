# One Google setup, for all three sheets

**About fifteen minutes, once.** After this, orders from the website and the
backup form arrive in Operator by themselves, and the Reviewed Customers sheet
keeps itself in sync so you can thank people who review you.

Everything on the Cloudflare side is already live and tested. This is the only
part that needs your Google account.

---

## Step 0 — you already have a bridge secret. Do not make a new one.

One was generated and stored in Cloudflare during the last release. Check your
copy is there:

```bash
cat ~/Desktop/HSF_BRIDGE_SECRET.txt
```

**If that prints a long random string, you are set** — you will paste that same
value into the script at **step 2**. Keep it on your screen; do not send it to
anyone, and do not paste it into a spreadsheet cell.

Confirm the live side agrees:

```bash
curl -s https://sop-20i.pages.dev/api/intake/bridge
```

Look for `"configured": true`.

> **Only if the file is missing, or that says `"configured": false`**, make a new
> one and put it in both places:
> ```bash
> openssl rand -base64 32 | tee ~/Desktop/HSF_BRIDGE_SECRET.txt
> cd ~/Desktop/hsf-driver-tool && npx wrangler pages secret put HSF_BRIDGE_SECRET --project-name=sop
> ```
> Then redeploy once so the new secret binds:
> ```bash
> cd ~/Desktop/hsf-driver-tool && ./deploy-to-cloudflare.sh
> ```

## Step 1 — create the project

1. Go to **https://script.google.com** → **New project**.
2. Name it **HSF Operations Bridge**.
3. Delete the sample code in `Code.gs`.
4. Paste the whole of `apps-script/Code.gs` from this project.
5. Gear icon (**Project Settings**) → tick **Show "appsscript.json"**.
6. Open `appsscript.json` and replace it with the copy from `apps-script/`.
7. Save.

> **Not the mirror.** The optional operations-backup sheet lives in its own
> project, on purpose — it writes cells, which needs read-**write** access to
> your Google Sheets, and bundling it here would drag this project's
> authorization up with it. See `apps-script/optional-mirror/README.md` when you
> want it. You do not need it to receive orders.

## Step 2 — store the secret in the script

1. In `Code.gs`, find `setUpSecret()`.
2. Replace `PASTE_THE_BRIDGE_SECRET_HERE` with the value from step 0.
3. **Run** → `setUpSecret`.
4. Google asks you to authorize. The screen will name three things, and they
   are the three in `appsscript.json`:
   * **See your Google Spreadsheets** — `spreadsheets.readonly`. Read only.
     There is no write scope here, which is why this project cannot change a
     row even if it wanted to.
   * **Connect to an external service** — `script.external_request`. This is
     how it posts rows to HSF.
   * **Manage its own triggers** — `script.scriptapp`. This is the one-minute
     timer in step 4.

   If Google asks for anything else, stop and tell me — it would mean the
   manifest was not the one from `apps-script/`.
5. **Delete the secret from the function body and save again.** It now lives in
   Script Properties, which is where it belongs.

## Step 3 — press Run

Make sure the function box at the top says **`setUpHsfBridge`** (it is the first
function in the file, so it is already selected), and press **Run**.

That one function is the whole of the rest of the setup. It checks the secret
against the live site, checks it can actually read all three sheets by name, and
only then installs the one-minute timer. The log ends with either **READY** or a
plain sentence saying what is wrong.

**It refuses to install the timer if the secret is wrong**, on purpose: a poller
with a bad credential fails silently once a minute forever, and that is the kind
of thing nobody discovers until a Saturday.

If it reports a problem, fix that one thing and press Run again. It is safe to
run as many times as you like — it removes any old timer before adding one, so
you cannot end up with two.

### The one-time history line

The first time it polls a sheet, **everything already in that sheet is treated
as history** and is not imported.

This matters because both sheets are years old. "Old Order to Check" goes back
to May. Without the line, switching intake on files every finished order from
the spring as if it were new work waiting to be arranged — which is exactly what
happened the first time, and it put 249 of them in the queue.

Only rows that arrive *after* setup become orders. Nothing is deleted or
altered: the history is still in the sheet, where it has always been, and this
script cannot write to it.

### Orders that arrive twice

A single customer order lands in **both** sheets — the website feed and the
backup form. HSF collapses them into **one delivery**, matching on who the
customer is and what they ordered, whichever sheet arrives first.

One person ordering to **two different addresses** on the same day is still two
deliveries. That is a real second load, and it is deliberately not merged.
`tests/backend/twice-submitted.test.mjs` holds this behaviour in place.

> **What the review poller sends, since 5.0H.3.** Each run reads the whole
> Reviewed Customers sheet and sends it as one logical POLL, even though it
> travels in fifty-row chunks. Every chunk carries the same `poll_id` and the
> same MANIFEST — one `name|date` line per row for the entire sheet — which is
> what lets HSF notice two rows for the same reviewer when they land in
> different chunks. Before this, a duplicate split across chunks was never
> spotted and the second row quietly overwrote the first person's record.
>
> Three consequences worth knowing:
>
> * **A failed run is not a successful one.** If any chunk fails, the script
>   stops before the final one, no heartbeat is written, and Operator shows the
>   source as stale. It does not report a partial read as a success.
> * **An empty sheet is fine.** A header-only sheet still records a completed
>   poll, so a new season does not look like a broken sync.
> * **Nothing is silently dropped.** If the sheet ever grows past what one run
>   can carry, the overflow is reported and the source is marked unhealthy in
>   Operator, rather than the oldest rows just ceasing to sync.

> **Why a timer rather than "on form submit"?** Google's own documentation says
> installable triggers do not fire for rows written by scripts or the Sheets
> API — which is exactly how your website writes an order. A trigger-based
> bridge would work when you typed a row by hand and silently miss every real
> customer order.

## About reviewer identity — what the sheet does not have

The Reviewed Customers sheet has **no Review ID and no Review link column**.
Nothing on it is immutable: the reviewer's name, the confirmed date, the phone
and the related customer are all typed by hand and all get corrected.

That is why HSF refuses to guess. Two Google accounts can share a display name,
so "same name, different date" is equally consistent with one person fixing a
typo and two different people — and merging them moves a match, a thank-you and
a $5 driver bonus onto the wrong person. When the evidence is ambiguous, both
reviewers are kept separate, **uncredited, unpaid and unthanked**, and the
Operator is asked.

**If you add a column called `Review ID` or `Review link`** and paste Google's
own review identifier or permalink into it, HSF picks it up automatically and
most of those questions stop being asked — identity becomes a fact rather than
an inference. Nothing else needs changing; the column is already mapped.

**Exactly what counts as an identity** (5.0H.7, matching the validator in
`functions/_lib/review-lineage.mjs`):

* **A bare Review ID**: 16–128 characters, only letters, digits, `-` `_` `=`,
  no spaces. That is the shape of Google's own review identifiers.
* **A full Google review permalink**: an `http(s)` URL whose host is
  `google.com` or a subdomain of it, carrying the review token either in the
  path after `/review/` or `/reviews/`, or as a `?review=` / `?reviewId=`
  query parameter (token: 8+ id-characters). Tracking parameters are ignored —
  the token is the identity, not the URL string.
* **NOT accepted**: `maps.app.goo.gl` and other short share links. A short
  link hides the review token behind a redirect, and HSF will not follow
  redirects to guess identity. Paste the full link (open the short link in a
  browser and copy the address bar), or paste the Review ID itself.

When a cell holds anything else, the row still imports and the cell is kept
for you to read — it just identifies nobody, so same-name questions still come
to you to decide.

Two things about that column, since 5.0H.6:

* **It has to hold the real thing.** An id is used only when it is shaped like
  Google's review identifiers (a long run of letters, digits, `-` `_`), and a
  link only when it is a parseable Google review permalink. "same as above" or
  a stray URL is kept for you to read but identifies nobody — so a typo cannot
  merge two strangers.
* **One review, one row.** If two rows anywhere in the sheet carry the same
  review id or link, both stop and ask you — a review cannot be two rows, and
  HSF will not guess which row wins. The same rule binds you in Operator: it
  will refuse to merge two rows whose ids differ, however sure you are.

**If a header gets renamed**, the poller now stops loudly instead of going
quietly blind: the run fails, no heartbeat is written, and Operator shows the
source as stale until the header is fixed. Before 5.0H.6 a renamed reviewer
column silently emptied the duplicate manifest while every light stayed green.

**Where you get asked.** Since 5.0H.5 the ambiguous rows are a decision list
rather than a silent hold. Both reviewers stay on file with their own lineage —
neither is overwritten — and Operator asks you to say which is which. You have
to give a reason ("she texted from that number to confirm"); a bare tap is not
evidence and is refused. Once you answer, **the answer sticks**: the one-minute
poller reads your decision and stops re-opening the question, which is the
difference between being asked once and being asked every minute.

## Step 5 — the operations backup sheet (optional, and a separate project)

Skip this on setup day. It is a convenience view, not the backup of record, and
it is not needed for a single order to arrive.

When you do want it, follow `apps-script/optional-mirror/README.md`. It is a
**second** Apps Script project because it creates and writes a spreadsheet,
which needs read-write access — a bigger permission than the intake bridge has
or should have.

Tabs: ACTIVE ORDERS, COMPLETED ORDERS, MONEY / REVENUE, REVIEWS / THANK-YOUS,
SYNC STATUS. Nothing is ever read back from it, and HSF stays the operational
truth. The same data is already in Operator → **MORE** → **Data & export**.

## Step 6 — check it worked

Operator → **MORE** → **Order sources**. Within a couple of minutes all three
should read **HEALTHY** with a "last heard from" time.

Or from a terminal:

```bash
curl -s https://sop-20i.pages.dev/api/intake/bridge
```

Every source should have a `last_poll_at` **and** a `last_success_at`, and both
should move each time you run it. A timestamp that never changes means the timer
is not firing, which is a different problem from a sheet that cannot be read —
the two used to look identical and now do not.

---

## What this script will never do

The **HSF Operations Bridge** project — the one you just set up:

* change a row
* delete a row
* sort or reorder a sheet

It only reads, and it holds no scope that would let it do otherwise. Your sheets
stay exactly as they are, and they remain the raw record if everything else
breaks.

(The optional mirror in the *other* project does write — to a new sheet it
creates itself. It never touches your order or review sheets.)

## If it stops

The orders are **not lost** — they are in the sheet, which is the whole point of
keeping the sheets. Operator shows the source as **STALLED**, and
**SYNC SOURCES NOW** brings them in meanwhile.

A stalled *review* sheet is not urgent and is deliberately marked low priority.
It never blocks a Saturday.

## Useful functions

| Function | What it does |
|---|---|
| `setUpHsfBridge` | **The only one you need.** Checks the secret, checks all three sheets are readable, installs the timer. Safe to re-run. |
| `pollAllSources` | One pass over all three sheets. Run manually to test. |
| `testConnection` | Checks both HSF endpoints. Sends no data. |
| `installTrigger` | The one-minute timer, on its own. |
| `resendEverything` | Forgets its position; next run re-sends every order row. **This also clears the history line**, so it will re-import the whole sheet. |
| `setUpSecret` | Stores the bridge secret. Run once, then blank it out. |

`createBackupSheet` and `installMirrorTrigger` are **not** in this project. They
live in the optional mirror — see `apps-script/optional-mirror/README.md`.
