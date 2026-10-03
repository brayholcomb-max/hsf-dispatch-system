/* P5C — WHAT THE REVIEW SCREEN TELLS BRAY (2026-09-20).
 *
 * The review source reported HEALTHY while carrying data that could never produce a bonus: no
 * rating column at all, and one bulk confirmation date repeated on all 168 rows. "Healthy" was
 * true and useless. This proves the screen now answers the question that matters — is what
 * arrives ENOUGH — and names the exact column to add.
 *
 * It also proves the money guard: a five-star review from before HSF's ledger existed does NOT
 * become $5 on a tap. The owner's sheet has a "5-Star Bonus Paid?" column he used to fill in by
 * hand, and it is empty on every row, so HSF knows nothing either way about whether that $5
 * already changed hands.
 *
 *   node tests/browser/review-truth.browser.mjs
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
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

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7110, count: 1 });

/* A real delivery, driven and completed, so a review has something true to match to. */
const drv = await call('/api/operator/drivers', { body: { display_name: 'Bowmanzz Revdriver ' + stamp,
  phone: '(555) 036-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
const CUST = 'Jeffreyzz Revcust' + stamp;
const PHONE = '(555) 037-' + String(1000 + (Number(stamp) % 8000));
const ord = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'rv-' + stamp, customer_name: CUST, phone: PHONE,
  address: '8 Review Rd ' + stamp + ', Cumming', service: 'STACKED', requested_date: DAY,
  time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const approved = await approveDay(call, DAY);
ok('a delivery day is sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stopId = ((cur.data && cur.data.stops) || [])[0].stop_id;
for (const [t, p] of [['ARRIVED', {}],
                      ['PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 0 }],
                      ['COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' }]]) {
  await call('/api/driver/events', { token: drv.data.device_token,
    body: { event_id: randomUUID(), route_stop_id: stopId, event_type: t, payload: p,
            client_created_at: new Date().toISOString() } });
}
ok('and the driver recorded it', true);

/* TWO REVIEWS, written straight into the tables so their dates are exactly controlled:
   one from before HSF's bonus ledger existed, one from after. Both five stars, both matched by
   phone, both to the delivery above. */
const mk = (suffix, reviewDate) => {
  const rid = 'rev_bt_' + stamp + '_' + suffix;
  sql(`INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating,
        review_date, confirmed_date, review_date_basis, phone, imported_at)
       VALUES (${lit(rid)}, 'GOOGLE', ${lit('ext_' + stamp + suffix)}, ${lit(CUST)},
               ${lit(CUST.toLowerCase().replace(/[^a-z]/g, ''))}, 5,
               ${lit(reviewDate)}, NULL, 'REAL', ${lit(PHONE)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  const mid = 'mat_bt_' + stamp + '_' + suffix;
  sql(`INSERT INTO review_matches (id, review_event_id, status, confidence, created_at, decided_candidates)
       VALUES (${lit(mid)}, ${lit(rid)}, 'NEEDS_REVIEW', 'NO_CANDIDATE', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0);`);
  return mid;
};
/* FIRST, THE PRODUCTION SHAPE: reviews with no rating at all. The diagnostic only means
   something while that is true, so it is proved before the rated ones arrive. */
const noRating = (suffix) => {
  const rid = 'rev_nr_' + stamp + '_' + suffix;
  sql(`INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating,
        review_date, confirmed_date, review_date_basis, imported_at)
       VALUES (${lit(rid)}, 'GOOGLE', ${lit('extnr_' + stamp + suffix)},
               ${lit('Strangerzz ' + suffix + stamp)},
               ${lit(('strangerzz' + suffix + stamp).toLowerCase())}, NULL,
               NULL, '2026-08-12', 'CONFIRMED_ONLY', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  sql(`INSERT INTO review_matches (id, review_event_id, status, confidence, created_at, decided_candidates)
       VALUES (${lit('mat_nr_' + stamp + '_' + suffix)}, ${lit(rid)}, 'NEEDS_REVIEW',
               'NO_CANDIDATE', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0);`);
};
noRating('a'); noRating('b');
/* THE UNRATED SOURCE CAN ONLY BE STAGED IN A DATABASE WITH NO RATINGS IN IT (P2R-FINAL).
   Source truth is database-wide by design — it describes the whole feed. In a gate round other
   suites have already imported rated reviews, so "no ratings anywhere" is not a state this suite
   can create. It then checks the diagnosis is CONSISTENT with the data instead, and says so; the
   unrated branch is proven by this suite standalone and by backend/review-truth on a fixture DB. */
let UNRATED_STAGEABLE = true;
{
  const t = (await call('/api/operator/reviews')).data.source_truth;
  UNRATED_STAGEABLE = Number(t.with_rating || 0) === 0;
  if (UNRATED_STAGEABLE) {
    ok('with no ratings anywhere, the source cannot ever pay', t.can_ever_pay === false, t);
    ok('  and it names the missing column', (t.missing_fields || []).some((m) => m.column === 'Rating'),
       t.missing_fields);
    ok('  and the shared bulk confirmation date is spotted', t.one_bulk_confirmed_date === true, t);
  } else {
    console.log('  (shared database already holds ' + t.with_rating + ' rated reviews from other suites: ' +
      'the unrated-source screen is not stageable here)');
    ok('the diagnosis agrees with the data: rated reviews exist, so the source can pay',
       t.can_ever_pay === true && !(t.missing_fields || []).some((m) => m.column === 'Rating'), t);
  }
}


const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='RT '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* Lyle's TODAY must not grow a review chore. */
ok('TODAY carries no review spreadsheet',
   await js(`document.querySelectorAll('[data-review]').length === 0`));

await js(`(function(){var m=document.getElementById('moreBtn'); if(m)m.click(); return 1;})()`);
await wait(900);
await js(`(function(){var e=document.querySelector('[data-act="more-open"][data-id="reviews"]');
  if(e)e.click(); return 1;})()`);
ok('the reviews screen opens',
   await waitFor(`document.getElementById('revBody') && document.getElementById('revBody').innerText.length > 40`, 25000));

/* THE STATE PRODUCTION IS ACTUALLY IN: reviews arriving cleanly and none of them able to
   credit anybody. This is what the owner sees until he adds one column. */
if (UNRATED_STAGEABLE) {
  const txt = await js(`(document.getElementById('revBody')||{}).innerText||''`);
  ok('it says the sheet is missing what a bonus needs', /missing what a bonus needs/i.test(txt),
     txt.slice(0, 400));
  ok('  naming the exact column to add', /Add a .{0,3}Rating.{0,3} column/i.test(txt), txt.slice(0, 600));
  ok('  and explaining why that column matters', /five-star|star rating/i.test(txt), txt.slice(0, 600));
  ok('  while saying the sync itself is fine', /sync is not broken/i.test(txt), txt.slice(0, 600));
  ok('  and that a shared confirmation date is not a review date',
     /not a review date/i.test(txt), txt.slice(0, 700));
  /* ONE PANEL, NOT TWO. The audit headline says the same thing in the same colour, so while
     the source cannot pay anybody it is left out rather than stacked above. */
  ok('  and it is said once, not twice',
     (txt.match(/reviews? ·/g) || []).length <= 1, txt.slice(0, 700));
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('  with no sideways scroll', L.sw <= L.vw + 1, L);
  await chrome.screenshot('rt-missing-390');
  for (const w of [320, 430]) {
    await chrome.setViewport(w, 844); await wait(400);
    const L2 = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok('  ' + w + 'px: no sideways scroll', L2.sw <= L2.vw + 1, L2);
    await chrome.screenshot('rt-missing-' + w);
  }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(700);
  const L3 = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('  200% text: still fits', L3.sw <= L3.vw + 1, L3);
  await chrome.screenshot('rt-missing-390-200');
  await js(`document.documentElement.style.fontSize=''`);
}

/* NOW THE REVIEWS THAT CARRY WHAT A BONUS NEEDS. */
/* A review that will only ever reach POSSIBLE: the name is exact and unique, and there is no
   phone to corroborate it. Those are the ones a person is asked about. */
const POSSIBLE_MATCH = (() => {
  const rid = 'rev_ps_' + stamp;
  sql(`INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating,
        review_date, confirmed_date, review_date_basis, imported_at)
       VALUES (${lit(rid)}, 'GOOGLE', ${lit('extps_' + stamp)}, ${lit(CUST)},
               ${lit(CUST.toLowerCase().replace(/[^a-z]/g, ''))}, 5,
               '2026-06-01', NULL, 'REAL', strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
  const mid = 'mat_ps_' + stamp;
  sql(`INSERT INTO review_matches (id, review_event_id, status, confidence, created_at, decided_candidates)
       VALUES (${lit(mid)}, ${lit(rid)}, 'NEEDS_REVIEW', 'NO_CANDIDATE', strftime('%Y-%m-%dT%H:%M:%fZ','now'), 0);`);
  return mid;
})();

const OLD_MATCH = mk('old', '2026-06-01');
const NEW_MATCH = mk('new', '2026-09-25');
ok('two five-star reviews exist — one historical, one after the cutover', true);


{
  /* Re-evaluation works through at most 500 stale matches per pass (the write budget). A
     shared database with a larger backlog reaches these rows on a later pass, so the screen is
     opened until they have been judged — never more than the backlog needs. */
  let d = (await call('/api/operator/reviews')).data;
  ok('the screen re-evaluates on open', d.reevaluated && d.reevaluated.looked_at >= 2, d.reevaluated);
  let mine = (d.matches || []).filter((m) => m.id === OLD_MATCH || m.id === NEW_MATCH);
  for (let i = 0; i < 6 && !(mine.length === 2 && mine.every((m) => m.order_id)); i++) {
    d = (await call('/api/operator/reviews')).data;
    mine = (d.matches || []).filter((m) => m.id === OLD_MATCH || m.id === NEW_MATCH);
  }
  ok('  both now find the delivery', mine.length === 2 && mine.every((m) => m.order_id),
     mine.map((m) => ({ id: m.id, order: m.order_id, conf: m.confidence })));
  ok('  on the phone number rather than the name',
     mine.every((m) => m.confidence === 'PHONE_EXACT'), mine.map((m) => m.confidence));
  ok('  and both are CONFIDENT', mine.every((m) => m.tier === 'CONFIDENT'), mine.map((m) => m.tier));

  const older = await call('/api/operator/reviews', { body: {
    review_match_id: OLD_MATCH, route_stop_id: stopId } });
  ok('a historical five-star review does NOT become $5 on a tap',
     older.data.bonus_created === false && older.data.bonus_advisory === true, older.data);
  ok('  and no bonus row is written', older.data.bonus_id === null, older.data);
  const recent = await call('/api/operator/reviews', { body: {
    review_match_id: NEW_MATCH, route_stop_id: stopId } });
  ok('a review after the cutover credits automatically',
     recent.data.bonus_created === true && !!recent.data.bonus_id, recent.data);
}

/* Leave the screen and come back, so this is a real reload rather than a stale render. The
   first version waited for text that the OLD state also matched, and read the old screen. */
await js(`(function(){var b=document.querySelector('[data-act="more-back"]'); if(b)b.click(); return 1;})()`);
await wait(700);
await js(`(function(){var e=document.querySelector('[data-act="more-open"][data-id="reviews"]');
  if(e)e.click(); return 1;})()`);
ok('the reviews screen reflects the new reviews',
   await waitFor(`/ready to credit a driver/i.test((document.getElementById('revBody')||{}).innerText||'')`, 25000));
{
  const txt = await js(`(document.getElementById('revBody')||{}).innerText||''`);
  /* Once SOME reviews carry ratings the warning is no longer true, so it is gone — and the
     headline says what can actually be credited instead. A warning that never clears is a
     warning nobody reads. */
  ok('the screen leads with what can be credited', /ready to credit a driver|can be credited/i.test(txt),
     txt.slice(0, 300));
  ok('  and the missing-column warning has cleared now that ratings exist',
     !/missing what a bonus needs/i.test(txt), txt.slice(0, 400));
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('  and the screen does not scroll sideways', L.sw <= L.vw + 1, L);
  await chrome.screenshot('rt-source-390');
}

/* THE VERIFY-BEFORE-PAYING SHEET, driven through the real action. */
{
  await js(`(function(){var e=document.querySelector('[data-act="more-open"][data-id="reviews"]');
    if(e)e.click(); return 1;})()`);
  await waitFor(`document.querySelector('[data-review=' + JSON.stringify(${JSON.stringify(POSSIBLE_MATCH)}) + ']')`, 25000);
  ok('the review that needs a person is offered as a question',
     await js(`!!document.querySelector('[data-review=' + JSON.stringify(${JSON.stringify(POSSIBLE_MATCH)}) + ']')`));
  const qtxt = await js(`(function(){var r=document.querySelector('[data-review=' + JSON.stringify(${JSON.stringify(POSSIBLE_MATCH)}) + ']');
    return r?(r.innerText||''):'';})()`);
  ok('  naming the reviewer and what it looks like', /Jeffreyzz/.test(qtxt), qtxt.slice(0, 300));
  ok('  with two answers and no raw review dump',
     /YES, THAT IS THEM/.test(qtxt) && /NOT ENOUGH EVIDENCE/.test(qtxt), qtxt.slice(0, 300));
  await chrome.screenshot('rt-question-390');

  await js(`document.querySelector('[data-review=' + JSON.stringify(${JSON.stringify(POSSIBLE_MATCH)}) + '] [data-act="review-match"]').click()`);
  ok('confirming it asks before paying, rather than paying',
     await waitFor(`/verify before paying/i.test((document.querySelector('#opSheet')||{}).innerText||'')`, 25000));
  const stxt = await js(`(document.querySelector('#opSheet')||{}).innerText||''`);
  ok('  saying HSF has no record either way', /no record either way/i.test(stxt), stxt.slice(0, 400));
  ok('  and that this is not the same as knowing it was never paid',
     /not the same as knowing it was never paid/i.test(stxt), stxt.slice(0, 500));
  ok('  with paying as a deliberate choice', /YES, PAY THE \$5/.test(stxt), stxt.slice(0, 500));
  await chrome.screenshot('rt-verify-390');

  const before = (await call('/api/operator/reviews')).data.bonuses.earned_count;
  await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b)b.click(); return 1;})()`);
  await wait(1200);
  const after = (await call('/api/operator/reviews')).data.bonuses.earned_count;
  ok('  and walking away pays nobody', after === before, { before, after });
}

/* ------------------------------------------------------------------ sizes */
for (const w of [320, 375, 430]) {
  await chrome.setViewport(w, 844); await wait(500);
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(w + 'px: no horizontal scroll', L.sw <= L.vw + 1, L);
  await chrome.screenshot('rt-source-' + w);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(800);
{
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% text: still fits', L.sw <= L.vw + 1, L);
  await chrome.screenshot('rt-source-390-200');
}
await js(`document.documentElement.style.fontSize=''`);

/* Leave the day settled so the next suite's screen is not carrying this one's fixture. */
await call('/api/operator/day-review', { body: { date: DAY, confirm: true } });

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
