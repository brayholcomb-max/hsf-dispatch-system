/* SAT-CREW — THE OWNER'S CREW CONTROL, AT 390px (2026-09-29).
 *
 * One control on the Saturday plan: MINIMUM NEEDED n · OWNER SELECTED m, USE ALL COMMITTED / CHEAPEST
 * CREW, each committed driver in or out, OWNER OUT BY and the projected owner-out time. This suite does
 * exactly what Lyle will do on Saturday: open the day, select all three committed drivers, re-plan, and
 * read the projected owner-out time — and checks the screen says what the server planned.
 *
 *   node tests/browser/owner-crew.browser.mjs          (needs the dev server; API= to point elsewhere)
 */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, o = {}) => { const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
  headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().then((j) => (j && j.data !== undefined ? j.data : j)).catch(() => null) }; };

if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

/* ---- the day: three committed drivers, four Juniors; the cheapest plan needs fewer ---- */
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 4410, count: 1 });
const stamp = String(Date.now()).slice(-5);
const DRV = [];
for (const [i, name] of ['ZZ Crew Arlo Pinewood', 'ZZ Crew Bram Oakhurst', 'ZZ Crew Cole Ashgrove'].entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 01' + (i + 6) + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2.5, evidence_note: 'UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  DRV.push(id);
}
for (let i = 0; i < 4; i++) {
  await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'crew-ui-' + stamp + '-' + i,
    customer_name: 'ZZ Crew Patron ' + i, phone: '(555) 019-' + String(1000 + Number(stamp.slice(-3)) + i).slice(-4),
    address: (400 + i * 17) + ' Invented Crewline Rd, Cumming', service: 'STACKED', requested_date: DAY,
    time_window: '8:00am-6:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
ok('setup: three committed drivers and four deliveries', DRV.every(Boolean), DRV);
const before = (await api('/api/operator/plan?date=' + DAY)).data || {};
const usedBefore = ((before.plan && before.plan.assignments) || []).filter((a) => (a.stops || []).length).length;
ok('setup: the cheapest plan uses fewer than three', usedBefore > 0 && usedBefore < 3, usedBefore);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const text = (sel) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?(n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);
const shots = [];

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1800);
await js(`(function(){
  var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='Crew '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
  return 'OPEN';})()`);
await wait(3500);
await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
await waitFor(`document.getElementById('routeDate')`, 10000);
await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change'));return 1;})()`);
ok('the day opens with its plan', await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.querySelector('#wsPlan .plan-driver')`, 60000));

/* ---- 1. the control is there, one line, both numbers ---- */
ok('the crew control is on the plan', await waitFor(`document.getElementById('crewCtl')`, 30000));
const head0 = await text('#crewCtl > summary');
ok('  it says MINIMUM NEEDED ' + usedBefore + ' and who decides the crew', new RegExp('MINIMUM NEEDED ' + usedBefore + ' · OWNER SELECTED HSF DECIDES').test(head0 || ''), head0);
eq('  it is one control, not a screen (closed until opened)', await js(`document.getElementById('crewCtl').open`), false);
shots.push(await chrome.screenshot('owner-crew-390-closed'));

/* ---- 2. select all three committed, re-plan ---- */
await js(`(function(){document.querySelector('#crewCtl > summary').click();return 1;})()`);
ok('tapping it opens it', await waitFor(`document.getElementById('crewCtl').open`, 5000));
eq('  every committed driver is listed with a choice', await js(`document.querySelectorAll('#crewCtl [data-crew-driver]').length`), 3);
await js(`(function(){var b=document.querySelector('#crewCtl [data-act="crew-mode"][data-mode="USE_ALL"]');b.click();return 1;})()`);
ok('USE ALL COMMITTED re-plans: OWNER SELECTED 3', await waitFor(`/OWNER SELECTED 3/.test(document.querySelector('#crewCtl > summary').textContent)`, 60000),
  await text('#crewCtl > summary'));
ok('  the plan on screen has all three drivers', await waitFor(`document.querySelectorAll('#wsPlan .plan-driver').length === 3`, 30000),
  await js(`document.querySelectorAll('#wsPlan .plan-driver').length`));
const env1 = (await api('/api/operator/plan?date=' + DAY)).data || {};
eq('  and so does the server’s plan', ((env1.plan && env1.plan.assignments) || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id).sort(), DRV.slice().sort());
ok('  the control stays open after the re-plan', await js(`document.getElementById('crewCtl').open`));
ok('  and says what the extra drivers buy and cost', /extra driver/.test((await text('#crewCtl .crew-says')) || ''), await text('#crewCtl .crew-says'));

/* ---- 3. OWNER OUT BY, then read the projected owner-out time ---- */
await js(`(function(){var i=document.querySelector('#crewCtl [data-crew-out]');i.value='10:15';i.dispatchEvent(new Event('input'));i.dispatchEvent(new Event('change'));return 1;})()`);
await js(`(function(){document.querySelector('#crewCtl [data-act="crew-save"]').click();return 1;})()`);
ok('SAVE & RE-PLAN: the projected owner-out time is shown against 10:15', await waitFor(`/OWNER OUT BY 10:15 AM/.test((document.querySelector('[data-crew-projected]')||{}).textContent||'')`, 60000),
  await text('[data-crew-projected]'));
const env2 = (await api('/api/operator/plan?date=' + DAY)).data || {};
const projected = await text('[data-crew-projected]');
ok('  the time on screen is the server’s projected owner-out time', !!(env2.crew && env2.crew.owner_out.projected_at && projected.includes(env2.crew.owner_out.projected_at)),
  { screen: projected, server: env2.crew && env2.crew.owner_out });
eq('  the crew is still all three', env2.crew && env2.crew.owner_selected, 3);
ok('  and a late load, if any, is explained on screen', env2.crew.owner_out.met !== false ||
  (await js(`document.querySelectorAll('#crewCtl .crew-late li').length`)) === env2.crew.owner_out.late_loads.length, env2.crew.owner_out);
console.log('   projected: ' + projected);
shots.push(await chrome.screenshot('owner-crew-390-open'));

/* ---- 4. it fits a phone ---- */
const layout = () => js(`(function(){var vw=document.documentElement.clientWidth,over=[];var c=document.getElementById('crewCtl');
  if(!c)return {vw:vw,sw:document.documentElement.scrollWidth,over:['no control']};
  [].slice.call(c.querySelectorAll('*')).concat([c]).forEach(function(e){if(e.offsetParent===null)return;var r=e.getBoundingClientRect();
    if(r.width>1&&(r.right>vw+1||r.left<-1))over.push((e.textContent||e.tagName).trim().slice(0,30)||e.tagName);});
  var clipped=[].slice.call(c.querySelectorAll('button,select')).some(function(b){return b.scrollWidth>b.clientWidth+2;});
  var small=[].slice.call(c.querySelectorAll('button,select,input')).filter(function(b){return b.offsetParent!==null&&b.getBoundingClientRect().height<40;}).length;
  return {vw:vw,sw:document.documentElement.scrollWidth,over:over.slice(0,4),clipped:clipped,small:small};})()`);
for (const w of [390, 320]) {
  await chrome.setViewport(w, 844); await wait(900);
  const L = await layout();
  eq(w + 'px: no sideways scroll', L.sw <= L.vw + 1, true);
  eq('  nothing in the control overflows', L.over, []);
  eq('  no button or choice is clipped', L.clipped, false);
  eq('  every control is big enough to tap', L.small, 0);
  shots.push(await chrome.screenshot('owner-crew-' + w));
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='200%'`); await wait(900);
{
  const L = await layout();
  eq('390px at 200% text: no sideways scroll', L.sw <= L.vw + 1, true);
  eq('  nothing overflows', L.over, []);
  shots.push(await chrome.screenshot('owner-crew-390-200'));
}
await js(`document.documentElement.style.fontSize=''`);

/* ---- 5. back to the cheapest crew, from the same control ---- */
await js(`(function(){var b=document.querySelector('#crewCtl [data-act="crew-mode"][data-mode="DEFAULT"]');b.click();return 1;})()`);
ok('CHEAPEST CREW goes back to HSF deciding', await waitFor(`/OWNER SELECTED HSF DECIDES/.test(document.querySelector('#crewCtl > summary').textContent)`, 60000),
  await text('#crewCtl > summary'));
await api('/api/operator/crew-intent', { body: { date: DAY, mode: 'DEFAULT' } });
await chrome.close();
console.log('\nartifacts: ' + shots.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
