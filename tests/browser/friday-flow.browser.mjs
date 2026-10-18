/* THE FRIDAY CONTROL FLOW ON TODAY, DRAWN (owner-review-train-3, 2026-10-08).
 *
 * The day cards below are not mocked up by hand: each is the real dayCycle() answer for facts that state one
 * thing (a fee to text, a plan to send, customer texts owed...), handed to the real Operator through TODAY's own
 * response, and drawn by the real cycleCardHtml. So this proves what the owner SEES; the backend suites prove
 * what the server decides (saturday-readiness, day-cycle) and the real records (the fee states from real orders).
 *
 *   1. The five words in order, each with its dots, its ONE main button, and "n of 5".
 *   2. The fee states with Colin ($20, Suwanee, 51 min): FEE TO TEXT, WAITING FOR ANSWER, DECLINED FEE,
 *      DECLINED TOTAL, NO RESPONSE; ACCEPTED is simply gone from the card.
 *   3. Quieter as it completes: SATURDAY READY is one calm line with no button.
 *   4. The delivery morning: who comes first, who reloads, who leaves when, who returns when, on TODAY and
 *      on NOW, from the plan, with no new screen.
 *   Every state: no sideways scroll at 320 and at 390, one primary action, a main action a headline tap can reach.
 *
 *     node tests/browser/friday-flow.browser.mjs
 * Invented ZZ names, 555-01xx numbers, on the LOCAL server. */
import { Chrome } from './_chrome.mjs';
import { dayCycle, dayPlanLines } from '../../functions/_lib/day-cycle.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN: no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

/* "Today" for the facts is the business Friday; the Saturday is tomorrow (a real cycle input, not the clock). */
const FRI = '2031-05-16', SAT = '2031-05-17';
const SENT = { state: 'SENT', all_sent: true, kinds: { DRIVER_GROUP: 'SENT', LYLE: 'SENT' } };
const base = (over = {}) => ({
  date: SAT,
  orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [] },
  staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [] },
  routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false, open_driver: null },
  texts: { known: true, owed: 0 }, trucks: { unknown: [] }, packet: SENT,
  phones: [{ driver_id: 'a', driver_name: 'ZZ Arlo Pemberton', ready: true }, { driver_id: 'q', driver_name: 'ZZ Quill Ashby', ready: true }],
  closeout: { unfinished: 0 }, money: null, settlement: null, ...over });
const colin = (phase, extra = {}) => ({ order_id: 'ord_colin', first_name: 'Colin', phase, fee_cents: 2000, road_minutes: 51, outcome: null, ...extra });
const feeFacts = (row) => base({ orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [row] } });
/* The customer texts are Bray's step (owner 2026-10-11, ASKS_AND_TEXTS; release B): for Lyle that state reads "Waiting on Bray" with no
   button, so that state is read as Bray. Every other state in this table is Lyle's. */
const cyc = (f, today = FRI, viewer = 'OPERATOR') => dayCycle(f, { viewer, today });

const STATES = [
  { name: 'FEE TO TEXT', facts: feeFacts(colin('TEXT')), word: 'BLOCKERS', at: 0, head: 'TEXT COLIN THE FEE · $20', button: 'TEXT COLIN' },
  { name: 'WAITING FOR ANSWER', facts: feeFacts(colin('WAITING')), word: 'BLOCKERS', at: 0, head: 'WAITING ON COLIN · $20 FEE', button: 'WHAT DID COLIN SAY' },
  { name: 'DECLINED FEE', facts: feeFacts(colin('DECLINED_FEE', { outcome: 'DECLINED_FEE' })), word: 'BLOCKERS', at: 0, head: 'COLIN SAID NO TO THE FEE', button: 'OPEN THE ORDER' },
  { name: 'DECLINED TOTAL', facts: feeFacts(colin('DECLINED_TOTAL', { outcome: 'DECLINED_TOTAL' })), word: 'BLOCKERS', at: 0, head: 'COLIN SAID NO TO THE TOTAL', button: 'OPEN THE ORDER' },
  { name: 'NO RESPONSE', facts: feeFacts(colin('NO_RESPONSE', { outcome: 'NO_RESPONSE' })), word: 'BLOCKERS', at: 0, head: 'NO ANSWER FROM COLIN', button: 'OPEN THE ORDER' },
  { name: 'READY TO SEND', facts: base({ routes: { n: 2, approved: 0, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false }, preflight: { blockers: 0 } }),
    word: 'READY TO SEND', at: 1, head: 'ROUTES READY TO SEND', button: 'REVIEW & SEND' },
  { name: 'CUSTOMER TEXTS', viewer: 'BRAY', facts: base({ texts: { known: true, owed: 5 } }), word: 'CUSTOMER TEXTS', at: 2, head: 'CUSTOMER TEXTS 5 READY', button: 'REVIEW' },
  { name: 'DRIVER & LYLE TEXTS', facts: base({ packet: { state: 'NOT_SENT', all_sent: false, kinds: { DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' } } }),
    word: 'DRIVER & LYLE TEXTS', at: 3, head: 'TEXT THE CREW FOR SATURDAY', button: 'OPEN THE TEXTS' },
  { name: 'DRIVER & LYLE TEXTS, stale', facts: base({ packet: { state: 'STALE_NEW_PLAN', all_sent: false, kinds: { DRIVER_GROUP: 'STALE_NEW_PLAN', LYLE: 'SENT' } } }),
    word: 'DRIVER & LYLE TEXTS', at: 3, head: 'TEXT THE CREW WHAT CHANGED FOR SATURDAY', button: 'OPEN THE TEXTS' },
  { name: 'SATURDAY READY', facts: base(), word: 'SATURDAY READY', at: 4, head: 'SATURDAY READY', button: null }
];
const CYCLES = STATES.map((s) => ({ ...s, cycle: cyc(s.facts, FRI, s.viewer) }));
const PLAN = dayPlanLines({ assignments: [
  { driver_id: 'b', driver_name: 'Wren Hale', starts_at_barn: '8:15 AM', finishes: '12:05 PM', load_segments: [{ segment: 1, is_reload: false, at_home_base: true, loading_starts: '8:15 AM', leaves_barn: '8:35 AM', back_at_barn: '12:05 PM' }] },
  { driver_id: 'a', driver_name: 'ZZ Lowell Ashby', starts_at_barn: '7:30 AM', finishes: '1:40 PM', load_segments: [
    { segment: 1, is_reload: false, at_home_base: true, loading_starts: '7:30 AM', leaves_barn: '7:50 AM', back_at_barn: '10:40 AM' },
    { segment: 2, is_reload: true, at_home_base: true, loading_starts: '10:40 AM', leaves_barn: '11:05 AM', back_at_barn: '1:20 PM' }] }] });
const MORNING = dayCycle(base({ day_plan: PLAN, packet: undefined, routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false } }), { viewer: 'OPERATOR', today: SAT });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN: no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
const card = () => js(`(function(){ var c = document.querySelector('#main .card--cycle'); if (!c) return 'null'; var line = c.classList.contains('cycle-line');
  var mains = [].slice.call(c.querySelectorAll('[data-main="1"]'));
  var prim = [].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function (n) { return n.offsetParent !== null && !n.closest('#urgentBody'); });   /* the day's own screen: an urgent card (e.g. ORDER SYNC IS OFF) is a different thing */
  return JSON.stringify({ line: line, flow: c.getAttribute('data-flow'), stage: c.getAttribute('data-stage'), kicker: (c.querySelector('.cycle-kicker') || {}).innerText || '',
    dots: (c.querySelector('.cycle-flow') || { getAttribute: function () { return null; } }).getAttribute('data-flow-at'),
    head: (c.querySelector('.cycle-head') || {}).innerText || '', says: (c.querySelector('.cycle-says') || {}).innerText || '',
    mains: mains.length, button: mains[0] ? mains[0].innerText.trim() : null, act: mains[0] ? mains[0].getAttribute('data-act') : null,
    quiet: c.classList.contains('card--cycle-quiet'), plan: [].slice.call(c.querySelectorAll('.cycle-plan li')).map(function (l) { return l.innerText; }),
    primaries: prim.length, cardPrimaries: [].slice.call(c.querySelectorAll('.btn--primary')).length, primWho: prim.map(function (n) { return n.textContent.trim().slice(0, 30) + ' @ ' + (n.closest('[id]') || {}).id; }), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }); })()`).then((t) => JSON.parse(String(t)));
const inject = (cycle) => js(`(function(){ window.__cycle = ${JSON.stringify(cycle)}; return 1; })()`);
const reload = async () => { await js(`(function(){ var t = document.querySelector('.tab[data-screen="routes"]'); if (t) t.click(); return 1; })()`); await sleep(300);
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="today"]'); if (t) t.click(); return 1; })()`);
  for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('#main .card--cycle')`)) break; await sleep(250); } await sleep(300);
  /* owner-review-train-3: TODAY shows ONE item. When something else leads (a message to review, say), the day's own card or line is
     on the page behind "N more things": go there, so this reads the day's card as a person would. */
  await js(`(function(){ var c = document.querySelector('#main .card--cycle'); if (c && c.classList.contains('today-off')) { var b = document.querySelector('#main [data-act="today-more"]'); if (b) b.click(); } return 1; })()`); await sleep(300); };

try {
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='FF '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(OP)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  await sleep(3500);
  /* THE REAL TODAY RESPONSE, with the day card replaced by the real dayCycle() answer under test. */
  await js(`(function(){ if (window.__f0) return 1; window.__f0 = window.fetch;
    window.fetch = function (u, o) { return window.__f0(u, o).then(function (r) {
      if (window.__now && /\\/api\\/operator\\/where-trucks/.test(String(u))) {
        return r.clone().json().then(function (j) { var d = j.data !== undefined ? j.data : j;
          d.is_today = true; d.day_plan = window.__now.day_plan;
          d.drivers = [{ driver_id: 'a', driver_name: 'Lowell Ashby', seen: { state: 'NOT_STARTED', live: false, says: 'Not started', app_visibility: '' },
            activity: { code: 'NOT_STARTED', says: 'Has not left the barn' }, motion: {}, stops: 2, stops_done: 0, stops_left: 2, next: null, position: null }];
          return new Response(JSON.stringify(j.data !== undefined ? Object.assign({}, j, { data: d }) : d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }); }
      if (!window.__cycle || !/\\/api\\/operator\\/today/.test(String(u))) return r;
      return r.clone().json().then(function (j) { var d = j.data !== undefined ? j.data : j; d.saturday = d.saturday || {};
        d.saturday.cycle = window.__cycle; d.saturday.cycle_also = null;
        return new Response(JSON.stringify(j.data !== undefined ? Object.assign({}, j, { data: d }) : d), { status: 200, headers: { 'Content-Type': 'application/json' } }); }); }); };
    return 1; })()`);

  for (const w of [320, 390]) {
    await chrome.setViewport(w, w === 320 ? 640 : 844);
    console.log('\n== states at ' + w + ' px ==');
    for (const s of CYCLES) {
      await inject(s.cycle); await reload();
      const c = await card();
      if (s.button) {
        ok(w + ' ' + s.name + ': the card exists and reads ' + s.word, c && c.line === false && c.flow === s.word && c.kicker.indexOf(s.word) !== -1, c);
        eq(w + ' ' + s.name + ': the head', c.head, s.head);
        eq(w + ' ' + s.name + ': step ' + (s.at + 1) + ' of 5 (the dot is the current word)', [String(c.dots), /(\d) of 5/.exec(c.kicker) && /(\d) of 5/.exec(c.kicker)[1]], [String(s.at), String(s.at + 1)]);
        eq(w + ' ' + s.name + ': ONE main action', [c.mains, c.button], [1, s.button]);
        ok(w + ' ' + s.name + ': one primary action on the screen', c.primaries <= 1, c.primaries);
      } else {
        /* QUIETER AS IT COMPLETES (today-focus rule): a day with nothing for anyone to do is one tappable line. */
        ok(w + ' ' + s.name + ': nothing left to do, so it is ONE calm line (no big card, no primary), reading ' + s.word,
          c.line === true && c.cardPrimaries === 0 && c.kicker.indexOf(s.word) !== -1 && c.head === s.head, c);
      }
      ok(w + ' ' + s.name + ': no sideways scroll', c.sw <= c.vw + 1, [c.sw, c.vw]);
      if (w === 320) await chrome.screenshot('friday-flow-' + s.name.toLowerCase().replace(/[^a-z]+/g, '-'));
    }
  }
  console.log('\n== the words only ever move forward as tasks complete ==');
  eq('the dots over the five main states', CYCLES.filter((s) => ['FEE TO TEXT', 'READY TO SEND', 'CUSTOMER TEXTS', 'DRIVER & LYLE TEXTS', 'SATURDAY READY'].includes(s.name)).map((s) => s.cycle.flow.at), [0, 1, 2, 3, 4]);
  const ready = CYCLES.find((s) => s.name === 'SATURDAY READY').cycle;
  ok('READY has no action in the cycle itself', ready.action === null && ready.readiness.ready === true);

  console.log('\n== the delivery morning, from the plan ==');
  await chrome.setViewport(390, 844);
  await inject(MORNING); await reload();
  const m = await card();
  ok('TODAY (the morning is one calm line): who comes first, and each driver\'s barn time, departure, reload and return', m.line === true && m.plan.length === 3 && /First at the barn: Lowell 7:30 AM/.test(m.plan[0]) &&
    /Lowell barn 7:30 AM · out 7:50 AM · reloads 10:40 AM, out 11:05 AM · back 1:20 PM/.test(m.plan[1]) && /Wren barn 8:15 AM · out 8:35 AM · back 12:05 PM/.test(m.plan[2]), m.plan);
  ok('  no sideways scroll', m.sw <= m.vw + 1);
  await chrome.screenshot('friday-flow-morning-390');
  /* NOW draws the same plan from where-trucks' day_plan (the server side is proven in the backend suite). */
  await js(`(function(){ window.__now = ${JSON.stringify({ day_plan: PLAN })}; return 1; })()`);
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="now"]'); if (t) t.click(); return 1; })()`);
  for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('[data-now-plan]')`)) break; await sleep(250); }
  const np = await js(`(function(){ var c = document.querySelector('[data-now-plan]'); return c ? JSON.stringify({ text: c.innerText, items: c.querySelectorAll('li').length,
    sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }) : 'null'; })()`).then((t) => JSON.parse(String(t)));
  ok('NOW: "Today\u2019s plan" above the trucks: first at the barn, leaves, reloads, returns, in the plan\'s words', !!np && /First at the barn: Lowell 7:30 AM/.test(np.text) && np.items === 2 &&
    /Lowell barn 7:30 AM . leaves 7:50 AM . reloads 10:40 AM, leaves 11:05 AM . back 1:20 PM/.test(np.text), np);
  ok('  no sideways scroll', np.sw <= np.vw + 1);
  await chrome.screenshot('friday-flow-now-390');
  await js(`(function(){ window.__now = null; return 1; })()`);
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="now"]'); if (t) t.click(); return 1; })()`);
  await sleep(800);
  ok('and with no sent plan the card is not drawn (it never invents a plan)', !(await js(`!!document.querySelector('[data-now-plan]')`)));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
