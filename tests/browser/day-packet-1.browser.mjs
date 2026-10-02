/* DAY-PACKET-1 — THE DAY'S TEXTS ON THE OPERATOR, AT 320 PX (2026-10-02).
 *
 *   1. A sent day: DRIVER & LYLE TEXTS opens one sheet: CURRENT, each driver's blockers before the
 *      draft, the drafts, Lyle's day, the timeline; COPY works on a current packet.
 *   2. An order is added to the sent day: the kept packet opens STALE / PLAN CHANGED and nothing can
 *      be copied; REGENERATE is not offered while the day differs from what was sent.
 *   3. The repair is sent: the kept packet is STALE, REGENERATE builds it from the new routes, and the
 *      new drafts are CURRENT and copyable with the extra delivery.
 *   Every state: no sideways scroll at 320. Nothing is sent: no communication row is written.
 *
 *     node tests/browser/day-packet-1.browser.mjs
 * Invented ZZ drivers and customers, 555-01xx numbers and invented streets, on the LOCAL server. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = (p, o = {}) => api(p, { method: o.method, body: o.body });
const stamp = String(Date.now()).slice(-6);
const [D] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6620, count: 1 });
for (const [i, name] of ['ZZ Cedar Packet', 'ZZ Dune Packet'].entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 010-012' + i,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 2, evidence_note: 'day-packet-1 fixture. Not a real measurement.' });
  await api('/api/operator/availability', { body: { date: D, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
}
const order = (k, i) => api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpkb-' + k + '-' + stamp,
  customer_name: 'ZZ Packetb ' + k + ' ' + stamp, phone: '(555) 010-013' + i, address: (400 + i) + ' Invented Sheet Rd, Cumming',
  service: 'STACKED', requested_date: D, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
for (const [i, k] of ['a', 'b', 'c'].entries()) await order(k, i);
ok('setup: a three-delivery day sent to the drivers', (await approveDay(call, D)).ok);
const comms0 = sql(`SELECT COUNT(*) FROM communication_events`);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const wide = () => js(`({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })`);
const noSideways = async (label) => { const m = await wide(); ok(label + ': no sideways scroll at 320', m.sw <= m.vw + 1, m); };
const sheet = () => js(`(function(){ var sh = document.querySelector('#opSheet'); if (!sh) return 'null';
  var all = function (s) { return [].slice.call(sh.querySelectorAll(s)); };
  return JSON.stringify({ status: (sh.querySelector('[data-dp-status]') || {}).getAttribute ? sh.querySelector('[data-dp-status]').getAttribute('data-dp-status') : null,
    drivers: all('[data-dp-driver]').map(function (c) { return { name: (c.querySelector('h3') || {}).innerText,
      blockersFirst: (function () { var b = c.querySelector('.dp-blocker'), t = c.querySelector('.dp-text'); return !b || !t || (b.compareDocumentPosition(t) & 4) === 4; })(),
      text: (c.querySelector('.dp-text') || {}).innerText || null,
      copy: (function () { var b = c.querySelector('[data-act="dp-copy"]'); return b ? !b.disabled : null; })() }; }),
    lyle: (sh.querySelector('[data-dp-lyle] .dp-text') || {}).innerText || '',
    lyleCopy: (function () { var b = sh.querySelector('[data-dp-lyle] [data-act="dp-copy"]'); return b ? !b.disabled : null; })(),
    timeline: all('.dp-timeline li').length,
    regen: !!sh.querySelector('[data-act="dp-regen"]'),
    text: sh.innerText }); })()`).then((t) => JSON.parse(String(t)));
const openPacket = async () => {
  await js(`(function(){ var o = document.getElementById('opSheet'); if (o) o.remove();
    var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'day-packet'); b.setAttribute('data-date', ${JSON.stringify(D)});
    (document.getElementById('main') || document.body).appendChild(b); b.click(); return 1; })()`);
  for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('#opSheet [data-dp-status], #opSheet #dpBody')`)) break; await sleep(250); }
  await sleep(500);
};

try {
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='DPK '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(OP)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  await sleep(3500);
  await chrome.setViewport(320, 700);

  console.log('\n== 1. the sent day ==');
  /* The entry point is on the sent day's plan card. */
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="today"]'); if (t) t.click(); return 1; })()`);
  await openPacket();
  let s = await sheet();
  eq('the sheet opens CURRENT', s.status, 'CURRENT');
  eq('one card per driver on the sent routes', s.drivers.length, Number(sql(`SELECT COUNT(*) FROM routes WHERE route_date = '${D}' AND status = 'APPROVED'`)));
  ok('  by first name', s.drivers.every((d) => /^(Cedar|Dune)$/.test(d.name)), s.drivers.map((d) => d.name));
  ok('  each blocker sits before its draft', s.drivers.every((d) => d.blockersFirst), s.drivers);
  ok('  phones never opened are named (PHONE NOT SET UP), addressed by first name', /PHONE NOT SET UP Ask (Cedar|Dune) to open HSF/.test(s.text), s.text.slice(0, 600));
  ok('  drafts carry the gear line and no em dash', s.drivers.every((d) => d.text && /strap and wheelbarrow/.test(d.text) && !/[—–]/.test(d.text)), s.drivers.map((d) => d.text));
  ok('  COPY is offered on a current packet', s.drivers.every((d) => d.copy === true) && s.lyleCopy === true, s);
  ok('  Lyle\'s day says when he is done', /Last barn task: /.test(s.lyle) && /Not on you:/.test(s.lyle), s.lyle);
  ok('  the timeline is there', s.timeline >= 4, s.timeline);
  await noSideways('day texts, current');
  await chrome.screenshot('dpk-current-320');

  console.log('\n== 2. an order is added to the sent day ==');
  await order('late', 9);
  await openPacket();
  s = await sheet();
  eq('the kept packet opens PLAN CHANGED', s.status, 'PLAN_CHANGED');
  ok('  nothing can be copied, and the old drafts are not even shown', s.drivers.every((d) => d.copy === null && d.text === null) && s.lyleCopy === null && !s.lyle, s);
  eq('  and REGENERATE is not offered until the new routes are sent', s.regen, false);
  ok('  it says what changed', /not on anybody/.test(s.text), s.text.slice(0, 500));
  await noSideways('day texts, plan changed');
  await chrome.screenshot('dpk-plan-changed-320');

  console.log('\n== 3. the repair is sent ==');
  const env1 = (await call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
  const sent = await call('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: env1.plan_id, server_plan_token: env1.server_plan_token,
    input_hash: env1.input_hash, plan_fingerprint: env1.plan_fingerprint, source: 'REPAIR', idempotency_key: 'dpkb-repair-' + stamp,
    assignments: (env1.plan && env1.plan.assignments) || [] } });
  ok('setup: the repair is sent', sent.status === 200, sent.data);
  await openPacket();
  s = await sheet();
  eq('the kept packet opens STALE, with REGENERATE', [s.status, s.regen], ['STALE', true]);
  ok('  and its old drafts are hidden, so they cannot be copied by hand', s.drivers.every((d) => d.copy === null && d.text === null), s.drivers);
  await noSideways('day texts, stale');
  await chrome.screenshot('dpk-stale-320');
  await js(`document.querySelector('#opSheet [data-act="dp-regen"]').click()`);
  for (let i = 0; i < 40; i++) { if (await js(`(document.querySelector('#opSheet [data-dp-status]')||{}).getAttribute && document.querySelector('#opSheet [data-dp-status]').getAttribute('data-dp-status') === 'CURRENT'`)) break; await sleep(250); }
  s = await sheet();
  eq('REGENERATE: CURRENT again', s.status, 'CURRENT');
  const total = s.drivers.reduce((n, d) => n + Number(((d.text || '').match(/(\d+) deliver/) || [0, 0])[1]), 0);
  eq('  built from the new routes: four deliveries', total, 4);
  ok('  and copyable', s.drivers.filter((d) => d.text).every((d) => d.copy === true), s.drivers);
  await noSideways('day texts, regenerated');
  await chrome.screenshot('dpk-regenerated-320');

  console.log('\n== nothing is sent ==');
  eq('no communication row was written by any of this', sql(`SELECT COUNT(*) FROM communication_events`), comms0);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
