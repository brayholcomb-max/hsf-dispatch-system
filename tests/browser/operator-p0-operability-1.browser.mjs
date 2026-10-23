/* OPERATOR P0 OPERABILITY 1 — the screens, in Chrome.
 *
 *   Drivers & trucks draws its roster at once and shows, per driver, four separate truths: staffing
 *   for the day on ROUTES, training, phone, truck. Every driving driver has EDIT TRUCK / ADD TRUCK,
 *   including one with no truck row and one with a known capacity (9, 14).
 *   The truck sheet opens from that tab, shows the VIN field and the VIN-derived estimate block,
 *   which is labelled estimated and refuses to save without a VIN (7, 9).
 *   The crew control's closed line says USING n OF m COMMITTED · k CANNOT BE USED with the reason
 *   visible when opened, and USING ALL when all are used (4).
 *   320 px and 200% text: no sideways scroll on the roster or the sheet.
 *
 *   npx wrangler pages dev --port 8788
 *   CHROME_PATH=... node tests/browser/operator-p0-operability-1.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
let seq = 0;
const phone = () => '(555) 01' + String((++seq) % 10) + String(stamp).slice(-1) + '-' + String(3000 + seq).slice(-4);
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7732, count: 1 });
const driver = async (label) => { const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ P0B ' + label + ' ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 1, issue_device: true } }); return { id: d.data.driver_id, name: 'ZZ P0B ' + label + ' ' + stamp }; };
const yes = (d) => call('/api/operator/availability', { body: { date: DAY, driver_id: d.id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
const order = (k) => call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'p0b-' + stamp + k, customer_name: 'ZZ P0B' + k + ' Wrenfield ' + stamp,
  phone: phone(), address: (20 + seq * 3) + ' Wrenfield Ct ' + k + ' ' + stamp, service: 'STACKED', requested_date: DAY, time_window: '8:00am-6:00pm',
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });

const KNOWN = await driver('Known'), NONE = await driver('Notruck'), UNK = await driver('Unknown'), MAY = await driver('Maybe');
await call('/api/operator/availability', { body: { date: DAY, driver_id: MAY.id, response: 'MAYBE' } });
await giveTruck(call, KNOWN.id, { capacity_juniors: 2 });
await call('/api/operator/trucks', { body: { driver_id: UNK.id, year: '2016', make: 'Chevrolet', model: 'Silverado', capacity_evidence: 'UNKNOWN' } });
for (const d of [KNOWN, NONE, UNK]) await yes(d);
for (const k of ['1', '2', '3']) await order(k);
await call('/api/operator/crew-intent', { body: { date: DAY, mode: 'USE_ALL', include: [] } });

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; }
const text = (sel) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?(n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);
const geometry = () => js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1800);
await js(`(function(){
  var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='P0 '+Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
  return 'OPEN';})()`);
await wait(3500);
ok('the Operator opens', await waitFor(`document.querySelector('.tab')`, 20000));

/* The day on ROUTES is the day the roster's staffing column is for. */
await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
await waitFor(`document.getElementById('routeDate')`, 10000);
await js(`(function(){var d=document.getElementById('routeDate');if(d){d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change'));}return 1;})()`);
ok('the day opens with its plan', await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.getElementById('crewCtl')`, 60000));

console.log('\n== the crew control tells the truth while closed ==');
{
  const head = await text('#crewCtl > summary');
  ok('4 the closed line says USING 1 OF 3 COMMITTED · 2 CANNOT BE USED', /USING 1 OF 3 COMMITTED · 2 CANNOT BE USED/.test(head || ''), head);
  ok('  and still carries MINIMUM NEEDED and OWNER SELECTED', /MINIMUM NEEDED \d+ · OWNER SELECTED 3/.test(head || ''), head);
  await js(`document.querySelector('#crewCtl > summary').click()`);
  ok('opened: the headline sentence is the first thing', await waitFor(`document.querySelector('[data-crew-headline]') && /Using 1 of 3 committed drivers/.test(document.querySelector('[data-crew-headline]').textContent)`, 5000), await text('[data-crew-headline]'));
  const blockers = await js(`Array.from(document.querySelectorAll('[data-crew-blocker]')).map(function(li){return li.textContent;})`);
  ok('  each unusable driver is named with his reason, above the buttons', blockers.length === 2 && blockers.some((b) => /NO TRUCK ON FILE/.test(b)) && blockers.some((b) => /TRUCK CAPACITY UNKNOWN/.test(b)), blockers);
  const rows = await js(`Array.from(document.querySelectorAll('#crewCtl .crew-state')).map(function(n){return n.textContent;})`);
  ok('  the rows say "cannot be used", never "no truck size"', rows.some((r) => /cannot be used/.test(r)) && !rows.some((r) => /no truck size/i.test(r)), rows);
  await chrome.screenshot('p0-crew-390');
}

console.log('\n== Drivers & trucks: the roster draws at once, with four separate truths and a truck button for everyone ==');
await js(`(function(){var b=document.getElementById('moreBtn');if(b)b.click();return 1;})()`);
ok('MORE opens', await waitFor(`document.querySelector('[data-act="more-open"][data-id="drivers"]')`, 10000));
await js(`window.__hsfRosterTiming = null; document.querySelector('[data-act="more-open"][data-id="drivers"]').click()`);
ok('the roster is on screen: one card per driver, no table (walkthrough 2026-10-22, finding 4)', await waitFor(`document.querySelector('#rosterBody .roster-cards [data-roster-driver]') && !document.querySelector('#rosterBody table')`, 15000));
const timing = await js(`JSON.stringify(window.__hsfRosterTiming || {})`);
const tm = JSON.parse(timing || '{}');
ok('14 the roster became usable inside two seconds (' + tm.table_ms + ' ms)', Number.isFinite(tm.table_ms) && tm.table_ms < 2000, tm);
ok('  staffing, phones and trucks filled in after it, none holding it back', await waitFor(`window.__hsfRosterTiming && window.__hsfRosterTiming.trucks_ms !== null && window.__hsfRosterTiming.staffing_ms !== null`, 15000), await js(`JSON.stringify(window.__hsfRosterTiming)`));
{
  const labels = await js(`Array.from(document.querySelectorAll('#rosterBody [data-roster-driver] .roster-facts dt')).map(function(h){return h.textContent;})`);
  ok('  staffing and training are two separate lines on each card', labels.some((h) => /^Staffing/.test(h)) && labels.includes('Training'), labels.slice(0, 6));
  const row = (id) => js(`(function(){var tr=document.querySelector('[data-roster-driver=${JSON.stringify(id)}]');if(!tr)return null;return {s:tr.querySelector('[data-staff-for]').textContent,tr:tr.querySelector('[data-truck-for]').textContent,btn:!!tr.querySelector('[data-act="fix-truck"]'),label:(tr.querySelector('[data-act="fix-truck"]')||{}).textContent||null};})()`);
  const k = await row(KNOWN.id), n = await row(NONE.id), u = await row(UNK.id);
  ok('  the committed drivers read COMMITTED (YES) for this day', k && /COMMITTED \(YES\)/.test(k.s) && n && /COMMITTED \(YES\)/.test(n.s), { k, n });
  const my = await row(MAY.id);
  ok('  a MAYBE is an answer and not a yes: never NOT ASKED, never COMMITTED', my && /MAYBE/.test(my.s) && /NOT COMMITTED/.test(my.s) && !/NOT ASKED|COMMITTED \(YES\)/.test(my.s), my);
  ok('9 EDIT TRUCK is on the row of a driver whose capacity is known', k && k.btn && /EDIT TRUCK/.test(k.label), k);
  ok('9 and on the row of a driver with NO truck on file', n && n.btn && /NO TRUCK/.test(n.tr), n);
  ok('9 and on the row of a driver whose truck is UNKNOWN', u && u.btn && /CAPACITY UNKNOWN/.test(u.tr), u);
  const cards = await js(`Array.from(document.querySelectorAll('[data-truck-card]')).map(function(c){return {id:c.getAttribute('data-truck-card'),btn:(c.querySelector('[data-act="fix-truck"]')||{}).textContent||null};})`);
  ok('9 every driving driver has a truck card with EDIT TRUCK or ADD TRUCK', [KNOWN.id, NONE.id, UNK.id].every((id) => cards.some((c) => c.id === id && c.btn)), cards.filter((c) => [KNOWN.id, NONE.id, UNK.id].includes(c.id)));
  ok('  the driver with no truck is offered ADD TRUCK', cards.some((c) => c.id === NONE.id && /ADD TRUCK/.test(c.btn)), cards.find((c) => c.id === NONE.id));
}
await chrome.screenshot('p0-roster-390');
for (const w of [320, 375]) {
  await chrome.setViewport(w, 844); await wait(500);
  const L = await geometry();
  ok(w + 'px roster: no sideways scroll', L.sw <= L.vw + 1, L);
  await chrome.screenshot('p0-roster-' + w);
}
await chrome.setViewport(390, 844);

console.log('\n== the truck sheet, from this tab, for a driver with no truck row ==');
await js(`document.querySelector('[data-roster-driver=${JSON.stringify(NONE.id)}] [data-act="fix-truck"]').click()`);
ok('the sheet opens', await waitFor(`document.getElementById('t_vin') && document.getElementById('vinEstimate')`, 10000));
{
  ok('7 the estimate block says estimated, not measured, and asks for the VIN first', /estimated, not measured/i.test(await text('#vinEstimate summary')) && /Type the VIN above first/.test(await text('#vinEstimate')), await text('#vinEstimate'));
  ok('  the sheet never offers OBSERVED or a measured label as a choice', !(await js(`/OBSERVED|MEASURED\b|MODEL ESTIMATE/.test(document.getElementById('vinEstimate').textContent) || !!document.querySelector('#vinEstimate select')`)));
  await js(`document.getElementById('vinEstimate').open = true; document.getElementById('t_cap').value = '2.5'; document.getElementById('t_basis').value = 'test basis';`);
  for (const w of [320]) {
    await chrome.setViewport(w, 844); await wait(400);
    const L = await geometry();
    ok(w + 'px truck sheet: no sideways scroll', L.sw <= L.vw + 1, L);
    await chrome.screenshot('p0-truck-sheet-' + w);
    await js(`document.documentElement.style.fontSize='32px'`); await wait(500);
    const L2 = await geometry();
    ok(w + 'px at 200% text: still no sideways scroll', L2.sw <= L2.vw + 1, L2);
    await chrome.screenshot('p0-truck-sheet-' + w + '-200');
    await js(`document.documentElement.style.fontSize=''`); await wait(300);
  }
  await chrome.setViewport(390, 844);
  /* Saving an estimate with no VIN is refused by the sheet itself. */
  const before = (await call('/api/operator/trucks')).data.drivers.find((r) => r.driver_id === NONE.id);
  await js(`(function(){var b=Array.from(document.querySelectorAll('button')).find(function(x){return /SAVE TRUCK/.test(x.textContent);});if(b)b.click();return 1;})()`);
  await wait(1500);
  const after = (await call('/api/operator/trucks')).data.drivers.find((r) => r.driver_id === NONE.id);
  ok('7 without a VIN the estimate is not saved: no truck row was created with a capacity', !(after && after.profile && after.profile.capacity_evidence === 'ESTIMATED'), after && after.profile);
  ok('  and the server state is unchanged from before the tap', JSON.stringify(before && before.profile) === JSON.stringify(after && after.profile));
}

console.log('\n== a truck with real evidence is never offered a VIN estimate ==');
await js(`(function(){var c=document.querySelector('[data-sheet-cancel]');if(c)c.click();return 1;})()`);
ok('the sheet closes', await waitFor(`!document.getElementById('t_vin')`, 5000));
await js(`document.querySelector('[data-roster-driver=${JSON.stringify(KNOWN.id)}] [data-act="fix-truck"]') && document.querySelector('[data-roster-driver=${JSON.stringify(KNOWN.id)}] [data-act="fix-truck"]').click()`);
ok('the sheet opens for the driver whose truck is OBSERVED', await waitFor(`document.getElementById('t_vin') && document.getElementById('vinEstimateHeld')`, 10000));
ok('7 and it offers no VIN-derived estimate over proven evidence', !(await js(`!!document.getElementById('vinEstimate') || !!document.getElementById('t_cap')`)) && /outranks a VIN-derived estimate/.test(await text('#vinEstimateHeld')), await text('#vinEstimateHeld'));

console.log('\n== after a usable truck for everyone, the control says USING ALL ==');
await giveTruck(call, NONE.id, { capacity_juniors: 2 });
await giveTruck(call, UNK.id, { capacity_juniors: 2 });
await wait(800);
await js(`(function(){var b=document.getElementById('moreBtn');if(b)b.click();return 1;})()`);
await wait(600);
await js(`(function(){var t=document.querySelector('.tab[data-screen="today"]');if(t)t.click();return 1;})()`);
await wait(800);
await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
await waitFor(`document.getElementById('routeDate')`, 10000);
await js(`(function(){var d=document.getElementById('routeDate');if(d){d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change'));}return 1;})()`);
ok('4 the closed line now says USING ALL 3 COMMITTED', await waitFor(`document.querySelector('#crewCtl > summary') && /USING ALL 3 COMMITTED/.test(document.querySelector('#crewCtl > summary').textContent)`, 60000), await text('#crewCtl > summary'));

chrome.close();
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
