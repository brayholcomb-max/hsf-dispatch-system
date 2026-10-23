/* THE DRIVER GROUP TEXT AND LYLE'S TEXT ON THE OPERATOR, AT 320 PX
 * (day-packet-1 2026-10-02; owner-review-train-3 2026-10-08).
 *
 *   1. A sent day: DRIVER & LYLE TEXTS opens one sheet with two drafts built from the plan as sent, each NOT SENT,
 *      with the plan's exact times and no marker. COPY changes nothing on the server. One primary action.
 *   2. I SENT IT records it (who, when, the words on screen, which may be edited); the card reads SENT.
 *   3. An equipment exception (a toggle on the driver's line) changes both drafts, so what was sent reads
 *      STALE, NEW PLAN with the old record kept and a new draft NOT SENT; turning it off makes it SENT again.
 *   4. The weather line is optional and never makes anything stale.
 *   5. A plan with a time missing: the draft carries (not in the plan yet), says so, and cannot be recorded as
 *      sent until the person takes it out of the text.
 *   6. The plan's time changes after it was sent: STALE, NEW PLAN, regenerated, NOT SENT, never auto-sent.
 *   7. An order is added to the sent day: PLAN CHANGED, no draft, nothing to copy.
 *   Every state: no sideways scroll at 320. No communication row is written by any of it.
 *
 *     node tests/browser/day-packet-1.browser.mjs
 * Invented ZZ drivers and customers, 555-01xx numbers and invented streets, on the LOCAL server. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';
import { CREW_CLOSING } from '../../functions/_lib/day-packet.mjs';
import { toldClockFromPlan } from '../../functions/_lib/told-barn-time.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 800) : '')); } else { passes++; console.log('PASS ' + l); } };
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
  console.log('\nNOT RUN: no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = (p, o = {}) => api(p, { method: o.method, body: o.body });
const stamp = String(Date.now()).slice(-6);
const [D] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6620, count: 1 });
const DRIVERS = [];
for (const [i, name] of ['ZZ Cedar Packet', 'ZZ Dune Packet'].entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 010-012' + i,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVERS.push({ id: d.data.driver_id, first: name.split(' ')[1] });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 2, evidence_note: 'day-packet fixture. Not a real measurement.' });
  await api('/api/operator/availability', { body: { date: D, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
}
const order = (k, i) => api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpkb-' + k + '-' + stamp,
  customer_name: 'ZZ Packetb ' + k + ' ' + stamp, phone: '(555) 010-013' + i, address: (400 + i) + ' Invented Sheet Rd, Cumming',
  service: 'STACKED', requested_date: D, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
for (const [i, k] of ['a', 'b', 'c'].entries()) await order(k, i);
ok('setup: a three-delivery day sent to the drivers', (await approveDay(call, D)).ok);
const comms0 = sql(`SELECT COUNT(*) FROM communication_events`);
const version = Number(sql(`SELECT version FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`));
const planned = JSON.parse(sql(`SELECT plan_json FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`));
const storedDrafts = async () => { for (let i = 0; i < 40; i++) { if (Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)}`)) >= 2) return true; await sleep(250); } return false; };
ok('setup: APPROVE & SEND drafted both texts', await storedDrafts());

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN: no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
const wide = () => js(`({ sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth })`);
const noSideways = async (label) => { const m = await wide(); ok(label + ': no sideways scroll at 320', m.sw <= m.vw + 1, m); };
const sheet = () => js(`(function(){ var sh = document.querySelector('#opSheet'); if (!sh) return 'null';
  var all = function (s) { return [].slice.call(sh.querySelectorAll(s)); };
  var card = function (k) { var c = sh.querySelector('[data-dp-card="' + k + '"]'); if (!c) return null;
    var ta = c.querySelector('textarea.dp-text'), sent = c.querySelector('[data-dp-sent-text]');
    return { state: c.getAttribute('data-dp-state'), pill: (c.querySelector('[data-dp-pill]') || {}).innerText || null,
      text: ta ? ta.value : (sent ? sent.innerText : null), gaps: (c.querySelector('[data-dp-gaps]') || {}).innerText || null,
      stale: !!c.querySelector('[data-dp-stale]'), oldText: (c.querySelector('.dp-text--old') || {}).textContent || null,
      meta: (c.querySelector('[data-dp-meta], [data-dp-sent]') || {}).innerText || null,
      copy: !!c.querySelector('[data-act="dp-copy"]'), sentBtn: !!c.querySelector('[data-act="dp-sent"]') }; };
  return JSON.stringify({ status: (sh.querySelector('[data-dp-status]') || { getAttribute: function () { return null; } }).getAttribute('data-dp-status'),
    group: card('DRIVER_GROUP'), lyle: card('LYLE'), primaries: all('.btn--primary').length,
    textareas: all('textarea.dp-text').length, text: sh.innerText }); })()`).then((t) => JSON.parse(String(t)));
const openPacket = async () => {
  await js(`(function(){ var o = document.getElementById('opSheet'); if (o) o.remove();
    var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'day-packet'); b.setAttribute('data-date', ${JSON.stringify(D)});
    (document.getElementById('main') || document.body).appendChild(b); b.click(); return 1; })()`);
  for (let i = 0; i < 40; i++) { if (await js(`!!document.querySelector('#opSheet [data-dp-status]')`)) break; await sleep(250); }
  await sleep(600);
};
const tapIn = (sel) => js(`(function(){ var b = document.querySelector('#opSheet ${sel}'); if (!b || b.disabled) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
const settle = async (check, n = 40) => { for (let i = 0; i < n; i++) { const s = await sheet(); if (check(s)) return s; await sleep(250); } return sheet(); };
const DASH = /[—–]/;

try {
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='DPK '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(OP)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  await sleep(3500);
  await chrome.setViewport(320, 700);
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="today"]'); if (t) t.click(); return 1; })()`);

  console.log('\n== 1. the sent day: two drafts, NOT SENT ==');
  await openPacket();
  let s = await sheet();
  eq('the sheet opens CURRENT', s.status, 'CURRENT');
  ok('two cards: the driver group text and Lyle\'s text, both NOT SENT, each in its own words', s.group && s.lyle && s.group.pill === 'NOT SENT' && s.lyle.pill === 'NOT SENT', [s.group && s.group.pill, s.lyle && s.lyle.pill]);
  ok('  Drafted from the plan\'s version, "Not sent."', new RegExp('from plan ' + version + '\\. Not sent').test(s.group.meta || '') && /Drafted from plan/.test(s.text), [s.group.meta, version]);
  /* crew-text-1 (owner 2026-10-17): the crew text is the schedule only. Each routed driver's line is his barn time from
     the sent plan, in the exact shape pay reads ("Name: at the barn H:MM AM"); the departure is no longer said.
     operator-walkthrough-fixes-1 (finding 7): the barn time is the TOLD time, the plan's start rounded down to the quarter
     and then 15 minutes earlier (told-barn-time.mjs), the same time his phone shows and pay starts from. */
  ok('  the drivers\' text has each driver\'s told barn time from the sent plan, exactly', planned.length > 0 && planned.every((a) => {
    const first = DRIVERS.find((d) => d.id === (a.driver_id || a.driverId)).first;
    return new RegExp('^' + first + ': at the barn ' + toldClockFromPlan(a.starts_at_barn) + '(, loads first)?\\.$', 'm').test(s.group.text);
  }), s.group.text);
  ok('  Lyle\'s text names when he must arrive, from the plan', /Be at the barn by \d{1,2}:\d{2} [AP]M, when /.test(s.lyle.text), s.lyle.text);
  /* crew-text-1 (owner 2026-10-17): the rules every driver already knows left the crew text; one closing line instead. */
  ok('  the rules every driver knows are gone; the one closing line ends it', !/One truck in the barn|Tap GO|FINISH DAY|looks wrong/.test(s.group.text) &&
    s.group.text.trim().endsWith(CREW_CLOSING), s.group.text);
  ok('  nothing is missing, so no marker; no em dash', !s.text.includes('(not in the plan yet)') && !DASH.test(s.group.text + s.lyle.text));
  eq('  exactly one primary action on the sheet, and it is I SENT IT on the first text', [s.primaries, await js(`(document.querySelector('#opSheet .btn--primary')||{}).innerText`)], [1, 'I SENT IT']);
  await noSideways('day texts, current');
  await chrome.screenshot('dpk-current-320');
  await tapIn('[data-dp-card="DRIVER_GROUP"] [data-act="dp-copy"]');
  await sleep(500);
  eq('COPY changed nothing on the server: still NOT SENT, no sent row', [Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND status = 'SENT'`)),
    (await api('/api/operator/day-packet?date=' + D)).data.packets.DRIVER_GROUP.state], [0, 'NOT_SENT']);

  console.log('\n== 2. I SENT IT ==');
  await js(`(function(){ var t = document.querySelector('#opSheet #dp_text_DRIVER_GROUP'); t.value = t.value + '\\nSee you there.'; return 1; })()`);
  await tapIn('[data-dp-card="DRIVER_GROUP"] [data-act="dp-sent"]');
  s = await settle((x) => x.group && x.group.state === 'SENT');
  eq('the driver group card reads SENT, by Bray', [s.group.state, s.group.pill, /^Sent by Bray at /.test(s.group.meta || '')], ['SENT', 'SENT', true]);
  ok('  and shows the words that were sent (the edit included)', /See you there\.$/.test(s.group.text), s.group.text);
  eq('  the record: one SENT row, sent_by BRAY, the exact words, the plan version', sql(`SELECT sent_by || '|' || plan_version || '|' || (sent_text LIKE '%See you there.') FROM day_packets WHERE delivery_date = ${lit(D)} AND kind = 'DRIVER_GROUP' AND status = 'SENT'`), 'BRAY|' + version + '|1');
  eq('  Lyle\'s is still NOT SENT, and the one primary moved to it', [s.lyle.state, s.primaries], ['NOT_SENT', 1]);
  await tapIn('[data-dp-card="LYLE"] [data-act="dp-sent"]');
  s = await settle((x) => x.lyle && x.lyle.state === 'SENT');
  eq('both sent', [s.group.state, s.lyle.state, s.primaries], ['SENT', 'SENT', 0]);
  await noSideways('day texts, sent');
  await chrome.screenshot('dpk-sent-320');

  console.log('\n== 3. an equipment exception ==');
  const cedar = DRIVERS[0];
  await js(`(function(){ var d = document.querySelector('#opSheet [data-dp-gear]'); if (d) d.open = true; return 1; })()`);
  await tapIn('[data-dp-driver="' + cedar.id + '"] [data-act="dp-equip"][data-item="wheelbarrow"]');
  s = await settle((x) => x.group && x.group.state === 'STALE_NEW_PLAN');
  eq('what was sent reads STALE, NEW PLAN (both texts name the exception)', [s.group.state, s.group.pill, s.lyle.state], ['STALE_NEW_PLAN', 'STALE, NEW PLAN', 'STALE_NEW_PLAN']);
  /* crew-text-1: the exception is said in his own block ("Using HSF's wheelbarrow today."), and the re-offer is only what changed. */
  ok('  the new draft carries the exception for him, and is NOT SENT (I SENT IT is offered again)', new RegExp('^' + cedar.first + ': at the barn [^\\n]*\\nUsing HSF\'s wheelbarrow today\\.$', 'm').test(s.group.text) && s.group.sentBtn && s.group.stale, s.group);
  ok('  the old words that were sent are kept, apart', /See you there\.$/.test(s.group.oldText || ''), s.group.oldText);
  await noSideways('day texts, stale');
  await chrome.screenshot('dpk-stale-320');
  await js(`(function(){ var n = document.querySelector('#opSheet #dp_note_${cedar.id}'); if (n) { n.value = 'his own is in the shop'; n.dispatchEvent(new Event('change', { bubbles: true })); } return 1; })()`);
  /* crew-text-1: the crew text is the schedule only, so the note ("Why (optional)") is the Operator's record of the
     exception and is not said to the group; it is kept on the day and the exception line stays in the draft. */
  const noteSaved = async () => { for (let i = 0; i < 40; i++) { if (sql(`SELECT note FROM day_packet_equipment WHERE delivery_date = ${lit(D)} AND driver_id = ${lit(cedar.id)}`) === 'his own is in the shop') return true; await sleep(250); } return false; };
  ok('  a note on the exception is saved with it', await noteSaved());
  s = await sheet();
  ok('  and the draft still carries the exception, not sent', /^Using HSF's wheelbarrow today\.$/m.test(s.group.text || '') && s.group.state === 'STALE_NEW_PLAN', s.group);
  await sleep(1100); // the app disables a tapped button for 0.9 s (double-tap guard); the settle above used to give it that time
  await tapIn('[data-dp-driver="' + cedar.id + '"] [data-act="dp-equip"][data-item="wheelbarrow"]');
  s = await settle((x) => x.group && x.group.state === 'SENT');
  eq('turned off again: the words that were sent are SENT again', [s.group.state, s.lyle.state], ['SENT', 'SENT']);

  console.log('\n== 4. weather: optional, never stale ==');
  await js(`(function(){ var d = document.querySelector('#opSheet [data-dp-gear]'); if (d) d.open = true; var w = document.querySelector('#opSheet #dp_weather'); w.value = 'Rain after 2 PM, bring dark gear'; return 1; })()`);
  await tapIn('[data-act="dp-weather"]');
  await sleep(1200);
  s = await sheet();
  eq('both texts stay SENT', [s.group.state, s.lyle.state], ['SENT', 'SENT']);
  eq('the saved line is on the day', (await api('/api/operator/day-packet?date=' + D)).data.weather_line, 'Rain after 2 PM, bring dark gear');
  await js(`(function(){ var w = document.querySelector('#opSheet #dp_weather'); w.value = ''; return 1; })()`);
  await tapIn('[data-act="dp-weather"]');
  await sleep(800);

  console.log('\n== 5. a time the plan does not hold: marked, and not recordable as sent ==');
  const original = sql(`SELECT plan_json FROM plan_versions WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${version}`);
  const holed = JSON.parse(original); const holedDriver = holed[holed.length - 1].driver_id || holed[holed.length - 1].driverId;
  holed[holed.length - 1].starts_at_barn = null;
  sql(`UPDATE plan_versions SET plan_json = ${lit(JSON.stringify(holed))} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${version}`);
  /* operator-walkthrough-fixes-1: the told barn time is also frozen with the approved route (routes.planned_schedule_json
     told_barn_at), and committed-plan.mjs reads that copy when the plan has none. A time the plan does not hold is a time
     neither holds, so the route's frozen copy is taken out too (and put back below). */
  const frozenRoute = sql(`SELECT id || '|' || planned_schedule_json FROM routes WHERE route_date = ${lit(D)} AND driver_id = ${lit(holedDriver)} AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`);
  const frozenId = frozenRoute.split('|')[0], frozenJson = frozenRoute.slice(frozenId.length + 1);
  { const fz = JSON.parse(frozenJson || 'null') || {}; fz.told_barn_at = null; fz.starts_at_barn = null;
    sql(`UPDATE routes SET planned_schedule_json = ${lit(JSON.stringify(fz))} WHERE id = ${lit(frozenId)}`); }
  await openPacket();
  s = await sheet();
  ok('the draft carries the marker where the barn arrival should be, and says how many things are missing', s.group.state === 'STALE_NEW_PLAN' && /at the barn \(not in the plan yet\)/.test(s.group.text) && /not in the plan yet/.test(s.group.gaps || ''), s.group);
  const sentBefore = Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND status = 'SENT'`));
  await tapIn('[data-dp-card="DRIVER_GROUP"] [data-act="dp-sent"]');
  await sleep(1100);
  eq('I SENT IT with the marker still in the text records nothing', Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND status = 'SENT'`)), sentBefore);
  await js(`(function(){ var t = document.querySelector('#opSheet #dp_text_DRIVER_GROUP'); t.value = t.value.split('\\n').filter(function (l) { return l.indexOf('(not in the plan yet)') === -1; }).join('\\n'); return 1; })()`);
  await sleep(1100); // the app disables a tapped button for 0.9 s (double-tap guard)
  await tapIn('[data-dp-card="DRIVER_GROUP"] [data-act="dp-sent"]');
  s = await settle((x) => x.group && x.group.state === 'SENT');
  ok('once the person has taken that line out of the text it can be recorded, and the record is what they sent', s.group.state === 'SENT' && !/not in the plan yet/.test(s.group.text), s.group);
  await noSideways('day texts, gap marked');
  await chrome.screenshot('dpk-gap-320');
  sql(`UPDATE plan_versions SET plan_json = ${lit(original)} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${version}`);
  sql(`UPDATE routes SET planned_schedule_json = ${lit(frozenJson)} WHERE id = ${lit(frozenId)}`);

  console.log('\n== 6. the plan\'s time changes after it was sent ==');
  const moved = JSON.parse(original); const mv = moved[0]; const oldBarn = mv.starts_at_barn; mv.starts_at_barn = oldBarn === '9:10 AM' ? '9:25 AM' : '9:10 AM';
  sql(`UPDATE plan_versions SET plan_json = ${lit(JSON.stringify(moved))} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${version}`);
  await openPacket();
  s = await sheet();
  ok('STALE, NEW PLAN with a regenerated draft, not sent for anyone', s.group.state === 'STALE_NEW_PLAN' && s.group.text.includes('at the barn ' + toldClockFromPlan(mv.starts_at_barn)) && s.group.sentBtn, s.group);
  eq('  the stored sent records are untouched (no new SENT row appeared)', Number(sql(`SELECT COUNT(*) FROM day_packets WHERE delivery_date = ${lit(D)} AND status = 'SENT'`)), sentBefore + 1);
  sql(`UPDATE plan_versions SET plan_json = ${lit(original)} WHERE delivery_date = ${lit(D)} AND status = 'APPROVED' AND version = ${version}`);

  console.log('\n== 7. an order is added to the sent day ==');
  await order('late', 9);
  await openPacket();
  s = await sheet();
  eq('PLAN CHANGED, NOT SENT YET', s.status, 'PLAN_CHANGED');
  ok('  no draft, nothing to copy', s.textareas === 0 && !s.group.copy && !s.lyle.copy, s);
  ok('  it says what changed', /not on anybody/.test(s.text), s.text.slice(0, 500));
  await noSideways('day texts, plan changed');
  await chrome.screenshot('dpk-plan-changed-320');

  console.log('\n== nothing is sent ==');
  eq('no customer communication row was written by any of this', sql(`SELECT COUNT(*) FROM communication_events`), comms0);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
