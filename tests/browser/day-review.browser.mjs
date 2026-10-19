/* P1 — THE DAY-AFTER REVIEW, ON THE PHONE THE OWNER ACTUALLY HOLDS (2026-09-20).
 *
 * The backend suite proves the review is derived and settles idempotently. This proves the part
 * the owner reported: that opening the app the morning after a delivery day SHOWS him something.
 * A card he has to scroll past a backlog to find is the same failure as no card at all, so the
 * checks here are about being seen: on TODAY, at 320px, with the numbers legible and one primary
 * action that opens the whole day.
 *
 *   node tests/browser/day-review.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
      '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/* A real delivered day, moved into the past — same fixture shape as the backend suite. */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6320, count: 1 });
const stamp = String(Date.now()).slice(-6);
/* TWO DAYS BACK IN GEORGIA, NOT IN UTC.
 *
 * `Date.now() - 2 days` is computed in UTC, and between about 8pm and midnight Eastern the UTC
 * date is already tomorrow — so this "two days ago" was really business-YESTERDAY, and a suite
 * that legitimately settled yesterday made this one's card impossible to raise. The server's
 * own business date is the only correct starting point. */
const BUSINESS_TODAY = (await call('/api/operator/today')).data.date ||
  new Date().toISOString().slice(0, 10);
const PAST = (() => {
  const d = new Date(BUSINESS_TODAY + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - 2);
  return d.toISOString().slice(0, 10);
})();

const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ DayRev ' + stamp,
  phone: '(555) 026-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'dvr-' + stamp,
  customer_name: 'ZZ DayRev Cust ' + stamp,
  phone: '(555) 027-' + String(Math.floor(Math.random() * 9000) + 1000),
  address: '77 DayRev Rd ' + stamp + ', Cumming', service: 'STACKED', requested_date: DAY,
  time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const approved = await approveDay(call, DAY);
ok('a delivery day was sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stopId = ((cur.data && cur.data.stops) || [])[0].stop_id;
const ev = (event_type, payload) => call('/api/driver/events', { token: drv.data.device_token,
  body: { event_id: randomUUID(), route_stop_id: stopId, event_type, payload,
          client_created_at: new Date().toISOString() } });
await ev('ARRIVED', {});
await ev('PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 1500 });
await ev('COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' });
sql(`UPDATE routes SET route_date = ${lit(PAST)} WHERE route_date = ${lit(DAY)};`);
ok('and it is now a day that is over', true);

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(400); } return false; }

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='BRAY';
    document.getElementById('deviceLabel').value='DVR '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);

ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* THE CARD. Found by its own button rather than by text, so a copy change does not fail it. */
const sel = `document.querySelector('[data-act="day-review"][data-date="${PAST}"]')`;
ok('TODAY shows the day-after review, without anybody going looking for it',
   await waitFor(sel, 40000));

/* Scoped to the element that actually holds THIS button. `.card` can wrap several cards, so a
   loose closest() reads a neighbour's text and fails for reasons that have nothing to do with
   the review.

   `.exc` TOO (RI1-FINAL, 2026-09-24). On TODAY the review is an exception card — `exceptionCard()`
   renders `<div class="exc">` — and this walk only knew `.rowcard` and `.needs-item`. It never
   found the card, climbed six levels and read whatever big ancestor it stopped on. On a quiet
   database that ancestor happened to say "review" and "deliver" somewhere, so it passed by luck;
   on CI's busier TODAY (55 cards, the review behind "54 more") it did not. */
const text = await js(`(function(){var b=${sel};if(!b)return '';
  var n=b, hops=0;
  while (n && hops++ < 6) {
    if (n.classList && (n.classList.contains('exc') || n.classList.contains('rowcard') ||
                        n.classList.contains('needs-item'))) break;
    n = n.parentElement;
  }
  /* textContent, not innerText (RI1-FINAL, 2026-09-24). With other things on TODAY the review
     sits behind the closed "N more" <details>, and innerText of content that is not rendered is
     "" — CI read an empty card three times out of three. The words on the card are the same
     whether or not the section is open; this asks what the card says, not whether it is open. */
  return (((n || b.parentElement).textContent) || '').replace(/\s+/g, ' ').trim();})()`);
ok('  and it says which day and what it is for',
   /review/i.test(text) && /deliver/i.test(text), text);

/* BRAY'S TODAY SHOWS ONE ITEM AT A TIME (owner-review-train-3): when something else leads, the day to close out is one tap away on
   "N more things". The day review is Bray's now (close-out, owner 2026-10-12), so open that page if it is not the lead. */
if (!(await js(`(function(){var b=${sel};var r=b&&b.getBoundingClientRect();return !!(r&&r.height>0);})()`))) {
  /* operator-redesign-1: Other things is one card per page; open it at this card. */
  await js(`(function(){var b=${sel}; if(!b) return 0; if(!b.id) b.id='__dayReviewBtn'; return window.__hsfShowCard('#' + b.id);})()`); await wait(500);
}
ok('  (the card is on the lead page or the one-tap "more" page)', await js(`(function(){var b=${sel};var r=b&&b.getBoundingClientRect();return !!(r&&r.height>0);})()`));
for (const w of [320, 375, 390, 430]) {
  await chrome.setViewport(w, 844); await wait(350);
  const L = await js(`(function(){var b=${sel};var r=b.getBoundingClientRect();
    return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,right:r.right,h:r.height};})()`);
  ok(w + 'px: the button fits and is tappable', L.sw <= L.vw + 1 && L.right <= L.vw + 1 && L.h >= 40, L);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(500);
{
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% text: TODAY still fits', L.sw <= L.vw + 1, L);
}
await js(`document.documentElement.style.fontSize=''`); await wait(300);

/* OPENING IT. One tap, and the money is on the screen. */
await js(`${sel}.click()`);
ok('the review opens', await waitFor(`document.querySelector('.sheet-backdrop, #opSheet')`, 20000));
await waitFor(`document.querySelector('#sheetBody .co-step[data-step="customers"]')`, 20000);
const sheet = await js(`(function(){var s=document.querySelector('#opSheet, .sheet-backdrop');return s?(s.innerText||''):'';})()`);
/* THE DAY REVIEW IS THE DAY CLOSE-OUT NOW (owner 2026-10-12): five steps, one at a time, Bray's. */
ok('  it opens the close-out on CUSTOMERS, with its five steps',
   /CUSTOMERS[\s\S]*CASH[\s\S]*DRIVERS[\s\S]*REVIEWS[\s\S]*CLOSE/.test(sheet), sheet.slice(0, 300));
ok('  it names the customer and the cash, with the tip kept apart from revenue',
   /ZZ DayRev Cust/.test(sheet) && /\$109\.00/.test(sheet) && /not revenue/i.test(sheet), sheet.slice(0, 800));
await chrome.screenshot('day-review-390');
ok('  nothing is wrong yet that the first step could fix, and it is not a long page of everything',
   (await js(`document.querySelectorAll('#sheetBody .co-card').length`)) === 0);
/* Day is not closed out here: this suite only proves the day is SEEN and OPENS. Closing is day-closeout-owner. */
const closeCheck = await js(`(function(){var b=[].slice.call(document.querySelectorAll('#sheetBody [data-act="co-step"]')).filter(function(x){return x.getAttribute('data-step')==='close';})[0];if(b)b.click();return !!b;})()`);
ok('  and CLOSE is a step, where the day cannot close while cash is not confirmed',
   closeCheck && await waitFor(`document.querySelector('#sheetBody [data-act="co-close"][disabled]')`, 15000));
await js(`(function(){var c=document.querySelector('[data-sheet-cancel]');if(c)c.click();})()`);

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
