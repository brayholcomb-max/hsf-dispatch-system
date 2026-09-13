/* THE OPERATOR WORKSPACE, PHOTOGRAPHED AND MEASURED (5.0H.81D).
 *
 * The screenshot-driven redesign loop: build a production-shaped day, walk the
 * real UI through every state Lyle meets, capture each at 320/375/390/430 and at
 * 200% text, and measure it with ONE instrument so before and after are
 * comparable. Kept in the repository because Stage D's Practice Day Lab reuses
 * the fixture and the capture.
 *
 *   node scripts/day-screens.mjs --out <dir> [--widths 320,375,390,430] [--large]
 *                                [--states plan,review,...] [--label after]
 *
 * Needs a dev server on 8788 with a FRESH database (no dev seed): the fixture
 * is the whole world, as in production.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Chrome } from '../tests/browser/_chrome.mjs';
import { seedProductionDay, addLateOrder } from '../tests/fixtures/production-day.mjs';
import { emptyDays } from '../tests/fixture-day.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const OUT = arg('out', '/tmp/day-screens');
const LABEL = arg('label', 'after');
const WIDTHS = String(arg('widths', '320,375,390,430')).split(',').map(Number);
const LARGE = process.argv.includes('--large');
const LEGACY = process.argv.includes('--legacy');
const STATES = String(arg('states', 'incomplete,plan,blocker,review,edit,consequence,two,newOrder,unknownSave,fifteen')).split(',');
const API = 'http://127.0.0.1:8788';
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
mkdirSync(OUT, { recursive: true });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = await Chrome.launch(OUT);
async function enroll() {
  await chrome.goto(API + '/operator/'); await wait(1800);
  await chrome.eval(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Screens '+Date.now();
      document.getElementById('newPin').value='3131';document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(800);
}
async function openDay(date) {
  await chrome.eval(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  await chrome.eval(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await wait(1500);
  await chrome.eval(`(function(){var d=document.getElementById('routeDate');if(d){d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'))}return 1;})()`);
  /* THIS DAY'S OWN ANSWER (loop 1 harness bug): the previous day's plan stays
     on screen for a moment after the date changes, and waiting for "a plan"
     photographed the wrong thing. Wait for both regions stamped with this date. */
  /* --legacy measures the screen this pass replaced, with the same instrument,
     so the before and after numbers are comparable. It waits for the old plan
     card to be stamped with this day and to have finished loading. */
  const okDay = LEGACY
    ? await waitFor(`document.getElementById('planCard') && document.getElementById('planCard').getAttribute('data-for-date') === ${JSON.stringify(date)} && !/Loading|Working out/.test((document.getElementById('planBody')||{}).textContent||'') && !/Loading/.test((document.getElementById('whoDrives')||{}).textContent||'')`, 45000)
    : await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && !!document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 30000);
  if (LEGACY) await wait(4000);
  if (!okDay) throw new Error('the day never loaded: ' + date);
}
async function openReview() {
  await click('[data-act="open-review"]');
  const okReview = await waitFor(`!!document.querySelector('#reviewRoutes .route') && !document.getElementById('wsPlan')`, 30000);
  if (!okReview) throw new Error('review never opened');
}
async function waitFor(cond, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return ${cond}; } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const click = (sel) => chrome.eval(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b)return false;b.click();return true;})()`);

/* THE ONE INSTRUMENT. The same numbers the baseline was taken with, plus the
   two the redesign is judged on: primary actions, and how many separate places
   render the day's deliveries. */
async function measure(names) {
  return chrome.eval(`(function(){
    var main=document.getElementById('main')||document.body;
    var vis=function(n){ if(!n) return false; var r=n.getBoundingClientRect(); return n.offsetParent!==null && r.height>4 && r.width>4; };
    var regions=[].slice.call(main.children).filter(function(n){ return vis(n) && (n.matches('section,.card,details,.rvbar,#reviewRoutes,#reviewEdit,#reviewTools') ); });
    var inner=[].slice.call(main.querySelectorAll('#reviewRoutes > section')).filter(vis);
    var controls=[].slice.call(main.querySelectorAll('button,[data-act],input,select,textarea')).filter(vis);
    var primary=[].slice.call(main.querySelectorAll('.btn--primary')).filter(vis);
    var names=${JSON.stringify(names)};
    var renderings=[].slice.call(main.querySelectorAll('section,.card,#reviewRoutes')).filter(function(s){
      if(!vis(s) || s.parentElement && s.parentElement.closest('section,.card,#reviewRoutes')) return false;
      var t=s.textContent||''; var hits=names.filter(function(nm){return t.indexOf(nm)!==-1;}).length; return hits>=2; });
    var doc=document.documentElement;
    return { screens: Math.round(doc.scrollHeight/window.innerHeight*10)/10,
      page_px: doc.scrollHeight, viewport_px: window.innerHeight,
      regions: regions.length + inner.length, controls: controls.length,
      primary: primary.map(function(b){return (b.textContent||'').replace(/\\s+/g,' ').trim();}),
      renderings_of_the_day: renderings.length,
      sideways: doc.scrollWidth > window.innerWidth + 1,
      clipped_primary: primary.some(function(b){ var r=b.getBoundingClientRect(); return r.right>window.innerWidth+1 || r.left<-1; }) };
  })()`);
}
async function shoot(name) {
  /* The tab bar is fixed to the viewport, so a full-page capture paints it
     across the middle of the page. Put it in the flow for the photograph. */
  await chrome.eval(`(function(){ var t=document.querySelector('.tabs'); if(t){ t.dataset.pos=t.style.position; t.style.position='static'; } return 1; })()`);
  const dims = await chrome.eval(`({w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight})`);
  const r = await chrome.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: dims.w, height: Math.min(dims.h, 6000), scale: 1 } });
  const file = join(OUT, name + '.png');
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  await chrome.eval(`(function(){ var t=document.querySelector('.tabs'); if(t){ t.style.position=t.dataset.pos||''; } return 1; })()`);
  return file;
}

const results = [];
async function capture(state, names, prepare) {
  for (const w of WIDTHS) {
    for (const big of (LARGE ? [false, true] : [false])) {
      await chrome.setViewport(w, 844);
      await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; return 1; })()`);
      if (prepare) await prepare(w, big);
      await wait(900);
      const m = await measure(names);
      const file = await shoot(LABEL + '-' + state + '-' + w + (big ? '-200' : ''));
      results.push({ state, width: w, large_text: big, ...m, file });
      /* WRITTEN AFTER EVERY CAPTURE. The first baseline run crashed one state
         from the end and lost every number it had taken. */
      writeFileSync(join(OUT, LABEL + '-measurements.json'), JSON.stringify(results, null, 1));
      console.log(state.padEnd(12), String(w).padStart(3) + (big ? ' 200%' : '     '),
        'screens', String(m.screens).padStart(5), '| regions', m.regions, '| controls', m.controls,
        '| primary', JSON.stringify(m.primary), '| renderings', m.renderings_of_the_day,
        m.sideways ? '| SIDEWAYS' : '', m.clipped_primary ? '| CLIPPED' : '');
    }
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
}
const customerNames = async (date) => {
  const p = await api('/api/operator/plan?date=' + date);
  const out = [];
  ((p.data && p.data.plan && p.data.plan.assignments) || []).forEach((a) => a.stops.forEach((s) => out.push(s.customer_name)));
  return out;
};

await enroll();
const days = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8181, count: 8 });
let di = 0;
const nextDay = () => days[di++];

for (const st of STATES) {
  if (st === 'incomplete') {
    const d = await seedProductionDay(api, { date: nextDay(), scenario: 'incomplete', stamp: String(Date.now()).slice(-5) });
    await openDay(d.date);
    await capture('incomplete', []);
  }
  if (['plan', 'review', 'edit', 'consequence', 'newOrder', 'unknownSave'].includes(st) && !globalThis.__four) {
    globalThis.__four = await seedProductionDay(api, { date: nextDay(), scenario: 'four', stamp: String(Date.now()).slice(-5) });
  }
  const four = globalThis.__four;
  if (st === 'plan') {
    await openDay(four.date);
    await capture('plan', await customerNames(four.date));
  }
  if (st === 'blocker') {
    const d = await seedProductionDay(api, { date: nextDay(), scenario: 'blocker', stamp: String(Date.now()).slice(-5) });
    await openDay(d.date);
    await capture('blocker', await customerNames(d.date));
  }
  if (st === 'review') {
    await openDay(four.date);
    await openReview();
    await capture('review', await customerNames(four.date));
  }
  if (st === 'edit') {
    await openDay(four.date);
    await openReview();
    await click('[data-act="edit-route"]');
    await waitFor(`!!document.querySelector('[data-drag-handle]')`);
    await capture('edit', await customerNames(four.date));
  }
  if (st === 'consequence') {
    await openDay(four.date);
    await openReview();
    await click('[data-act="edit-route"]');
    await waitFor(`!!document.querySelector('[data-drag-handle]')`);
    await chrome.eval(`(function(){var b=[].slice.call(document.querySelectorAll('[data-act="stop-up"]')).filter(function(x){return !x.disabled;});var last=b[b.length-1];if(last)last.click();return !!last;})()`);
    if (!(await waitFor(`!document.querySelector('.rvedit--busy') && !!document.querySelector('.rvedit--ok .rvedit-head, .rvedit--no')`, 60000))) throw new Error('the edit never answered');
    await capture('consequence', await customerNames(four.date));
    /* Put the day back for the states that follow. */
    await chrome.eval(`(function(){var u=document.querySelector('[data-act="edit-undo"]');if(u)u.click();return !!u;})()`);
    await wait(6000);
  }
  if (st === 'two') {
    const d = await seedProductionDay(api, { date: nextDay(), scenario: 'two', stamp: String(Date.now()).slice(-5) });
    await openDay(d.date);
    await capture('two', await customerNames(d.date));
    /* The old screen has no separate review to open. */
    if (LEGACY) continue;
    await openReview();
    await capture('two-review', await customerNames(d.date));
  }
  if (st === 'newOrder') {
    await openDay(four.date);
    await openReview();
    await click('[data-act="close-review"]');
    await waitFor(`!!document.getElementById('wsPlan')`);
    await addLateOrder(api, { date: four.date, stamp: four.stamp });
    await chrome.eval(`(function(){var r=document.getElementById('reload');if(r)r.click();return 1;})()`);
    await waitFor(`/NEW DELIVER/.test((document.getElementById('wsPlan')||{}).textContent||'')`, 30000);
    await capture('newOrder', await customerNames(four.date));
  }
  if (st === 'unknownSave') {
    await openDay(four.date);
    await openReview();
    await click('[data-act="edit-route"]');
    await waitFor(`!!document.querySelector('[data-drag-handle]')`);
    /* The reply is lost AFTER the server acted: the real request goes through,
       its body is read, and the page is handed a Cloudflare error page instead. */
    await chrome.eval(`(function(){ if (window.__lostOnce) return 1; window.__lostOnce = true;
      var real = window.fetch; window.fetch = function(url, opts){
        if (window.__lostOnce && String(url).indexOf('/operator/route-pins') !== -1 && opts && opts.method === 'POST') {
          window.__lostOnce = false;
          return real(url, opts).then(function(res){ return res.text().then(function(){
            return new Response('<!DOCTYPE html><html><body>cloudflare 502</body></html>', { status: 502, headers: { 'content-type': 'text/html' } }); }); });
        }
        return real(url, opts); }; return 1; })()`);
    /* A stop that CAN move (loop 2): the first stop carries the 8-10 promise, so
       moving it later is correctly refused and proves nothing about a lost reply. */
    await chrome.eval(`(function(){ var rows=[].slice.call(document.querySelectorAll('.route .ev--stop')); for (var i=0;i<rows.length-1;i++){ if(!rows[i].querySelector('.ev-promise')) { var b=rows[i].querySelector('[data-act="stop-down"]'); if(b && !b.disabled){ b.click(); return rows[i].getAttribute('data-stop'); } } } return null; })()`);
    await waitFor(`!!document.querySelector('.rvedit--ok, .rvedit--unknown, .rvedit--no')`, 30000);
    await capture('unknownSave', await customerNames(four.date));
  }
  if (st === 'fifteen') {
    const d = await seedProductionDay(api, { date: nextDay(), scenario: 'fifteen', stamp: String(Date.now()).slice(-5) });
    await openDay(d.date);
    await capture('fifteen', await customerNames(d.date));
  }
}
writeFileSync(join(OUT, LABEL + '-measurements.json'), JSON.stringify(results, null, 1));
await chrome.close();
console.log('\nwrote', results.length, 'captures to', OUT);
