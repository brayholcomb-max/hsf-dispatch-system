/* OWNER REVIEW, ROUND 2 (owner-review-train-3, Operator 5.0H.118; Bray's review of 2026-10-08).
 *
 *   Header      alerts, the name, MORE and LOCK live in ONE small Menu button; the header is otherwise a back
 *               button (on every screen that is not TODAY) and the name of the app.
 *   Day screen  the date has a line of its own, Refresh is a quiet control in the corner (never against the
 *               date pill); "Who's available?" is a clean list: the name, the answer, the hours.
 *   Plan map    the review shows the day on a map above the stops. With no street-map key it is a drawn map:
 *               one colour per driver, a numbered pin for every stop (the same numbers as the list below), a B
 *               for the barn, no lines between pins. It never blocks the plan, folds to full width at 320, and
 *               HIDE MAP / MAP still works. A day with nothing placed on file draws nothing at all.
 *
 *   node tests/browser/owner-review-round2.browser.mjs     (needs the dev server; no Maps key on it) */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN: no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/* Does this dev server carry a street-map key? (booleans only; the value is never read.) */
const KEYED = JSON.stringify((await api('/api/operator/system-status')).data || {}).indexOf('"browser_key_present":true') !== -1;

/* ---- two drivers, each with a small truck, and six geocoded orders on a day that is provably empty; a
   second day with an order that has NO place on file ---- */
const [day, bareDay] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7650, count: 2 });
const NAMES = [['Ava Brooks', '14 Hollow Creek Rd, Cumming'], ['Mason Hill', '48 Orchard Way, Cumming'], ['Ella Foster', '9 Barn Court, Cumming'],
  ['Grant Sullivan', '120 Pine Ridge Dr, Cumming'], ['Hannah Pierce', '77 Field Rd, Canton'], ['Nancy Ellison', '31 Maple Ct, Alpharetta']];
const DRIVERS = [['Jake Turner', '08:00'], ['Luke Carter', '08:30']];
const driverIds = [];
for (const [n, start] of DRIVERS) {
  const d = await api('/api/operator/drivers', { body: { display_name: n + ' ' + String(stamp).slice(-4), phone: '(555) 011-' + String(stamp + driverIds.length).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false } });
  await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Round 2 fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: d.data.driver_id, response: 'YES', requested_start: start, estimated_end: '17:30' } });
  driverIds.push(d.data.driver_id);
}
const ids = [];
for (let i = 0; i < NAMES.length; i++) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'r2-' + stamp + '-' + i,
    customer_name: NAMES[i][0] + ' R2' + String(stamp).slice(-3), phone: '(555) 012-' + String(stamp + i).slice(-4), address: NAMES[i][1],
    service: 'STACKED', requested_date: day, source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ids.push(o.data.order_id);
}
const bare = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'r2b-' + stamp, customer_name: 'Wade Corbin R2' + String(stamp).slice(-3),
  phone: '(555) 012-' + String(stamp + 9).slice(-4), address: '5 Plain Rd, Cumming', service: 'STACKED', requested_date: bareDay,
  source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
await api('/api/operator/availability', { body: { date: bareDay, driver_id: driverIds[0], response: 'YES' } });
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'r2_' + stamp } });
await api('/api/operator/test-geocode', { body: { date: day, order_ids: ids } });
await api('/api/operator/suggest-assignments', { body: { date: bareDay, write_key: 'r2b_' + stamp } });

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN: no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const vis = (sel) => `(function(){ var n=document.querySelector(${JSON.stringify(sel)}); if(!n) return false; var r=n.getBoundingClientRect(); var cs=getComputedStyle(n);
  return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden'; })()`;

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1500);
await js(`(function(){var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    document.getElementById('deviceLabel').value='R2 '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
await wait(1500);

console.log('\n== the header: a back button, the name of the app, ONE Menu button ==');
{
  await js(`document.querySelector('.tab[data-screen="today"]').click()`); await wait(1500);
  ok('on TODAY the closed header shows the app name and one Menu button, no Back', await js(vis('#menuBtn')) && !(await js(vis('#backBtn'))) && /Operator/.test(await js(`document.querySelector('.bar-id').textContent`)));
  ok('  and none of Alerts, MORE, LOCK or the signed-in name is on the screen',
    !(await js(vis('#alertsBtn'))) && !(await js(vis('#moreBtn'))) && !(await js(vis('#lockBtn'))) && !(await js(vis('#barIdentity'))));
  await js(`document.getElementById('menuBtn').click()`);
  ok('the Menu opens one small panel: who is signed in, Alerts, MORE (and LOCK when this phone has one)',
    await waitFor(`${vis('#barMenu')} && ${vis('#alertsBtn')} && ${vis('#moreBtn')} && ${vis('#barIdentity')} && /Bray|Lyle|Admin|Signed/.test(document.getElementById('barIdentity').textContent)`, 8000));
  ok('  with aria-expanded on the button', (await js(`document.getElementById('menuBtn').getAttribute('aria-expanded')`)) === 'true');
  await chrome.screenshot('r2-menu-open-390');
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  ok('Escape closes it', await waitFor(`!${vis('#barMenu')}`, 5000));
  await js(`document.getElementById('menuBtn').click()`);
  await js(`document.querySelector('#main').click()`);
  ok('a tap outside closes it', await waitFor(`!${vis('#barMenu')}`, 5000));
  await js(`document.getElementById('menuBtn').click(); document.getElementById('moreBtn').click()`);
  ok('choosing MORE closes the menu and opens MORE, with a Back button', await waitFor(`!${vis('#barMenu')} && /More/.test((document.querySelector('#main h2')||{}).textContent||'') && ${vis('#backBtn')}`, 8000));
  await js(`document.getElementById('backBtn').click()`);
  ok('  Back from MORE goes to TODAY (no Back on TODAY)', await waitFor(`!!document.getElementById('needsBody') && !${vis('#backBtn')}`, 8000));
  await js(`document.querySelector('.tab[data-screen="orders"]').click()`); await wait(1000);
  ok('on ORDERS there is a Back button, and it returns to TODAY', await js(vis('#backBtn')));
  await js(`document.getElementById('backBtn').click()`);
  ok('  back on TODAY', await waitFor(`!!document.getElementById('needsBody')`, 8000));
  for (const [w, h, big] of [[320, 700, false], [320, 700, true]]) {
    await chrome.setViewport(w, h);
    if (big) await js(`document.documentElement.style.fontSize='32px'`);
    await wait(500);
    await js(`document.querySelector('.tab[data-screen="orders"]').click()`); await wait(800);
    const g = await js(`(function(){ var b=document.querySelector('.bar'); var br=b.getBoundingClientRect(); var kids=[].slice.call(b.children).filter(function(k){ return k.getBoundingClientRect().width>0 && getComputedStyle(k).position!=='absolute'; });
      var over=0; for (var i=0;i<kids.length;i++) for (var j=i+1;j<kids.length;j++){ var x=kids[i].getBoundingClientRect(), y=kids[j].getBoundingClientRect();
        if (x.left<y.right-1 && y.left<x.right-1 && x.top<y.bottom-1 && y.top<x.bottom-1) over++; }
      return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, overlaps: over, right: Math.round(br.right) }; })()`);
    ok('@' + w + (big ? ' at 200% text' : '') + ': the header fits, nothing overlaps, no sideways scroll', g.sw <= g.vw + 1 && g.overlaps === 0, g);
    await js(`document.documentElement.style.fontSize=''`);
  }
  await chrome.setViewport(390, 844);
  await js(`document.querySelector('.tab[data-screen="today"]').click()`); await wait(800);
}

async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await js(`document.querySelector('.tab[data-screen="today"]').click()`); await wait(1800);
  await js(`(function(){ var s=document.querySelector('[data-act="stage-go"]')||document.querySelector('[data-act="go-routes"]'); if(s) s.click(); return 1; })()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');if(!d)return 0;d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 40000);
}

console.log('\n== the day screen: the date on its own line, a quiet Refresh, a clean list of who is available ==');
{
  ok('the day opens', await openDay(day));
  const g = await js(`(function(){ var r=function(s){ var n=document.querySelector(s); if(!n) return null; var b=n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) }; };
    return { title: r('#dayTitle'), date: r('#routeDate'), refresh: r('#reload'), refreshCls: (document.getElementById('reload')||{}).className, back: r('.dayhead > .backlink'),
      backShown: !!document.querySelector('.dayhead > .backlink') && getComputedStyle(document.querySelector('.dayhead > .backlink')).display !== 'none',
      sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
  ok('the date pill is on a line of its own, below the title', g.date && g.title && g.date.top >= g.title.bottom - 1, g);
  ok('  and Refresh is not beside it (it is in the corner of the title row)', g.refresh && g.date && g.refresh.bottom <= g.date.top + 1 && g.refresh.right >= g.vw - 40, g);
  ok('  Refresh is still a quiet link and still a 44pt target', g.refreshCls === 'dayhead-refresh' && g.refresh.h >= 44, g);
  ok('  the page has one Back (the header’s); the in-body link is kept in the DOM, not drawn', !g.backShown && !!g.back, g);
  ok('  nothing scrolls sideways', g.sw <= g.vw + 1, g);
  const list = await js(`(function(){ var li=[].slice.call(document.querySelectorAll('#wsAvail li.avl-yes')); return li.map(function(l){ return { name: (l.querySelector('.avl-name')||{}).textContent||'', status: (l.querySelector('.avl-status')||{}).textContent||'', hours: (l.querySelector('.avl-until')||{}).textContent||'' }; }); })()`);
  ok('Who’s available? lists each driver: name, answer, hours', list.length === 2 && list.every((x) => x.name && x.status === 'YES' && /\d{1,2}:\d{2} (AM|PM)/.test(x.hours)), list);
  ok('  the hours say both ends (from, until) and a name is on each line', list.every((x) => /until|done by/.test(x.hours)) && list.some((x) => /Jake Turner/.test(x.name)) && list.some((x) => /Luke Carter/.test(x.name)), list);
  await chrome.screenshot('r2-day-390');
  await chrome.setViewport(320, 700); await wait(400);
  const g2 = await js(`(function(){ return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
  ok('  and at 320 nothing scrolls sideways', g2.sw <= g2.vw + 1, g2);
  await chrome.screenshot('r2-day-320');
  await chrome.setViewport(390, 844); await wait(300);
}

console.log('\n== the plan on a map, above its stops ==');
{
  await js(`(function(){var b=document.querySelector('#wsPlan [data-act="open-review"]');if(b&&!b.disabled)b.click();return !!b;})()`);
  ok('the review opens', await waitFor(`document.querySelector('#reviewRoutes .route')`, 40000));
  /* The drawn stops map is what the app shows when the dev server has NO street-map key. The release gate's dev server carries one
     (the map suites need it), and then the app shows the real map or its honest "unavailable" line instead, so the drawn-map assertions
     below are about the keyless server only; with a key, this suite asserts that the route list is intact and nothing scrolls sideways. */
  if (KEYED) {
    console.log('   (this dev server has a street-map key: the drawn stops map is not used; its assertions are skipped)');
    const k = await js(`JSON.stringify({ routes: document.querySelectorAll('#reviewRoutes .route').length, stops: document.querySelectorAll('#reviewRoutes .ev--stop').length, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })`).then(JSON.parse);
    ok('with a street-map key the plan review still lists every route and stop, and nothing scrolls sideways', k.routes >= 1 && k.stops === 6 && k.sw <= k.vw + 1, k);
  } else {
    ok('the map is there from the start with no street-map key: a drawn map above the route list',
      await waitFor(`${vis('#mapCard')} && ${vis('#mapStatic svg')} && (document.getElementById('mapCard').compareDocumentPosition(document.getElementById('reviewRoutes')) & Node.DOCUMENT_POSITION_FOLLOWING)`, 30000));
    const m = await js(`(function(){ var svg=document.querySelector('#mapStatic svg'); var stops=[].slice.call(svg.querySelectorAll('.smap-stop'));
      var nums=stops.map(function(g){ return Number((g.querySelector('text')||{}).textContent); }).sort(function(a,b){return a-b;});
      var colours={}; stops.forEach(function(g){ colours[g.getAttribute('data-driver')] = g.querySelector('circle').getAttribute('fill'); });
      var listStops=[].slice.call(document.querySelectorAll('#reviewRoutes .ev--stop')).length;
      var expect=[]; [].slice.call(document.querySelectorAll('#reviewRoutes .route')).forEach(function(r){ var k=r.querySelectorAll('.ev--stop').length; for (var i=1;i<=k;i++) expect.push(i); });
      expect.sort(function(a,b){return a-b;});
      var lines=svg.querySelectorAll('line, polyline, path').length;
      var key=[].slice.call(document.querySelectorAll('#mapStatic .smap-key')).map(function(k){ return k.textContent.trim(); });
      var card=document.getElementById('mapCard').getBoundingClientRect(), sv=svg.getBoundingClientRect();
      return { pins: stops.length, nums: nums, expect: expect, drivers: Object.keys(colours).length, distinct: new Set(Object.values(colours)).size, barn: !!svg.querySelector('.smap-barn'), listStops: listStops, lines: lines, key: key,
        full: Math.round(sv.width) >= Math.round(card.width) - 40, sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
    ok('one numbered pin for every stop on the list, numbered as the list numbers them (1, 2, 3 for each driver)', m.pins === 6 && m.listStops === 6 && JSON.stringify(m.nums) === JSON.stringify(m.expect), m);
    ok('  one colour per driver (each driver on the plan has their own)', m.drivers >= 1 && m.distinct === m.drivers, m);
    ok('  the barn is on it (a B) and the key names each driver', m.barn && m.key.length >= m.drivers, m);
    ok('  no lines between the pins (a straight line is not a road)', m.lines === 0, m);
    ok('  it is the full width of its card and nothing scrolls sideways', m.full && m.sw <= m.vw + 1, m);
    await js(`window.scrollTo(0, document.getElementById('mapCard').getBoundingClientRect().top + window.scrollY - 80)`); await wait(300);
    await chrome.screenshot('r2-plan-map-390');
    await chrome.setViewport(320, 700); await wait(400);
    const m2 = await js(`(function(){ var sv=document.querySelector('#mapStatic svg').getBoundingClientRect(); return { svgW: Math.round(sv.width), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }; })()`);
    ok('at 320 it folds to the width of the screen and nothing scrolls sideways', m2.svgW <= m2.vw && m2.sw <= m2.vw + 1, m2);
    await js(`window.scrollTo(0, document.getElementById('mapCard').getBoundingClientRect().top + window.scrollY - 80)`); await wait(300);
    await chrome.screenshot('r2-plan-map-320');
    await chrome.setViewport(390, 844); await wait(300);
    ok('HIDE MAP puts it away and the route list stays', await (async () => { await js(`document.querySelector('#reviewTools [data-act="review-map"]').click()`); return waitFor(`!${vis('#mapCard')} && document.querySelector('#reviewRoutes .route') && /^\\s*MAP\\s*$/.test(document.querySelector('#reviewTools [data-act="review-map"]').textContent)`, 8000); })());
    ok('  and MAP brings it back', await (async () => { await wait(600); /* the app ignores a second tap on the same control within 350 ms */ await js(`document.querySelector('#reviewTools [data-act="review-map"]').click()`); return waitFor(`${vis('#mapStatic svg')}`, 40000); })(),
      await js(`JSON.stringify({ hidden: document.getElementById('mapCard').hidden, btn: document.querySelector('#reviewTools [data-act="review-map"]').textContent, st: !!document.getElementById('mapStatic'), attr: document.body.getAttribute('data-hsf-map'), body: document.getElementById('mapBody').innerHTML.slice(0,120) })`));
  }
  ok('Back (header) returns to the day, then to TODAY', await (async () => {
    await js(`document.getElementById('backBtn').click()`);
    const day1 = await waitFor(`document.getElementById('routeDate') && !document.getElementById('reviewRoutes')`, 8000);
    await js(`document.getElementById('backBtn').click()`);
    return day1 && await waitFor(`!!document.getElementById('needsBody')`, 8000);
  })());
}

console.log('\n== a day with nothing placed on file draws no map, and the plan does not wait for one ==');
{
  ok('the bare day opens', await openDay(bareDay));
  await js(`(function(){var b=document.querySelector('#wsPlan [data-act="open-review"]');if(b&&!b.disabled)b.click();return !!b;})()`);
  ok('its review opens', await waitFor(`document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`, 40000));
  await wait(2500);
  /* With a street-map key the card is the real map's (or its honest unavailable line), which the map suites own; this is the keyless contract. */
  if (!KEYED) ok('no map card, no "unavailable" notice, no empty box', await js(`!(document.getElementById('mapCard') && !document.getElementById('mapCard').hidden) && !document.getElementById('mapStatic')`));
}

chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
