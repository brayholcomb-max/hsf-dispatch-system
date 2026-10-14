/* OPERATOR SILENT FAILURES 1 (operator-silent-failures-1; reliability scan 2026-10-07b, section B).
 *
 * The screen must say what the server did. Each case here drove a screen that told the owner
 * something false (or nothing) while the server had done the opposite. The server's answer is
 * stood in for by a fetch stub that answers ONE named request; everything else is the real app
 * against the real local server, so the screen, the handler and the real endpoint shapes all run.
 *
 *   B1  MOVE TO NEXT DELIVERY DAY said "Nothing was moved." after the server moved the customers;
 *       the promise-break question could never be asked; Demand & supply always said "Could not load".
 *   B2  a correction APPROVE toasted "Approved" for a proposal that ended REJECTED or APPLYING.
 *   B4  after a lost reply and a failed status check, APPROVE & SEND said "Nothing was approved".
 *   B5  ENTER HOURS dropped a corrected figure and said "Already recorded."
 *   B6  a failed readiness fetch on TODAY looked exactly like "no blockers".
 *
 *   node tests/browser/operator-silent-failures.browser.mjs        (API=http://127.0.0.1:8788)
 */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
let seq = 0;
const phone = () => '(555) 07' + String((++seq) % 10) + '-' + String(5000 + Number(stamp.slice(-3)) + seq).slice(-4);

/* ---------------------------------------------------------------- browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true;
    await wait(200);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const text = (sel) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?(n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);

/* THE STUB. window.__rules is a list of { m: method, re: url regex source, when: substring of the
   request body (optional), mode: 'json' | 'html' | 'reject', status, body }. The first match answers;
   every match is recorded in window.__hits (with the request body) so a test can see what the page SENT. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
  var f = window.fetch; window.__rules = []; window.__hits = [];
  window.confirm = function (m) { window.__confirms = (window.__confirms || []); window.__confirms.push(String(m)); return window.__confirmAnswer !== false; };
  window.fetch = function (url, opt) {
    var m = String((opt && opt.method) || 'GET').toUpperCase(), u = String(url), b = (opt && opt.body) || '';
    for (var i = 0; i < window.__rules.length; i++) {
      var r = window.__rules[i];
      if (r.m !== m || !new RegExp(r.re).test(u)) continue;
      if (r.when && String(b).indexOf(r.when) === -1) continue;
      window.__hits.push({ rule: r.id || r.re, m: m, u: u, body: String(b) });
      if (r.mode === 'reject') return Promise.reject(new TypeError('Failed to fetch'));
      if (r.mode === 'html') return Promise.resolve(new Response('<html><body>Error</body></html>', { status: r.status || 502, headers: { 'content-type': 'text/html' } }));
      return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status || 200, headers: { 'content-type': 'application/json' } }));
    }
    return f.apply(this, arguments);
  };
})();` });
const rules = (list) => js(`(function(){window.__rules=${JSON.stringify(list)};window.__hits=[];window.__confirms=[];window.__confirmAnswer=true;return 1;})()`);
const hits = () => js(`JSON.stringify(window.__hits)`).then((s) => JSON.parse(s || '[]'));
const confirms = () => js(`JSON.stringify(window.__confirms||[])`).then((s) => JSON.parse(s || '[]'));
const clearToast = () => js(`(function(){var t=document.getElementById('toast');if(t){t.textContent='';t.hidden=true;}return 1;})()`);
const toastNow = () => text('#toast');
/* A tap on a control that is not on the current screen: the same delegated handler a real button reaches. */
/* The app drops a second tap of the same action inside a short window (a double-tap guard), so each tap waits it out. */
const tap = async (attrs) => { await wait(1100); return tapNow(attrs); };
const tapNow = (attrs) => js(`(function(){var main=document.getElementById('main');var b=document.createElement('button');
  b.type='button';b.id='zzTap'+Date.now();var a=${JSON.stringify(attrs)};Object.keys(a).forEach(function(k){b.setAttribute(k,a[k]);});
  main.appendChild(b);b.click();return 1;})()`);

async function openApp() {
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Silent failures '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
    return 'OPEN';})()`);
  await wait(3200);
  return waitFor(`document.querySelector('.tab')`, 20000);
}

await chrome.setViewport(390, 844);
ok('the Operator opens', await openApp());

/*@@SECTION B1*/
console.log('\n== B1: MOVE TO NEXT DELIVERY DAY says what the server did ==');
{
  const MOVE = { 'data-act': 'defer-move', 'data-ids': 'ord_zz1,ord_zz2' };
  const moved = { ok: true, decision_id: 'dfr_zz', moved: [{ order_id: 'ord_zz1', customer_name: 'ZZ Pat Moved', to_date: null, needs_new_date: true }],
    cancelled: false, next_step: 'They still need a date. Give them a call when you get a chance.' };

  await rules([{ m: 'POST', re: '/api/operator/defer', mode: 'json', body: moved }]);
  await clearToast(); await tap(MOVE);
  ok('1. the server moved them: the toast names who moved', await waitFor(`/ZZ Pat Moved moved off this Saturday/.test((document.getElementById('toast')||{}).textContent||'')`, 8000), await toastNow());
  ok('   and never says "Nothing was moved"', !/Nothing was moved/.test((await toastNow()) || ''), await toastNow());
  ok('   and the next step the server gave is on screen', /Give them a call/.test((await toastNow()) || ''), await toastNow());

  const ask = { ok: false, needs_confirmation: true, message: 'HSF has already promised this delivery. Moving it is a call, not a text. Confirm if that is what you mean to do.',
    breaks_promise: [{ order_id: 'ord_zz1', name: 'ZZ Kim Promised', why: ['paid'] }] };
  await rules([
    { m: 'POST', re: '/api/operator/defer', when: '"confirm_breaks_promise":true', id: 'second', mode: 'json', body: moved },
    { m: 'POST', re: '/api/operator/defer', id: 'first', mode: 'json', body: ask }]);
  await clearToast(); await tap({ ...MOVE, 'data-ids': 'ord_zz1,ord_zz3' });
  ok('2. a promise would break: the question IS asked (the server answers 200 ok:false needs_confirmation)', await waitFor(`(window.__confirms||[]).length === 1`, 8000), await confirms());
  const q = (await confirms())[0] || '';
  ok('   it names the customer whose promise it is', /ZZ Kim Promised/.test(q) && /already promised/.test(q), q);
  ok('   and yes sends the move again with the confirmation flag', await waitFor(`window.__hits.length === 2`, 8000), (await hits()).map((h) => h.rule));
  const hs = await hits();
  ok('   the first send did not confirm, the second did', hs[0] && !/"confirm_breaks_promise":true/.test(hs[0].body) && hs[1] && /"confirm_breaks_promise":true/.test(hs[1].body), hs.map((h) => h.body.slice(0, 120)));
  ok('   and then the toast says who moved', await waitFor(`/ZZ Pat Moved moved off this Saturday/.test((document.getElementById('toast')||{}).textContent||'')`, 8000), await toastNow());

  await rules([{ m: 'POST', re: '/api/operator/defer', id: 'first', mode: 'json', body: ask }]);
  await js(`window.__confirmAnswer = false`);
  await clearToast(); await tap({ ...MOVE, 'data-ids': 'ord_zz1,ord_zz4' });
  await waitFor(`(window.__confirms||[]).length === 1`, 8000); await wait(800);
  eq('3. saying no at the question sends nothing more', (await hits()).length, 1);
  ok('   and no "moved" claim is made', !/moved off this Saturday/.test((await toastNow()) || ''), await toastNow());

  await rules([{ m: 'POST', re: '/api/operator/defer', mode: 'html', status: 502 }]);
  await clearToast(); await tap({ ...MOVE, 'data-ids': 'ord_zz1,ord_zz5' });
  ok('4. a reply that cannot be read does not claim nothing happened', await waitFor(`/could not confirm the move/i.test((document.getElementById('toast')||{}).textContent||'')`, 8000), await toastNow());
  ok('   it does not say "Nothing was moved"', !/Nothing was moved/.test((await toastNow()) || ''), await toastNow());

  await rules([{ m: 'POST', re: '/api/operator/defer', mode: 'json', status: 400, body: { ok: false, error: { code: 'BAD_REQUEST', message: 'That delivery has already happened. Nothing was changed.' } } }]);
  await clearToast(); await tap({ ...MOVE, 'data-ids': 'ord_zz1,ord_zz6' });
  ok('5. a plain refusal still says nothing was moved, with the server’s reason', await waitFor(`/Nothing was moved/.test((document.getElementById('toast')||{}).textContent||'') && /already happened/.test((document.getElementById('toast')||{}).textContent||'')`, 8000), await toastNow());

  /* The Demand & supply page, against the REAL endpoint. */
  await rules([]);
  await tap({ 'data-act': 'more-open', 'data-id': 'demand' });
  ok('6. Demand & supply loads from the real endpoint', await waitFor(`document.getElementById('demandBody') && /Wood already promised/.test(document.getElementById('demandBody').textContent)`, 20000), await text('#demandBody'));
  ok('   and does not say "Could not load"', !/Could not load/.test((await text('#demandBody')) || ''), await text('#demandBody'));
  await click('.tab[data-screen="today"]'); await wait(500);
}
/*@@END*/

/*@@SECTION B2*/
console.log('\n== B2: a correction decision says the real outcome ==');
{
  const DECIDE = (decision) => ({ 'data-act': 'correction-decide', 'data-id': 'ocp_zz', 'data-decision': decision });
  const cases = [
    ['APPROVE', { ok: true, proposal_id: 'ocp_zz', status: 'REJECTED', already_decided: true }, /Not approved/, /already rejected/i, /^Approved/],
    ['APPROVE', { ok: true, proposal_id: 'ocp_zz', status: 'APPLYING', already_decided: true }, /Not finished/, /still going through/i, /^Approved/],
    ['APPROVE', { ok: true, proposal_id: 'ocp_zz', status: 'APPROVED', changed: true, amount_due_cents: 29500, amount_due_display: '$295.00' }, /^Approved — the order is now \$295\.00/, /./, /Not /],
    ['REJECT', { ok: true, proposal_id: 'ocp_zz', status: 'APPROVED', already_decided: true }, /Not rejected/, /already approved/i, /^Rejected/],
    ['REJECT', { ok: true, proposal_id: 'ocp_zz', status: 'REJECTED', changed: false, already_decided: false }, /^Rejected — nothing about the order changed/, /./, /Not /]
  ];
  let n = 0;
  for (const [decision, body, must, also, mustNot] of cases) {
    n++;
    await rules([{ m: 'POST', re: '/api/operator/correction-proposals', mode: 'json', body }]);
    await clearToast(); await tap(DECIDE(decision));
    await waitFor(`(document.getElementById('toast')||{}).textContent`, 8000);
    const t = (await toastNow()) || '';
    ok(n + '. ' + decision + ' on a proposal the server calls ' + body.status + (body.already_decided ? ' (already decided)' : '') + ': "' + t.slice(0, 90) + '"',
      must.test(t) && also.test(t) && !mustNot.test(t), t);
  }
}
/*@@END*/

/*@@SECTION B5*/
console.log('\n== B5: ENTER HOURS never drops a corrected figure ==');
{
  const OPEN = { 'data-act': 'dm-hours', 'data-driver': 'drv_zz', 'data-date': '2031-05-17' };
  const first = { ok: true, work_id: 'wrk_zz', saved: false, already: true, minutes: 360, hours_display: '6' };
  const sheetRules = (extra) => rules([
    { m: 'POST', re: '/api/operator/back-office', when: '"calculate"', mode: 'json', body: { ok: true } },
    { m: 'POST', re: '/api/operator/back-office', when: '"work"', id: 'work', mode: 'json', body: first }].concat(extra || []));
  const type = (v) => js(`(function(){var i=document.getElementById('dmHours');i.value=${JSON.stringify(v)};return 1;})()`);
  const save = async () => { await wait(1100); return js(`(function(){var b=document.querySelector('[data-act="dm-hours-save"]');b.disabled=false;b.click();return 1;})()`); };

  /* The same figure again: it IS the same record. */
  await sheetRules(); await tap(OPEN);
  ok('1. the hours sheet opens', await waitFor(`document.getElementById('dmHours')`, 8000));
  await type('6'); await clearToast(); await save();
  ok('   the same figure typed again closes with "Already recorded."', await waitFor(`/Already recorded\\./.test((document.getElementById('toast')||{}).textContent||'') && !document.getElementById('dmHours')`, 8000), await toastNow());

  /* A different figure: the original was recorded at 6 h. */
  await sheetRules(); await clearToast(); await tap(OPEN);
  await waitFor(`document.getElementById('dmHours')`, 8000);
  const key1 = await js(`document.querySelector('[data-act="dm-hours-save"]').getAttribute('data-key')`);
  await type('6.5'); await save();
  ok('2. a corrected figure after an unconfirmed first attempt: the sheet stays open and says both numbers',
    await waitFor(`document.querySelector('[data-hours-mismatch]')`, 8000), await text('#dmHoursExtra'));
  const said = (await text('#dmHoursExtra')) || '';
  ok('   "Already recorded as 6 h. You typed 6.5 h. Nothing was changed."', /Already recorded as 6 h\. You typed 6\.5 h\. Nothing was changed/.test(said), said);
  ok('   it says pay is still worked out from 6 h', /still worked out from 6 h/.test(said), said);
  ok('   the toast does not call it recorded', !/^Hours recorded/.test((await toastNow()) || '') && /Already recorded as 6 h/.test((await toastNow()) || ''), await toastNow());
  ok('   the sheet is still there for the owner to decide', !!(await js(`document.getElementById('dmHours')`)), null);
  const btn = await js(`document.querySelector('[data-act="dm-hours-save"]').textContent`);
  eq('   the one button now reads RECORD AS ADDITIONAL HOURS', btn, 'RECORD AS ADDITIONAL HOURS');
  const key2 = await js(`document.querySelector('[data-act="dm-hours-save"]').getAttribute('data-key')`);
  ok('   and carries a fresh key, so the next tap meets the one-day-one-record rule, not a replay', key1 && key2 && key1 !== key2, { key1, key2 });

  /* Extra work needs its reason; with it, it is sent as additional under the new key. */
  await js(`document.getElementById('dmHoursWhy').value=''`);
  await clearToast(); await save();
  ok('3. without a reason nothing is sent', (await toastNow()) === 'Say why these hours are extra.' && (await hits()).filter((h) => h.rule === 'work').length === 1, { toast: await toastNow(), hits: (await hits()).length });
  await js(`document.getElementById('dmHoursWhy').value='drive back to the barn'`);
  await js(`window.__rules = window.__rules.map(function (r) { return r.id === 'work' ? Object.assign({}, r, { body: { ok: true, work_id: 'wrk_zz2', saved: true, minutes: 390, hours_display: '6.5' } }) : r; })`);
  await save();
  ok('4. with a reason it is sent as additional hours under the new key', await waitFor(`window.__hits.filter(function(h){return h.rule==='work';}).length === 2`, 8000), (await hits()).length);
  const w = (await hits()).filter((h) => h.rule === 'work');
  const b2 = JSON.parse(w[1].body).work;
  ok('   additional:true with the reason, and a key different from the spent one', b2.additional === true && b2.additional_reason === 'drive back to the barn' && b2.write_key === key2 && b2.write_key !== JSON.parse(w[0].body).work.write_key, b2);
  ok('   and then the sheet closes with "Hours recorded."', await waitFor(`/Hours recorded\\./.test((document.getElementById('toast')||{}).textContent||'') && !document.getElementById('dmHours')`, 8000), await toastNow());
}
/*@@END*/

/*@@SECTION B6*/
console.log('\n== B6: a failed readiness check on TODAY is not "no blockers" ==');
{
  const SAT = (await call('/api/operator/today')).data.saturday.date;
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ SF Driver ' + stamp, phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 4 });
  await call('/api/operator/availability', { body: { date: SAT, driver_id: d.data.driver_id, response: 'YES' } });
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'sf-' + stamp, customer_name: 'ZZ SF Customer ' + stamp,
    phone: phone(), address: '3 Silent Way, Cumming, GA 30040', service: 'STACKED', requested_date: SAT, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const jun = o.data && o.data.order_id;
  ok('a Saturday with a ready driver and an order exists to be checked', !!d.data.driver_id && !!jun, { d: d.data, o: o.data });
  const gotoTab = async (s) => { await click('.tab[data-screen="' + s + '"]'); await wait(700); };

  await rules([]);
  await gotoTab('more'); await gotoTab('today');
  ok('1. with the check working, the readiness card is drawn (control)', await waitFor(`document.querySelector('#preflightBody .card--preflight')`, 40000), await text('#preflightBody'));
  ok('   and shows no "could not check" line', !(await js(`document.querySelector('[data-preflight-error]')`)), null);

  await rules([{ m: 'GET', re: '/api/operator/saturday-preflight', id: 'pf', mode: 'html', status: 500 }]);
  await gotoTab('more'); await gotoTab('today');
  ok('2. the check fails (Worker error page): TODAY says it could not check, never silence',
    await waitFor(`document.querySelector('#preflightBody [data-preflight-error]')`, 40000), await text('#preflightBody'));
  const pb = (await text('#preflightBody')) || '';
  ok('   "Could not check Saturday’s readiness. HSF is not saying it is ready."', /Could not check Saturday.s readiness/.test(pb) && /not saying it is ready/.test(pb), pb);
  ok('   it offers CHECK AGAIN, and the box is not empty', /CHECK AGAIN/.test(pb) && pb.length > 20, pb);
  ok('   and the card does not claim the day is fine', !/cannot be sent yet|READY/i.test(pb.replace(/not saying it is ready/i, '')), pb);

  await rules([{ m: 'GET', re: '/api/operator/saturday-preflight', id: 'pf', mode: 'html', status: 500 }]);
  await click('#preflightBody [data-act="preflight-retry"]');
  await waitFor(`window.__hits.length >= 1`, 20000); await wait(800);
  ok('3. CHECK AGAIN asks again, and a second failure shows the same single message', (await hits()).length >= 1 &&
    (await js(`document.querySelectorAll('#preflightBody [data-preflight-error]').length`)) === 1, await text('#preflightBody'));

  await rules([]);
  await click('#preflightBody [data-act="preflight-retry"]');
  ok('4. when the check works again the card replaces the message', await waitFor(`document.querySelector('#preflightBody .card--preflight') && !document.querySelector('#preflightBody [data-preflight-error]')`, 40000), await text('#preflightBody'));
}
/*@@END*/

/*@@SECTION B4*/
console.log('\n== B4: APPROVE & SEND never says "Nothing was approved" when it cannot know ==');
{
  const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6177, count: 1 });
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ SF4 Driver ' + stamp, phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'sf4-' + stamp, customer_name: 'ZZ SF4 Near ' + stamp,
    phone: phone(), address: '12 Barn Lane ' + stamp.slice(-2) + ', Ball Ground, GA 30107', service: 'STACKED', requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ok('a day with a ready driver and a normal order exists', !!d.data.driver_id && !!(o.data && o.data.order_id), { d: d.data, o: o.data });
  const commitCount = async () => (((await call('/api/operator/export?entity=COUNTS')).data || {}).counts || {}).plan_commits;

  await rules([]);
  await click('.tab[data-screen="today"]');
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await click('[data-act="stage-go"]');
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change'));return 1;})()`);
  ok('the day opens', await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 60000));
  await click('[data-act="open-review"]');
  ok('review opens with APPROVE & SEND on offer', await waitFor(`document.querySelector('#reviewRoutes .route') && document.querySelector('#reviewBar [data-act="approve-all"]')`, 30000));
  const before = await commitCount();
  await js(`(function(){var c=document.getElementById('orderChecked');if(c&&!c.checked)c.click();var b=document.querySelector('#reviewBar [data-act="approve-all"]');if(b)b.scrollIntoView({block:'center'});return 1;})()`);
  await wait(300);

  /* The send is lost AND the status check cannot be answered: the page cannot know. */
  await rules([
    { m: 'POST', re: '/api/operator/plan', id: 'send', mode: 'reject' },
    { m: 'GET', re: '/api/operator/plan', id: 'check', mode: 'reject' }]);
  await click('#reviewBar [data-act="approve-all"]');
  if (await waitFor(`document.querySelector('[data-yes]')`, 10000)) await click('[data-yes]');
  /* approve-send-truth-4 (owner-review-train-1): the words sit in the send bar as its note, under the server's
     one SENT / NOT SENT head, instead of a separate status line. */
  ok('1. the lost send and the failed check: the note is shown in the send bar', await waitFor(`(function(){var s=document.querySelector('#reviewBar [data-send-note]');return s&&/./.test(s.textContent);})()`, 20000), await text('#reviewBar [data-send-note]'));
  const st = (await text('#reviewBar [data-send-note]')) || '';
  ok('   it says HSF could not confirm whether the day was approved', /could not confirm whether the day was approved/i.test(st), st);
  ok('   it does NOT say nothing was approved', !/Nothing was approved/i.test(st), st);
  ok('   it says the safe next step: tap APPROVE again, it cannot approve twice', /Tap APPROVE again; it cannot approve twice/.test(st), st);
  const btn = await js(`(function(){var b=document.querySelector('#reviewBar [data-act="approve-all"]');return b?{disabled:b.disabled,text:b.textContent}:null;})()`);
  ok('   and the button is back so the owner can tap it', btn && btn.disabled === false && /APPROVE/.test(btn.text), btn);
  eq('   (the stubbed send never reached the server: no plan was committed)', await commitCount(), before);
}
/*@@END*/

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
