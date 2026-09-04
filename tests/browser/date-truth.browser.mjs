/* ONE SELECTED DAY, OR NONE (5.0H.56 continuation, Item 1).
 *
 * The screen showed:
 *
 *     WHO CAN DRIVE SATURDAY, SEPTEMBER 5?
 *     Route date  [ 02/24/2029 ]
 *
 * Both were drawn from the same variable. Both were correct when drawn. They
 * disagreed because FOUR places set the date and each refreshed a different
 * part of the screen, so whichever request landed last decided what a card
 * said — and a heading rendered once at screen-open never moved at all.
 *
 * A test per heading would not have caught it, and did not: several passes of
 * green suites shipped that contradiction. So this suite does not check
 * headings one at a time. It asserts the property:
 *
 *     EVERY CARD ON THE DAY SCREEN IS ABOUT THE SELECTED DAY.
 *
 * Each date-dependent card is stamped `data-for-date` by whichever loader
 * painted it, with the day THAT REQUEST asked for — never with the current
 * selection, which would let a stale paint certify itself. A card added later
 * and forgotten shows up here as an unstamped card, not as a silent gap.
 *
 * The interesting cases are the ones that produced the bug: changing the date
 * twice quickly so a slow response for the abandoned day lands afterwards, and
 * arriving at the screen from the Today card's stage button, which set the date
 * and repainted nothing.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* ---- TWO DIFFERENT SATURDAYS, each with its own drivers and customers ----
   Different SIZES, so a card showing the wrong day is wrong in a way a person
   would see, not merely mis-stamped. */
/* TWO SATURDAYS, BOTH PROVED EMPTY. Computing them from the clock is not
   enough: two suites can land on the same far-future day, and in the release
   gate one did — another suite's customers were already on a day this kind of
   fixture assumed it had to itself. */
const runStamp = 5602 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY_A, DAY_B] = await emptyDays((p) => req(p).then((r) => r.data),
                                       { seed: 5602, count: 2 });

console.log('\n== two Saturdays with different work on them ==');
const seeded = {};
for (const [day, nDrivers, nOrders] of [[DAY_A, 1, 2], [DAY_B, 2, 4]]) {
  seeded[day] = { drivers: 0, orders: 0 };
  for (let i = 0; i < nDrivers; i++) {
    const d = await req('/api/operator/drivers', { body: {
      display_name: 'DateTruth ' + day.slice(5) + '-' + i + ' ' + stamp,
      phone: '(555) 060-' + String(runStamp + i * 31 + day.charCodeAt(8) * 7).slice(-4),
      training_status: 'READY', driver_tier: 1 } });
    const id = d.data && d.data.driver_id;
    if (id) {
      await req('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
      seeded[day].drivers++;
    }
  }
  for (let i = 0; i < nOrders; i++) {
    const o = await req('/api/operator/orders', { body: {
      customer_name: 'DT Cust ' + day.slice(5) + '-' + i + ' ' + stamp,
      phone: '(555) 061-' + String(runStamp + i * 41 + day.charCodeAt(9)).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: day, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (o.status < 300) seeded[day].orders++;
  }
}
ok('day A has ' + seeded[DAY_A].drivers + ' driver and ' + seeded[DAY_A].orders + ' orders',
   seeded[DAY_A].drivers === 1 && seeded[DAY_A].orders === 2, seeded[DAY_A]);
ok('day B has ' + seeded[DAY_B].drivers + ' drivers and ' + seeded[DAY_B].orders + ' orders',
   seeded[DAY_B].drivers === 2 && seeded[DAY_B].orders === 4, seeded[DAY_B]);

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='DateTruth ' + Date.now();
    document.getElementById('newPin').value='7171';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);

/* ---- helpers that read the screen the way a person does ---- */
async function gotoRoutes() {
  await chrome.eval(`(function(){
    var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
    var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
    return 'NONE'; })()`);
  await wait(1500);
}
async function pickDate(iso) {
  await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
    i.value=${JSON.stringify(iso)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
}
async function screen() {
  return JSON.parse(String(await chrome.eval(`(function(){
    var words = function (iso) {
      var d = new Date(iso + 'T12:00:00');
      return isNaN(d) ? iso : d.toLocaleDateString(undefined,
        { weekday:'long', month:'long', day:'numeric' }).toUpperCase();
    };
    var txt = function (id) { var n=document.getElementById(id); return n ? n.textContent.trim() : null; };
    var cards = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-for-date]'), function (n) {
      cards[n.id || n.className] = n.getAttribute('data-for-date');
    });
    var sel = (document.getElementById('routeDate')||{}).value || '';
    return JSON.stringify({
      selected: sel,
      words: words(sel),
      headings: { decideH: txt('decideH'), assignH: txt('assignH'), moneyDayH: txt('moneyDayH'),
                  byDriverH: txt('byDriverH'), eligH: txt('eligH'), dbH: txt('dbH'),
                  mapDayH: txt('mapDayH') },
      stamps: cards,
      disagreements: (window.__hsfDateTruth ? window.__hsfDateTruth() : 'NO DIAGNOSTIC'),
      /* A CARD WHOSE ONLY CONTENT IS A SPINNER MESSAGE. Two cards on this
         screen said "Loading…" permanently because the code that painted them
         had been removed years of passes ago and nothing replaced it. */
      loadingForever: Array.prototype.filter.call(
        document.querySelectorAll('#main .card'), function (c) {
          var h = c.querySelector('h2');
          var head = h ? h.textContent : '';
          var rest = c.textContent.replace(head, '').replace(/\s+/g, ' ').trim();
          return rest === 'Loading…' || rest === 'Loading...' || rest === 'Loading the roster…';
        }).map(function (c) {
          var h = c.querySelector('h2');
          return (h ? h.textContent : '(no heading)').trim().slice(0, 50);
        })
    });
  })()`)));
}

await gotoRoutes();

/* ==========================================================================
   1. EVERY HEADING NAMES THE SELECTED DAY
   ========================================================================== */

console.log('\n== the screen agrees with itself on day A ==');
await pickDate(DAY_A);
await wait(6000);
const a = await screen();
{
  ok('the date field holds day A', a.selected === DAY_A, a.selected);
  for (const [id, text] of Object.entries(a.headings)) {
    if (text === null) continue;
    ok('  ' + id + ' names the selected day', text.toUpperCase().indexOf(a.words) > -1,
       { heading: text, expected: a.words });
  }
  ok('no card is about another day', Array.isArray(a.disagreements) && a.disagreements.length === 0,
     a.disagreements);
  ok('  and the cards actually stamped themselves', Object.keys(a.stamps).length >= 5, a.stamps);
}

/* ==========================================================================
   2. CHANGING THE DAY MOVES EVERYTHING, TOGETHER
   ========================================================================== */

console.log('\n== moving to day B moves the whole screen ==');
await pickDate(DAY_B);
await wait(6000);
const b = await screen();
{
  ok('the date field holds day B', b.selected === DAY_B, b.selected);
  ok('  and day B is a different day from day A', DAY_A !== DAY_B, { DAY_A, DAY_B });

  for (const [id, text] of Object.entries(b.headings)) {
    if (text === null) continue;
    ok('  ' + id + ' moved with it', text.toUpperCase().indexOf(b.words) > -1,
       { heading: text, expected: b.words });
    /* THE EXACT DEFECT: a heading still naming the day before. */
    ok('    and no longer names day A', text.toUpperCase().indexOf(a.words) === -1,
       { heading: text, stale: a.words });
  }

  ok('every card is about day B', Array.isArray(b.disagreements) && b.disagreements.length === 0,
     b.disagreements);

  const stampsB = Object.values(b.stamps);
  ok('  no card kept day A\'s stamp', stampsB.indexOf(DAY_A) === -1, b.stamps);
  ok('  and every stamped card carries day B', stampsB.every((v) => v === DAY_B), b.stamps);
}

/* ==========================================================================
   3. THE RACE THAT CAUSED IT — two changes, back to back
   ========================================================================== */

console.log('\n== changing the day twice quickly cannot leave a card behind ==');
{
  /* No settle between them: the first day's responses are still in flight when
     the second selection is made. Whatever lands afterwards must not paint. */
  await pickDate(DAY_A);
  await wait(150);
  await pickDate(DAY_B);
  await wait(9000);
  const race = await screen();
  ok('the selection is day B', race.selected === DAY_B, race.selected);
  ok('  and nothing painted day A over it',
     Array.isArray(race.disagreements) && race.disagreements.length === 0, race.disagreements);
  ok('  every heading names day B',
     Object.values(race.headings).filter(Boolean).every((t) => t.toUpperCase().indexOf(b.words) > -1),
     race.headings);
  ok('  and no stamp is day A', Object.values(race.stamps).indexOf(DAY_A) === -1, race.stamps);
}

/* ==========================================================================
   4. ARRIVING FROM THE TODAY CARD — the tap that set the date and repainted
      nothing
   ========================================================================== */

console.log('\n== arriving from the Today card ==');
{
  await chrome.eval(`(function(){ var t=document.querySelector('[data-act="go-today"]'); if(t)t.click(); return 1; })()`);
  await wait(2500);
  const went = await chrome.eval(`(function(){
    var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 1;}
    var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 2;}
    return 0; })()`);
  await wait(7000);
  const t = await screen();
  ok('the day screen opened', went !== 0 && !!t.selected, { went, selected: t.selected });
  ok('  the heading names the day the field holds',
     !t.headings.decideH || t.headings.decideH.toUpperCase().indexOf(t.words) > -1,
     { heading: t.headings.decideH, field: t.selected });
  ok('  and nothing on the screen is about another day',
     Array.isArray(t.disagreements) && t.disagreements.length === 0, t.disagreements);
}

/* ==========================================================================
   5. NOTHING SAYS "Loading…" FOREVER
   ========================================================================== */

console.log('\n== no card is stuck telling Harlan to wait ==');
{
  const t = await screen();
  ok('no card is still showing only a spinner message',
     Array.isArray(t.loadingForever) && t.loadingForever.length === 0, t.loadingForever);
}

/* ==========================================================================
   6. A CORRUPT REMEMBERED DAY CANNOT BECOME THE SELECTION
   ========================================================================== */

console.log('\n== a corrupted saved session does not name an Invalid Date ==');
{
  await chrome.eval(`(function(){
    try { var k='hsfOperatorUi_v1'; var v=JSON.parse(localStorage.getItem(k)||'{}');
      v.routeDate='not-a-date'; localStorage.setItem(k, JSON.stringify(v)); return 1; }
    catch (e) { return 0; } })()`);
  await chrome.goto(API + '/operator/');
  await wait(2500);
  await chrome.eval(`(function(){
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
      document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  await wait(3200);
  await gotoRoutes();
  await wait(4000);
  const c = await screen();
  ok('the selected day is a real date', /^\d{4}-\d{2}-\d{2}$/.test(c.selected || ''), c.selected);
  ok('  and no heading reads Invalid Date',
     Object.values(c.headings).filter(Boolean).every((t) => !/invalid date/i.test(t)), c.headings);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
