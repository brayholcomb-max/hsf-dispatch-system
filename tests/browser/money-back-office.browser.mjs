/* THE SCREEN BRAY OWNS (5.0H.72, Phase 3 & 25).
 *
 * MONEY became the back office this pass rather than growing a fourth tab, and
 * a screen that is now doing four jobs is a screen that can quietly stop fitting
 * on a phone. So this measures it at the four widths HSF actually sees and at
 * large text, and reads what it says as well as where it sits.
 *
 * THE TWO THINGS IT WILL NOT ALLOW:
 *   · a profit line. HSF does not know every cost it has, and a confident wrong
 *     profit figure is worse than none because somebody will decide with it.
 *   · a screen that says nothing is owed when it simply failed to load. A zero
 *     and a silence are different, and only one of them is safe to render.
 */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = new URL('./artifacts/', import.meta.url).pathname;

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const runStamp = 7225 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const blk = (((runStamp % 100000) * 7919) % 4000);
const rough = new Date(Date.now() + 86400000 * (3800 + 16 * blk));
const DAY = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
  .toISOString().slice(0, 10);
const stamp = String(runStamp).slice(-6);

/* Somebody to pay, cash in a pocket, wood owed: the three states the screen
   exists to show. */
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Pixel Driver ' + stamp,
  phone: '(555) 077-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
ok('a person to pay exists', !!DRIVER, drv.data);
const w = await req('/api/operator/back-office', { body: { work: {
  driver_id: DRIVER, work_date: DAY, hours: 6.5 } } });
const comp = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
eq('  and is owed $104.00', comp.data.owed_display, '104.00', comp.data);
await req('/api/operator/back-office', { body: { custody: {
  amount: '295.00', held_by_kind: 'DRIVER', driver_id: DRIVER } } });
await req('/api/operator/back-office', { body: { recovery: {
  reason: 'Short load; make-good agreed.',
  custom_description: '220 large sticks', custom_quantity: 220,
  custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY' } } });
await req('/api/operator/expenses', { body: {
  amount: '86.42', description: 'Fuel ' + stamp } });

async function openMoney(w, h) {
  await chrome.setViewport(w, h);
  await chrome.goto(API + '/operator/');
  await wait(2000);
  await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      document.getElementById('deviceLabel').value='Pixel ' + Date.now();
      document.getElementById('newPin').value='7171';
      document.getElementById('secretInput').value=${JSON.stringify(OP)};
      document.getElementById('enrollBtn').click(); return 'E'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
      document.getElementById('pinBtn').click(); return 'P'; }
    return 'O'; })()`);
  await wait(3200);
  await chrome.eval(`(function(){var b=document.querySelector('[data-screen="money"]');
    if(b){b.click();return 1;} return 0;})()`);
  await wait(3500);
}

const textOf = async () => String(await chrome.eval(
  `(function(){var n=document.getElementById('main');return n?n.textContent:'';})()`));

console.log('\n== the back office is on the money screen ==');
await openMoney(390, 844);
{
  const t = await textOf();
  ok('people to pay is there', /People to pay/i.test(t), t.slice(0, 200));
  ok('  naming what is owed', /104\.00/.test(t), t.slice(0, 400));
  ok('  and saying where the hours came from',
     /Entered by hand|From the day the app recorded/i.test(t), t.slice(0, 600));
  ok('cash not yet with HSF is there', /Cash not yet with HSF/i.test(t), t.slice(0, 200));
  ok('  naming the amount', /295\.00/.test(t));
  ok('wood HSF still owes is there', /Wood HSF still owes/i.test(t));
  ok('  described truthfully as sticks, not bent into a package',
     /220 large sticks/i.test(t), t.slice(0, 800));
  /* 5.0H.74: it no longer says it cannot be planned, because it can — HSF
     converts the piece count against the active Junior standard itself. What
     it must still not do is pretend the promise is a sale. */
  ok('  and it is not shown as something the customer is being charged for',
     /No charge|Complimentary/i.test(t), t.slice(0, 900));
  ok('  and that complimentary still means a delivery to make',
     /still a delivery to make/i.test(t), t.slice(0, 900));

  ok('there is a button to mark somebody paid',
     Number(await chrome.eval(`document.querySelectorAll('[data-act="pay-person"]').length`)) >= 1);
  ok('  and one to say the cash arrived',
     Number(await chrome.eval(`document.querySelectorAll('[data-act="cash-received"]').length`)) >= 1);
}

console.log('\n== three totals, and no profit ==');
{
  const t = await textOf();
  ok('revenue is shown', /Revenue recorded/i.test(t), t.slice(0, 200));
  ok('expenses are shown', /Recorded operating expenses|Recorded expenses/i.test(t));
  ok('what people are owed is shown', /Employee compensation/i.test(t));
  /* THE ASSERTION THIS SUITE EXISTS FOR. */
  ok('nothing on the screen says profit', !/\bprofit\b/i.test(t.replace(/does not compute profit|not profit|profit figure/gi, '')),
     (t.match(/.{0,60}profit.{0,60}/gi) || []).slice(0, 3));
  ok('  and it says why there is none',
     /does not know every cost/i.test(t), t.slice(0, 600));
}

console.log('\n== it fits the phones HSF actually has ==');
for (const [w, h] of [[320, 568], [375, 812], [390, 844], [430, 932]]) {
  await openMoney(w, h);
  const m = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var over = [];
    var nodes = main ? main.querySelectorAll('*') : [];
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.width > 0 && r.right > window.innerWidth + 1) {
        over.push((nodes[i].className || nodes[i].tagName) + '@' + Math.round(r.right));
      }
    }
    var taps = [];
    var btns = main ? main.querySelectorAll('button') : [];
    for (var k = 0; k < btns.length; k++) {
      var b = btns[k].getBoundingClientRect();
      if (b.height > 0 && b.height < 44) taps.push(btns[k].textContent.trim().slice(0,24) + '@' + Math.round(b.height));
    }
    return JSON.stringify({ scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth, over: over.slice(0, 4), taps: taps.slice(0, 4) });
  })()`)));
  ok('[' + w + '] nothing runs off the side', m.over.length === 0, m.over);
  ok('[' + w + '] the page does not scroll sideways',
     m.scrollW <= m.innerW + 1, { scrollW: m.scrollW, innerW: m.innerW });
  ok('[' + w + '] every button is a thumb target', m.taps.length === 0, m.taps);
  await chrome.screenshot('money-back-office-' + w + '.png');
}

console.log('\n== and at the text size somebody actually reads it at ==');
{
  await openMoney(390, 844);
  await chrome.eval(`document.documentElement.style.fontSize = '32px'`);
  await wait(1200);
  const m = JSON.parse(String(await chrome.eval(`(function(){
    var main = document.getElementById('main');
    var over = [];
    var nodes = main ? main.querySelectorAll('*') : [];
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.width > 0 && r.right > window.innerWidth + 1) over.push(nodes[i].className || nodes[i].tagName);
    }
    return JSON.stringify({ scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth, over: over.slice(0, 4) });
  })()`)));
  ok('[200% text] nothing runs off the side', m.over.length === 0, m.over);
  ok('[200% text] the page still does not scroll sideways',
     m.scrollW <= m.innerW + 1, { scrollW: m.scrollW, innerW: m.innerW });
  const t = await textOf();
  ok('[200% text] the amount owed is still readable', /104\.00/.test(t));
  await chrome.screenshot('money-back-office-largetext.png');
  await chrome.eval(`document.documentElement.style.fontSize = ''`);
}

chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
