/* PICK THE TRUCK LEADS TO THE TRUCKS (truck-pick-1, Operator 5.0H.131.0).
 *
 * The planning workspace's "<Lowell> has more than one truck" card said PICK THE TRUCK and opened the availability
 * sheet, whose truck buttons were removed in 5.0H.81D, so Lyle could not pick a truck anywhere. Now the card opens
 * one sheet for that driver and day: one button per truck, the current answer marked (with "(Lowell chose)" when the
 * driver picked it on his phone), and CLEAR THE CHOICE to undo. The availability list shows the day's truck with a
 * CHANGE button that opens the same sheet.
 *
 * Walked at 390 x 844: the card shows, the sheet has a button per truck, a tap records OPERATOR_CHOSE and the card
 * clears, CHANGE + CLEAR undoes it and the card comes back, a driver's own pick reads "(Lowell chose)", and at 200%
 * text the buttons grow. Screenshots: op-truck-pick-* (tests/browser/artifacts).
 *
 *   node tests/browser/operator-truck-pick.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 6108, count: 1 });

const dv = (await api('/api/operator/drivers', { body: { display_name: 'Lowell Zzoptruck ' + tail, phone: '(555) 038-' + tail,
  training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
const DRV = dv.driver_id;
const truck = async (extra) => {
  const r = await api('/api/operator/trucks', { body: { driver_id: DRV, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Operator truck-pick fixture. Not a real measurement.', ...extra } });
  return r.data && (r.data.truck_id || (r.data.truck && r.data.truck.id));
};
const FRONTIER = await truck({ name: 'Truck', year: '2016', make: 'Nissan', model: 'Frontier' });
const SILVERADO = await truck({ add: true, name: "Dad's Silverado", year: '2018', make: 'Chevrolet', model: 'Silverado 1500' });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });
await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'optrk-' + stamp, customer_name: 'Pat Zzoptruck' + tail,
  phone: '(555) 039-' + tail, address: '31 Invented Optruck Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
  expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
ok('a driver with two trucks said yes, and nobody has picked', !!(FRONTIER && SILVERADO) && FRONTIER !== SILVERADO);

const dayRow = async () => ((((await api('/api/operator/day-truck?date=' + DAY)).data || {}).drivers || [])
  .find((d) => d.driver_id === DRV)) || {};

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
/* The same sequence availability-sheet.browser.mjs and day-workspace.browser.mjs use to land on a day. */
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${J(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${J(date)} && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
const CARD = `document.querySelector('#wsAttn [data-act="day-truck-open"][data-id=${J(DRV)}]')`;
const sheet = async () => JSON.parse(await js(`JSON.stringify((function(){
  var s = document.querySelector('#opSheet [data-day-truck-sheet=${J(DRV)}]');
  if (!s) return null;
  return { title: (document.querySelector('#opSheet h2') || {}).textContent || '',
    now: ((document.querySelector('#opSheet [data-day-truck-now]') || {}).textContent || '').trim(),
    options: Array.prototype.map.call(s.querySelectorAll('[data-act="truck-pick"]'), function (b) {
      return { id: b.getAttribute('data-truck'), text: b.textContent.trim(), on: b.getAttribute('aria-pressed') === 'true',
               h: b.getBoundingClientRect().height }; }),
    clear: !!document.querySelector('#opSheet [data-act="truck-clear"]'),
    sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 }; })())`));
const availTruck = () => js(`((document.querySelector('#wsAvail [data-day-truck=${J(DRV)}]') || {}).innerText || '').replace(/\\s+/g, ' ').trim()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Truck pick '+Date.now();
document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(1200);
  ok('the day opens', await openDay(DAY));

  console.log('\n== PICK THE TRUCK opens his trucks ==');
  ok('  the card says PICK THE TRUCK for him', await waitFor(CARD, 30000) &&
    /PICK THE TRUCK/.test(await js(`${CARD}.textContent`)));
  await js(`${CARD}.click()`);
  ok('  it opens his truck sheet', await waitFor(`document.querySelector('#opSheet [data-day-truck-sheet=${J(DRV)}]')`));
  let s = await sheet();
  ok('  asking which truck he is bringing', /^Which truck is Lowell bringing\?$/.test(s.title), s.title);
  /* Each truck by name with what it carries (operator-walkthrough-fixes-1: "PICK THE TRUCK lacks capacity"). */
  eq('  one button per truck, by name, with what it carries', s.options.map((o) => o.text).sort(),
    ['2016 Nissan Frontiercarries 3 Juniors', "Dad's Silveradocarries 3 Juniors"].sort());
  ok('  big enough to tap', s.options.every((o) => o.h >= 44), s.options);
  ok('  nothing picked, so nothing to clear', s.options.every((o) => !o.on) && !s.clear, s);
  await chrome.screenshot('op-truck-pick-1-sheet');

  await js(`document.querySelector('#opSheet [data-act="truck-pick"][data-truck=${J(SILVERADO)}]').click()`);
  ok('  a tap closes the sheet', await waitFor(`!document.getElementById('opSheet')`));
  let r = await dayRow();
  eq('  and records the Silverado', r.chosen_truck_id, SILVERADO);
  eq('  as the Operator’s choice', r.chosen_by, 'OPERATOR_CHOSE');
  ok('  the card clears', await waitFor(`!${CARD}`, 30000));
  ok('  the list shows his truck for the day, with CHANGE', await waitFor(`/Dad's Silverado/.test((document.querySelector('#wsAvail [data-day-truck=${J(DRV)}]') || {}).innerText || '')`, 20000));
  const shown = await availTruck();
  ok('  and no "(… chose)" for a choice made here', !/chose/.test(shown) && /CHANGE/.test(shown), shown);
  await chrome.screenshot('op-truck-pick-2-chosen');

  console.log('\n== CHANGE, then CLEAR THE CHOICE undoes it ==');
  await js(`document.querySelector('#wsAvail [data-act="day-truck-open"][data-id=${J(DRV)}]').click()`);
  ok('  CHANGE opens the same sheet', await waitFor(`document.querySelector('#opSheet [data-day-truck-sheet=${J(DRV)}]')`));
  s = await sheet();
  eq('  with the Silverado marked', s.options.filter((o) => o.on).map((o) => o.id), [SILVERADO]);
  ok('  and the answer said', /^Now: Dad's Silverado$/.test(s.now), s.now);
  eq('  and CLEAR THE CHOICE', s.clear, true);
  await js(`document.querySelector('#opSheet [data-act="truck-clear"]').click()`);
  ok('  clearing closes the sheet', await waitFor(`!document.getElementById('opSheet')`));
  r = await dayRow();
  eq('  the server is back to asking', [r.state, r.chosen_truck_id], ['NEEDS_CHOICE', null]);
  ok('  and the card is back', await waitFor(CARD, 30000));
  await chrome.screenshot('op-truck-pick-3-cleared');

  console.log('\n== the driver picks on his phone: "(Lowell chose)" ==');
  const mine = await api('/api/driver/day-truck', { token: dv.device_token, body: { date: DAY, truck_id: FRONTIER } });
  eq('  Lowell says the Frontier from his phone', mine.status, 200);
  ok('  reopening the day', await openDay(DAY));
  ok('  his card is gone', await waitFor(`!${CARD}`, 30000));
  ok('  the list says "2016 Nissan Frontier (Lowell chose)"', await waitFor(`/2016 Nissan Frontier \\(Lowell chose\\)/.test((document.querySelector('#wsAvail [data-day-truck=${J(DRV)}]') || {}).innerText || '')`, 20000),
    await availTruck());
  await js(`document.querySelector('#wsAvail [data-act="day-truck-open"][data-id=${J(DRV)}]').click()`);
  await waitFor(`document.querySelector('#opSheet [data-day-truck-sheet=${J(DRV)}]')`);
  s = await sheet();
  ok('  and the sheet says Now: 2016 Nissan Frontier (Lowell chose)', s.now === 'Now: 2016 Nissan Frontier (Lowell chose)', s.now);
  eq('  with the Frontier marked', s.options.filter((o) => o.on).map((o) => o.id), [FRONTIER]);
  await chrome.screenshot('op-truck-pick-4-lowell-chose');

  console.log('\n== at 200% text ==');
  await js(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`);
  await wait(400);
  s = await sheet();
  ok('  the buttons grow with the text', s.options.every((o) => o.h >= 100), s.options);
  eq('  and nothing scrolls sideways', s.sideways, false);
  await chrome.screenshot('op-truck-pick-5-large-text');
  await js(`(function(){ document.documentElement.style.fontSize = ''; var c = document.querySelector('#opSheet [data-sheet-cancel]'); if (c) c.click(); return 1; })()`);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
