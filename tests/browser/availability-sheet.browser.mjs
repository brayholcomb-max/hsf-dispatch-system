/* LC1.1 — THE AVAILABILITY SHEET, ON THE PHONE THE OWNER USES.

   THE REGRESSION TARGET IS A SCREENSHOT. The owner opened WHO IS DRIVING SATURDAY? on his phone
   and found this, under a driver who had said yes:

       HAS TO BE DONE BY
       [ time input ][ SAVE TIME ]      ← the button sitting on top of the input

   A flex row holding a native time control and a button has no width at which both stay tappable
   on a 320px screen. So the layout is not tuned; the row is gone. Fields are stacked full width,
   the action has its own line, and this suite measures the boxes rather than trusting the CSS.

   It also proves the half of the defect that was not visible in the screenshot: the form could
   only express an END. "I can start after noon" had nowhere to go. There are two optional fields
   now, and a driver nobody has asked gets no scheduling controls at all — an empty form under
   every unasked name was most of what made the sheet unusable.

     npx wrangler pages dev --port 8788
     node tests/browser/availability-sheet.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9301 });
const day = await seedProductionDay(api, { date: DAY, scenario: 'four-drivers', stamp: String(Date.now()).slice(-5) });
ok('a production-shaped Saturday exists', day.orders.every(Boolean) && day.drivers.every(Boolean));

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}

/* Open the workspace on our day and get the availability sheet up. */
/* The same sequence day-workspace.browser.mjs uses to land on a day, which is the one that is
   known to survive the workspace redrawing itself after the date changes. */
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  /* WAIT FOR THE BUTTON, NOT A CLOCK (RI1-DECISION, 2026-09-25). The pause above is a guess at
     how long TODAY takes to draw; on CI it took longer, this tap found no stage button, and the day
     never opened (operator-scheduling 2/2 in clean worlds, run 36124194996). */
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
async function openSheet() {
  if (!(await openDay(DAY))) return false;
  await js(`(function(){var b=document.querySelector('[data-act="open-availability"]');if(b)b.click();return !!b;})()`);
  return waitFor(`document.querySelectorAll('#opSheet [data-act="avail-set"][data-response="YES"]').length >= 2`, 20000);
}

try {
  /* The operator app enrols a device the way day-workspace does; there is no token in
     localStorage to fake. */
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Availability '+Date.now();
      document.getElementById('newPin').value='3131';document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(1200);
  ok('the availability sheet opens', await openSheet());

  /* A driver nobody has asked, chosen from the server rather than guessed: the fixture answers
     four of its nineteen, and assertion 2 is about an UNASKED card. */
  const roster = (((await api('/api/operator/availability?date=' + DAY)).data || {}).drivers || []);
  const unasked = roster.find((d) => !d.response || d.response === 'NOT_ASKED');
  ok('the fixture leaves somebody unasked to look at', !!unasked,
     roster.map((d) => d.response).slice(0, 8));
  const driver = unasked.driver_id;

  /* ---- 1. FOUR ANSWERS, AND HOURS ONLY WHEN THEY MEAN SOMETHING ---- */
  const answers = JSON.parse(await js(`(function(){
    var c = document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(driver)}]');
    var card = c && c.closest('.rowcard');
    return JSON.stringify({
      responses: [].slice.call((card||document).querySelectorAll('[data-act="avail-set"]'))
        .map(function(b){ return b.getAttribute('data-response'); }),
      hoursShown: !!(card && card.querySelector('.avl-hours'))
    }); })()`));
  eq('1. a driver card offers can drive, can’t drive, maybe and not asked',
    answers.responses.sort(), ['MAYBE', 'NO', 'NOT_ASKED', 'YES']);
  ok('2. and a driver nobody has asked gets no scheduling controls at all',
    answers.hoursShown === false, answers);

  /* ---- 2. SAYING YES REVEALS THE HOURS, AND BOTH ARE OPTIONAL ---- */
  await js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(driver)}]');if(b)b.click();return !!b;})()`);
  ok('3. saying CAN DRIVE brings up Limited hours (behind a fold: one tap is the whole day)', await waitFor(`document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]')`));
  ok('   and the driver now reads CAN DRIVE, all day', await waitFor(`/CAN DRIVE/.test(document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]').closest('.rowcard').innerText) && /All day/.test(document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]').closest('.rowcard').innerText)`));
  await js(`(function(){var d=document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]').closest('details');if(d)d.open=true;return 1;})()`);

  const fields = JSON.parse(await js(`(function(){
    var box = document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]');
    var from = box.querySelector('[data-from-input]'), by = box.querySelector('[data-until-input]');
    var lab = [].slice.call(box.querySelectorAll('.fld span')).map(function(s){return s.textContent.trim();});
    var save = box.querySelector('[data-act="avail-hours"]');
    return JSON.stringify({ from: !!from, by: !!by, labels: lab, saveHidden: !!(save && save.hidden) }); })()`));
  ok('4. there are two time fields, not one', fields.from && fields.by, fields);
  eq('5. labelled as the two different constraints they are',
    fields.labels, ['Available from', 'Must leave by']);
  ok('6. and no SAVE shouts at him before he has changed anything', fields.saveHidden, fields);

  /* ---- 3. THE OWNER'S SCREENSHOT DEFECT: MEASURED, NOT ASSUMED ---- */
  async function overlapReport(label) {
    return JSON.parse(await js(`(function(){
      var box = document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]');
      if (!box) return JSON.stringify({ missing: true });
      var from = box.querySelector('[data-from-input]');
      var by   = box.querySelector('[data-until-input]');
      var save = box.querySelector('[data-act="avail-hours"]');
      var hard = box.querySelector('[data-hard-input]');
      var r = function (e) { if (!e) return null; var b = e.getBoundingClientRect();
        return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height),
                 right: Math.round(b.right), bottom: Math.round(b.bottom) }; };
      var hit = function (a, b2) { if (!a || !b2) return false;
        return a.x < b2.right && b2.x < a.right && a.y < b2.bottom && b2.y < a.bottom; };
      var F = r(from), B = r(by), S = r(save), H = r(hard);
      var de = document.documentElement;
      return JSON.stringify({
        from: F, by: B, save: S, hard: H,
        saveOverFrom: hit(S, F), saveOverBy: hit(S, B), fieldsOverlap: hit(F, B),
        hardOverBy: hit(H, B),
        clippedFrom: !!(F && (F.x < 0 || F.right > de.clientWidth + 1)),
        clippedBy: !!(B && (B.x < 0 || B.right > de.clientWidth + 1)),
        pageOverflow: de.scrollWidth - de.clientWidth,
        viewport: de.clientWidth
      }); })()`));
  }

  /* Make the save button real before measuring it — that is the control that was overlapping. */
  await js(`(function(){var i=document.querySelector('#opSheet [data-until-input=${JSON.stringify(driver)}]');
    i.value='14:00'; i.dispatchEvent(new Event('input',{bubbles:true})); return 1;})()`);
  ok('7. editing a time reveals exactly one save action',
    await waitFor(`(function(){var b=document.querySelector('#opSheet [data-act="avail-hours"][data-driver=${JSON.stringify(driver)}]');return !!b && !b.hidden;})()`));

  for (const [w, h, label] of [[320, 680, '320'], [375, 812, '375'], [390, 844, '390'], [430, 932, '430']]) {
    await chrome.setViewport(w, h);
    await wait(500);
    const m = await overlapReport(label);
    ok('8/' + label + '. the save button is not on top of a time field at ' + label + 'px',
      m.saveOverFrom === false && m.saveOverBy === false, m);
    ok('   the two time fields do not overlap each other at ' + label + 'px', m.fieldsOverlap === false, m);
    ok('   neither time field is clipped at ' + label + 'px', !m.clippedFrom && !m.clippedBy, m);
    ok('   and the sheet does not scroll sideways at ' + label + 'px', m.pageOverflow <= 1, m);
    /* A native time control that has been squeezed to keep a button beside it is the thing this
       replaced. 44px is the smallest comfortable tap target. */
    ok('   the time fields are still big enough to tap at ' + label + 'px',
      m.from.h >= 40 && m.by.h >= 40 && m.from.w >= 120 && m.by.w >= 120, m);
    artifacts.push(await chrome.screenshot('lc11-avail-sheet-w' + label));
  }

  /* ---- 4. 200% TEXT, WHICH IS WHERE LAYOUTS ACTUALLY BREAK ---- */
  await chrome.setViewport(320, 680);
  await js(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`);
  await wait(700);
  const big = await overlapReport('200');
  ok('9. at 320px and 200% text nothing sits on top of anything',
    big.saveOverFrom === false && big.saveOverBy === false && big.fieldsOverlap === false, big);
  ok('   and it still does not scroll sideways', big.pageOverflow <= 1, big);
  const readable = JSON.parse(await js(`(function(){
    var card = document.querySelector('#opSheet [data-hours-for=${JSON.stringify(driver)}]').closest('.rowcard');
    var t = card.innerText;
    return JSON.stringify({ name: t.length > 0, from: /Available from/.test(t), by: /Must leave by/.test(t),
      status: /CAN DRIVE|MAYBE|CAN.T|NOT ASKED/.test(t),
      cancel: !!document.querySelector('#opSheet [data-sheet-cancel]') }); })()`));
  ok('10. the driver, his status, both labels and Cancel are all still there at 200%',
    readable.name && readable.from && readable.by && readable.status && readable.cancel, readable);
  artifacts.push(await chrome.screenshot('lc11-avail-sheet-w320-200pct'));
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
  await chrome.clearViewport();

  /* ---- 5. AND IT SAVES WHAT HE TYPED ---- */
  await js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-hours"][data-driver=${JSON.stringify(driver)}]');if(b)b.click();return !!b;})()`);
  await wait(2500);
  const row = (((await api('/api/operator/availability?date=' + DAY)).data || {}).drivers || [])
    .find((d) => d.driver_id === driver);
  eq('11. the end he typed reached the server', String(row && row.estimated_end || '').slice(0, 5), '14:00');
  ok('12. and no start was invented for him', !row.requested_start, row && row.requested_start);

} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (artifacts.length) console.log('artifacts: ' + artifacts.join(', '));
process.exit(failures ? 1 : 0);
