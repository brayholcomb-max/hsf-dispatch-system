/* SATURDAY HOTFIX — what Lyle actually sees on TODAY, at phone widths and largest text.
 * The upcoming Saturday is seeded with the production shape on a LOCAL database: an unpriced
 * custom order and a stated window nobody made a promise. Synthetic names only.
 *   node tests/browser/saturday-readiness-hotfix.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const api = async (p, o = {}) => { const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
  headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) }; };
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const SAT = (await api('/api/operator/today')).data.saturday.date;
const stamp = String(Date.now()).slice(-5);
const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ UI Driver ' + stamp, phone: '(555) 074-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'UI fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: SAT, driver_id: d.data.driver_id, response: 'YES' } });
const mk = async (tag, pkg) => (await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'ui-' + tag + stamp,
  customer_name: 'ZZ UI ' + tag, phone: '(555) 075-' + String(Math.floor(Math.random() * 9000) + 1000),
  address: tag.length + ' Zui Way, Cumming', service: 'STACKED', requested_date: SAT, items: [{ package: pkg, quantity: 1 }] } })).data.order_id;
await mk('soph', 'SOPHOMORE');
const jun = await mk('junior', 'JUNIOR');
sql(`UPDATE orders SET time_window = '1:00pm-6:00pm', time_commitment = NULL WHERE id = ${lit(jun)}`);
const cus = await mk('custom', 'JUNIOR');
sql(`DELETE FROM order_items WHERE order_id = ${lit(cus)}`);
sql(`UPDATE orders SET package = 'CUSTOM', custom_pieces = NULL, amount_due_cents = 0, time_window = '10:00am-2:00pm', time_commitment = NULL WHERE id = ${lit(cus)}`);

const chrome = await Chrome.launch('tests/browser/artifacts');
const shots = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 25000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

/* A SLOW SOLVE, ON PURPOSE (ops-lane-1). rc-ops-2 round 2 on CI: the card was missing at one
   width ("no card") because a quiet TODAY refresh emptied it until /saturday-preflight answered,
   and the runner's solve was slow. Every answer here is held 2 s, as on a loaded runner, so the
   card must survive every quiet refresh during the width checks, not just the lucky ones. The
   same delay fails live main 8fb9145 every time; it is not a clock or time-of-day effect. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){ var f = window.fetch;
  window.__todayReads = 0;
  window.fetch = function (u) { var p = f.apply(this, arguments);
    if (/\\/operator\\/today\\?/.test(String(u))) window.__todayReads++;
    return /saturday-preflight/.test(String(u)) ? p.then(function (r) { return new Promise(function (res) { setTimeout(function () { res(r); }, 2000); }); }) : p; };
})();` });
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='UI '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
  return 'OPEN';})()`);
await wait(3500);
const drawn = await waitFor(`document.querySelector('.card--preflight')`, 30000);
ok('TODAY draws the Saturday preflight card', drawn);

const card = () => js(`(function(){var c=document.querySelector('.card--preflight');if(!c)return null;
  var b=c.querySelector('.btn--big');
  return {text:(c.innerText||'').replace(/\\s+/g,' '),danger:c.classList.contains('card--danger'),
    button:b?(b.textContent||'').trim():null,act:b?b.getAttribute('data-act'):null,id:b?b.getAttribute('data-id'):null};})()`);
const c = await card();
ok('the card says Saturday cannot be sent yet', /cannot be sent yet/i.test(c.text), c.text);
ok('  and is shown as a problem', c.danger === true);
ok('  it names the unpriced custom order in plain words', /piece count/i.test(c.text), c.text);
ok('  it names the customer time that would not be kept, if the plan breaks one',
  /asked for/i.test(c.text) || !/READY/i.test(c.text), c.text);
ok('  it never says ready to send', !/REVIEW & SEND/i.test(c.button || ''), c.button);
eq('  one button, and it opens the order', [c.button, c.act], ['OPEN THE ORDER', 'order-edit']);
ok('  pointing at a real order, never shown as text', !!c.id && !c.text.includes(c.id));
ok('no count on the card contradicts itself', !/3 paid/.test(c.text), c.text);
ok('no internal code reaches the screen', !/ORDER_NOT_PRICED|CUSTOMER_TIME_NOT_KEPT|CUSTOM_NEEDS_PIECES|review_flag/.test(c.text), c.text);
shots.push(await chrome.screenshot('sat-hotfix-390'));

/* From here on the card must never leave the screen. Closing the order sheet re-reads TODAY quietly
   (the sheet wrote a price), every time; staffing follow-ups may add more re-reads. */
await js(`(function(){ window.__pfGone = 0; window.__readsAtLoop = window.__todayReads;
  new MutationObserver(function(){ if (!document.querySelector('.card--preflight')) window.__pfGone++; })
    .observe(document.getElementById('main'), { subtree: true, childList: true }); return 1; })()`);
await js(`(function(){var b=document.querySelector('.card--preflight .btn--big');if(b)b.click();return 1;})()`);
ok('the button opens that order sheet', await waitFor(`document.getElementById('opSheet')`, 10000));
await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();return 1;})()`);
await wait(600);

const layout = () => js(`(function(){var vw=document.documentElement.clientWidth,over=[];
  var c=document.querySelector('.card--preflight');if(!c)return {vw:vw,sw:document.documentElement.scrollWidth,over:['no card']};
  [].slice.call(c.querySelectorAll('*')).concat([c]).forEach(function(e){if(e.offsetParent===null)return;var r=e.getBoundingClientRect();
    if(r.width>1&&(r.right>vw+1||r.left<-1))over.push((e.textContent||'').trim().slice(0,30)||e.tagName);});
  var b=c.querySelector('.btn--big'),clipped=b?b.scrollWidth>b.clientWidth+1:false;
  return {vw:vw,sw:document.documentElement.scrollWidth,over:over.slice(0,4),clipped:clipped};})()`);
for (const w of [320, 375, 390, 430]) {
  await chrome.setViewport(w, 800); await wait(900);
  const L = await layout();
  eq(w + 'px: no sideways scroll', L.sw <= L.vw + 1, true);
  eq('  nothing on the card overflows', L.over, []);
  eq('  the button text is not clipped', L.clipped, false);
  shots.push(await chrome.screenshot('sat-hotfix-' + w));
}
{
  const g = await js(`({ gone: window.__pfGone, reads: window.__todayReads - window.__readsAtLoop })`);
  ok('TODAY re-read itself after the sheet closed, so the next check means something', g.reads >= 1, g);
  eq('  and the readiness card never left the screen while it did (2 s solve)', g.gone, 0);
}
await chrome.setViewport(390, 800);
await js(`document.documentElement.style.fontSize='200%'`); await wait(900);
{
  const L = await layout();
  eq('200% text: no sideways scroll', L.sw <= L.vw + 1, true);
  eq('  nothing overflows', L.over, []);
  ok('  the sentence is still there', /cannot be sent yet/i.test((await card()).text));
  shots.push(await chrome.screenshot('sat-hotfix-390-200'));
}
await js(`document.documentElement.style.fontSize=''`);
await chrome.close();
console.log('\nartifacts: ' + shots.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
