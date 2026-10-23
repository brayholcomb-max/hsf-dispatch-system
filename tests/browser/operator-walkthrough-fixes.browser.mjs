/* OPERATOR WALKTHROUGH FIXES 1 IN A REAL BROWSER (Operator 5.0H.142.0), on a phone first: 390 x 844, then 200% text.
 *
 * From the 2026-10-22 screen-by-screen walkthrough (~/Desktop/HSF_WALKTHROUGH/2026-10-22/FINDINGS.md):
 *   5   recording driver answers on the drivers sheet and tapping Done brings the day up to date (no reopen), and the
 *       corner Refresh really re-reads the day;
 *   6   PICK THE TRUCK shows what each truck carries;
 *   small  a driver who said yes and is not in the plan gets "TELL <HIM> HE ISN'T NEEDED"; I TOLD HIM releases him and the
 *       item goes;
 *   4   Drivers & trucks is one card per driver: full name, phone, EVERY truck with what it carries; no table, nothing
 *       sideways at 390 px or at 200% text.
 * Screenshots: opfix-* in tests/browser/artifacts.
 *
 *   API=http://127.0.0.1:8819 HSF_CHROME_PREFIX=hsf-opfix- node tests/browser/operator-walkthrough-fixes.browser.mjs */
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
  console.log('\nNOT RUN - no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 6177, count: 1 });

const driver = async (first) => {
  const name = first + ' Zzopfix ' + tail;
  const r = (await api('/api/operator/drivers', { body: { display_name: name, phone: '(555) 01' + (first.length % 10) + '-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
  return { id: r.driver_id, name, first };
};
const truck = async (d, extra) => {
  const r = await api('/api/operator/trucks', { body: { driver_id: d.id, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Operator walkthrough-fixes fixture. Not a real measurement.', ...extra } });
  return r.data && (r.data.truck_id || (r.data.truck && r.data.truck.id));
};
const yes = (d) => api('/api/operator/outreach', { body: { date: DAY, driver_id: d.id, action: 'answer', answer: 'YES', said: 'yes all day' } });

const JAKE = await driver('Jake'), MASON = await driver('Mason'), ETHAN = await driver('Ethan');
await truck(JAKE, { name: 'Truck', year: '2014', make: 'Ford', model: 'F-150', capacity_juniors: 2 });
await truck(JAKE, { add: true, name: "Dad's Silverado", year: '2018', make: 'Chevrolet', model: 'Silverado 1500', capacity_juniors: 3 });
await truck(MASON, { year: '2016', make: 'Toyota', model: 'Tacoma' });
await truck(ETHAN, { year: '2015', make: 'Ram', model: '1500' });
await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'opfix-' + stamp, customer_name: 'Pat Zzopfix' + tail,
  phone: '(555) 039-' + tail, address: '31 Invented Opfix Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
  expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN - no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const text = (sel) => js(`(function(){var n=document.querySelector(${J(sel)});return n?(n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);
const sideways = () => js(`(function(){var d=document.documentElement;return {sw:d.scrollWidth,vw:d.clientWidth,bad:d.scrollWidth>d.clientWidth+1};})()`);
async function big(on) { await js(`document.documentElement.style.fontSize=${J(on ? '32px' : '')};1`); await wait(600); }
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await chrome.openOperatorDay(date);
  return waitFor(`document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${J(date)} && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
const inAvail = (name) => `(document.getElementById('wsAvail').textContent || '').indexOf(${J(name)}) !== -1`;

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1800);
/* The same sign-in every Operator suite does on this base: enrol with the local owner secret and a PIN. */
await js(`(function(){
  var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    document.getElementById('deviceLabel').value='Opfix '+Date.now();
    var np=document.getElementById('newPin'); if(np) np.value='3131';
    document.getElementById('secretInput').value=${J(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
  return 'OPEN';})()`);
ok('signed in', await chrome.waitForOperator('open', 30000));

console.log('\n== 5. Done on the drivers sheet brings the day up to date ==');
ok('the day opens at 390 px', await openDay(DAY));
await chrome.screenshot('opfix-05-workspace-before-390');
ok('  nobody has said yes yet', !(await js(inAvail(JAKE.name))) && !(await js(inAvail(MASON.name))));
await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${J(DAY)});b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);
ok('the drivers sheet opens', await waitFor(`document.getElementById('opSheet') && document.getElementById('sheetBody') && !/Loading/.test(document.getElementById('sheetBody').textContent)`, 20000));
/* Jake's and Mason's answers are recorded while the sheet is open (as Bray does from their texts). */
eq('  two answers recorded', [(await yes(JAKE)).status, (await yes(MASON)).status], [200, 200]);
await chrome.screenshot('opfix-05-drivers-sheet-390');
await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]')||[].find.call(document.querySelectorAll('#opSheet button'),function(b){return /^Done$/.test(b.textContent.trim());});if(c)c.click();return !!c;})()`);
ok('Done: the sheet closes', await waitFor(`!document.getElementById('opSheet')`, 5000));
ok('  and the day shows both answers without being reopened', await waitFor(`${inAvail(JAKE.name)} && ${inAvail(MASON.name)}`, 20000), await text('#wsAvail'));
await chrome.screenshot('opfix-05-workspace-after-done-390');

console.log('\n== 5. the corner Refresh re-reads the day ==');
eq('Ethan says yes from somewhere else (another phone)', (await yes(ETHAN)).status, 200);
await wait(500);
ok('  not on this screen yet', !(await js(inAvail(ETHAN.name))));
await js(`document.getElementById('reload').click();1`);
ok('Refresh: Ethan is on the day', await waitFor(inAvail(ETHAN.name), 20000), await text('#wsAvail'));

console.log('\n== 6. PICK THE TRUCK says what each truck carries ==');
const PICK = `document.querySelector('#wsAttn [data-act="day-truck-open"][data-id=${J(JAKE.id)}]')`;
ok('Jake has two trucks: the day asks which', await waitFor(PICK, 40000), await text('#wsAttn'));
await js(`${PICK}.click();1`);
ok('the sheet opens', await waitFor(`document.querySelector('[data-day-truck-sheet=${J(JAKE.id)}]')`, 10000));
const caps = await js(`[].map.call(document.querySelectorAll('[data-day-truck-sheet] .trkpick-opt'),function(b){return b.textContent.replace(/\\s+/g,' ').trim();})`);
ok('  each truck with what it carries', caps.length === 2 && caps.some((c) => /F-150|Truck/.test(c) && /carries 2 Juniors/.test(c)) &&
  caps.some((c) => /Silverado/.test(c) && /carries 3 Juniors/.test(c)), caps);
await chrome.screenshot('opfix-06-pick-the-truck-390');
await big(true);
eq('  200% text: nothing sideways', (await sideways()).bad, false);
await chrome.screenshot('opfix-06-pick-the-truck-390-200');
await big(false);
await js(`(function(){var b=[].find.call(document.querySelectorAll('[data-day-truck-sheet] .trkpick-opt'),function(x){return /Silverado/.test(x.textContent);});if(b)b.click();return 1;})()`);
ok('  the Silverado is picked', await waitFor(`!document.getElementById('opSheet')`, 10000));
await wait(1500);
const pick = ((((await api('/api/operator/day-truck?date=' + DAY)).data || {}).drivers || []).find((d) => d.driver_id === JAKE.id)) || {};
eq('  recorded as the Operator\'s choice', [pick.state, pick.chosen_by], ['CHOSEN', 'OPERATOR_CHOSE']);

console.log('\n== a yes the plan does not use is told so ==');
const NN = `document.querySelector('#wsAttn [data-act="tell-not-needed"]')`;
ok('one Junior, three drivers who said yes: the plan uses one, and the others get "TELL ... HE ISN\'T NEEDED"',
  await waitFor(NN, 60000), await text('#wsAttn'));
const nnIds = await js(`[].map.call(document.querySelectorAll('#wsAttn [data-act="tell-not-needed"]'),function(b){return b.getAttribute('data-id');})`);
const nnLabels = await js(`[].map.call(document.querySelectorAll('#wsAttn [data-act="tell-not-needed"]'),function(b){return b.textContent.trim();})`);
ok('  never a blocker, and in plain words', nnLabels.every((l) => /^TELL [A-Z]+ HE ISN.T NEEDED$/.test(l)), nnLabels);
await js(`${NN}.scrollIntoView({block:'center'});1`); await wait(300);
await chrome.screenshot('opfix-small-tell-not-needed-390');
const who = nnIds[0];
await js(`${NN}.click();1`);
ok('the sheet holds the words', await waitFor(`document.querySelector('[data-not-needed-text]')`, 10000));
ok('  "it turns out we won\'t need you", no em dash', /won.t need you/.test(await text('[data-not-needed-text]')) && !/—/.test(await text('[data-not-needed-text]')), await text('[data-not-needed-text]'));
await chrome.screenshot('opfix-small-tell-not-needed-sheet-390');
await js(`document.querySelector('[data-act="not-needed-told"]').click();1`);
ok('I TOLD HIM: the sheet closes', await waitFor(`!document.getElementById('opSheet')`, 10000));
ok('  and his item is gone', await waitFor(`!document.querySelector('#wsAttn [data-act="tell-not-needed"][data-id=${J(who)}]')`, 30000));
const av = ((((await api('/api/operator/assignment-board?date=' + DAY)).data || {}).drivers || []).find((d) => d.driver_id === who)) || {};
ok('  he is no longer a yes the plan counts on', av.availability !== 'YES', av.availability);

console.log('\n== 4. Drivers & trucks: one card per driver ==');
await js(`(function(){var b=document.getElementById('moreBtn');if(b)b.click();return 1;})()`);
await waitFor(`document.querySelector('[data-act="more-open"][data-id="drivers"]')`, 10000);
await js(`document.querySelector('[data-act="more-open"][data-id="drivers"]').click();1`);
ok('the roster is cards, with no table', await waitFor(`document.querySelector('#rosterBody [data-roster-driver]') && !document.querySelector('#rosterBody table')`, 20000));
const JCARD = `document.querySelector('[data-roster-driver=${J(JAKE.id)}]')`;
ok('  Jake\'s card lists BOTH trucks with what each carries', await waitFor(`${JCARD} && ${JCARD}.querySelectorAll('.roster-truck').length === 2`, 20000),
  await js(`(${JCARD}||{}).textContent`));
const jt = await js(`[].map.call(${JCARD}.querySelectorAll('.roster-truck'),function(t){return t.textContent.replace(/\\s+/g,' ').trim();})`);
ok('  "carries 2 Juniors" and "carries 3 Juniors"', jt.some((t) => /carries 2 Juniors/.test(t)) && jt.some((t) => /Silverado/.test(t) && /carries 3 Juniors/.test(t)), jt);
ok('  and which truck he is bringing on his day', /bringing\s+Dad.s Silverado|bringing\s+2018 Chevrolet Silverado/.test(await js(`${JCARD}.textContent.replace(/\\s+/g,' ')`)),
  await js(`${JCARD}.textContent.replace(/\\s+/g,' ')`));
ok('  his full name and his phone', await js(`${JCARD}.querySelector('.roster-name').textContent === ${J(JAKE.name)} && /^555-01\\d-\\d{4}$/.test(${JCARD}.querySelector('.roster-phone').textContent)`));
const geo = await js(`(function(){var c=${JCARD}.getBoundingClientRect();var n=${JCARD}.querySelector('.roster-name').getBoundingClientRect();return {w:Math.round(c.width),nameH:Math.round(n.height)};})()`);
ok('  the card is full width and the name is one line (not "Etha n Broo ks")', geo.w >= 300 && geo.nameH < 40, geo);
eq('390 px: nothing sideways', (await sideways()).bad, false);
await js(`${JCARD}.scrollIntoView({block:'start'});1`);
await chrome.screenshot('opfix-04-drivers-trucks-390');
await big(true);
await wait(400);
eq('200% text: nothing sideways', (await sideways()).bad, false);
const pillH = await js(`(function(){var p=${JCARD}.querySelector('[data-staff-for] .pill');if(!p)return null;var r=p.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)};})()`);
ok('  200%: the staffing answer is never squeezed to a letter per line', !pillH || pillH.w >= 120, pillH);
const nameH2 = await js(`(function(){var n=${JCARD}.querySelector('.roster-name');var r=n.getBoundingClientRect();var lh=parseFloat(getComputedStyle(n).lineHeight)||40;return Math.round(r.height/lh);})()`);
ok('  his name wraps at most to two lines at 200%', nameH2 <= 2, nameH2);
await js(`${JCARD}.scrollIntoView({block:'start'});1`);
await chrome.screenshot('opfix-04-drivers-trucks-390-200');
await big(false);

chrome.close();
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
