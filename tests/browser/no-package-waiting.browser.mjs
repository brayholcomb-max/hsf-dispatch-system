/* THE NO-PACKAGE QUESTION IS A SENT QUESTION, ON A PHONE (operator-release-b-3, Operator 5.0H.120.8).
 *
 * The NO_PACKAGE card (intake-no-package-1) offered TEXT every time. Now, at 390 and 320 wide:
 *   - COPY TEXT / TEXT records the question as asked: the card says "Asked just now. Waiting on their answer.", TEXT AGAIN is a quiet button;
 *   - ALREADY ASKED OUTSIDE THE APP puts an order in waiting without a text (Dorian's case);
 *   - the waiting box lists both; two days on (the test clock) the card offers FOLLOW UP, which records the nudge and goes quiet;
 *   - adding a package clears the card and the row.
 *
 *     API=http://127.0.0.1:8788 node tests/browser/no-package-waiting.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, { token = ADMIN, body = null, method = null } = {}) => {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
};
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN - no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9591, count: 1 });
let row = (1900 + (Number(stamp) % 1000)) * 10000 + 6500 + Number(stamp.slice(-3));
const mk = async (first, tag) => {
  const r = await api('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-nopkgw-' + tag + stamp, sheet_name: 'Orders', rows: [{ row_number: ++row, values: {
    'Submitted At': '2026-10-12 08:05:10', 'Status': 'New', 'Customer Name': first + ' Zznpw' + tag, 'Phone': '(555) 014-' + String(3100 + (Number(stamp) % 800) + tag.length),
    'Delivery Address': '9' + stamp.slice(-2) + ' Zznpw Hollow Rd ' + tag + ', Cumming 30040', 'Preferred Date': DAY, 'Time Window': '08:00–18:00', 'Stacking': 'no',
    'Stack Location': 'Gate code 4444', 'Line Items': '', 'Subtotal': '', 'Discount': '', 'Total': '', 'Has Custom': '', 'Payment Pref': 'cash' } }] } });
  const id = r.data && r.data.results && r.data.results[0] && r.data.results[0].order_id;
  if (id) sql("UPDATE orders SET created_at = '" + new Date(Date.now() - 30 * 60000).toISOString() + "' WHERE id = '" + id + "'");
  return { id, first, tag, name: first + ' Zznpw' + tag };
};
const A = await mk('Dorian', 'A');      // asked by TEXT/COPY on the card
const B = await mk('Wendell', 'B');      // asked outside the app
ok('fixtures: two orders that came through with no package', !!A.id && !!B.id, [A, B]);

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN - no Chrome'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
const waitFor = async (cond, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; await wait(300); } return false; };
const overflow = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
const cardInfo = (o) => js(`(function(){ var c = [].slice.call(document.querySelectorAll('#needsBody .exc, #urgentBody .exc')).filter(function (x) { return x.textContent.indexOf(${JSON.stringify(o.first)}) !== -1 && x.textContent.indexOf('no package') !== -1; })[0];
  if (!c) return null; var asked = c.querySelector('[data-no-package-asked]');
  return { asked: asked ? asked.textContent.replace(/\\s+/g, ' ').trim() : null, buttons: [].map.call(c.querySelectorAll('button, a.btn'), function (b) { return { act: b.getAttribute('data-act') || (b.hasAttribute('data-no-package-call') ? 'call' : ''), label: b.textContent.trim(),
    primary: b.classList.contains('btn--primary'), quiet: b.classList.contains('btn--quiet') }; }) }; })()`);
const goToday = async () => { await js(`(function(){ var t = document.querySelector('#tabs [data-screen="today"]'); if (t) t.click(); return 1; })()`); await wait(900); };
const showCards = async () => { await js(`(function(){ var m = document.querySelector('#main [data-act="today-more"]'); return 1; })()`); };

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'today' })); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard'); if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'NoPkgW ' + Date.now(); document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); }); })()`);
  ok('the Operator app opens', entry === 'UNLOCKED', { entry });
  /* the TODAY page with many cards shows one lead card; the rest are on the "more" page, so open it to see all of them */
  const openMore = () => js(`(function(){ var b = document.querySelector('#main [data-act="today-more"]'); if (b) b.click(); return 1; })()`);

  for (const cfg of [{ w: 390, h: 844 }, { w: 320, h: 568 }]) {
    const tag = cfg.w + 'x' + cfg.h;
    console.log('\n######## ' + tag + ' ########');
    await chrome.setViewport(cfg.w, cfg.h);
    if (cfg.w === 390) {
      await goToday(); await openMore();
      ok(tag + ' both cards are there, unasked: TEXT, COPY TEXT, OPEN THIS ORDER and ALREADY ASKED OUTSIDE THE APP', await waitFor(`document.querySelectorAll('[data-act="nopkg-outside"]').length >= 2`, 40000));
      const c0 = await cardInfo(A);
      ok(tag + '   no "Asked" line yet; the new action is quiet', !!c0 && c0.asked === null && c0.buttons.some((b) => b.act === 'nopkg-outside' && b.quiet), c0);
      await js(`(function(){ var b = document.querySelector('[data-act="nopkg-copy"][data-id="${A.id}"]'); if (b) b.click(); return 1; })()`);
      ok(tag + ' COPY TEXT records the question: "Asked just now ... Waiting on their answer."', await waitFor(`[].some.call(document.querySelectorAll('[data-no-package-asked]'), function (e) { return /Asked just now.*Waiting on their answer\\./.test(e.textContent); })`, 20000));
      ok(tag + '   once asked, the sent words are not on the card (orders-condensed-1)', await js(`![].some.call(document.querySelectorAll('#needsBody .exc'), function (c) { return c.textContent.indexOf(${JSON.stringify(A.first)}) !== -1 && c.querySelector('[data-no-package-text]'); })`));
      const c1 = await cardInfo(A);
      ok(tag + '   TEXT AGAIN is demoted (quiet), TEXT is no longer the primary action, no FOLLOW UP yet',
        !!c1 && c1.buttons.some((b) => b.label === 'TEXT AGAIN' && b.quiet && !b.primary) && !c1.buttons.some((b) => /^TEXT (?!AGAIN)[A-Z]+$/.test(b.label)) && !c1.buttons.some((b) => b.label === 'FOLLOW UP'), c1);
      ok(tag + '   the server has exactly one asked event', sql("SELECT COUNT(*) FROM communication_events WHERE order_id = '" + A.id + "' AND type = 'NO_PACKAGE_ASKED'") === '1');
      await js(`(function(){ var b = document.querySelector('[data-act="nopkg-sms"][data-id="${A.id}"]'); if (b) b.click(); return 1; })()`);
      ok(tag + '   TEXT AGAIN opens the two-step Google Voice sheet (the number first)', await waitFor(`document.getElementById('gvSheet') && document.getElementById('gvSheet').getAttribute('data-gv-step') === '1'`, 15000));
      await js(`(function(){ var c = document.getElementById('gvCancel'); if (c) c.click(); return 1; })()`);
      await wait(500);
      ok(tag + '   TEXT AGAIN records nothing more', sql("SELECT COUNT(*) FROM communication_events WHERE order_id = '" + A.id + "' AND type = 'NO_PACKAGE_ASKED'") === '1');
      await goToday(); await openMore();

      /* B: already asked outside the app */
      await waitFor(`document.querySelector('[data-act="nopkg-outside"][data-id="${B.id}"]')`, 20000);
      await js(`(function(){ var b = document.querySelector('[data-act="nopkg-outside"][data-id="${B.id}"]'); if (b) b.click(); return 1; })()`);
      ok(tag + ' ALREADY ASKED OUTSIDE THE APP asks to confirm first (no text goes anywhere)', await waitFor(`document.body.textContent.indexOf('YES, ALREADY ASKED') !== -1`, 10000));
      await js(`(function(){ var b = [].filter.call(document.querySelectorAll('button'), function (x) { return x.textContent.trim() === 'YES, ALREADY ASKED'; })[0]; if (b) b.click(); return 1; })()`);
      ok(tag + '   the order goes in waiting: the card says "(outside the app)"', await waitFor(`[].some.call(document.querySelectorAll('[data-no-package-asked]'), function (e) { return /outside the app/.test(e.textContent) && e.closest('.exc').textContent.indexOf(${JSON.stringify(B.first)}) !== -1; })`, 30000));
      eq2(sql("SELECT channel FROM communication_events WHERE order_id = '" + B.id + "' AND type = 'NO_PACKAGE_ASKED'"), 'OUTSIDE', 'the event is the OUTSIDE channel, no SMS recorded');
      ok(tag + '   and no customer text event exists for him', sql("SELECT COUNT(*) FROM communication_events WHERE order_id = '" + B.id + "' AND channel = 'SMS'") === '0');
    }
    const g = await overflow();
    ok(tag + ' nothing scrolls sideways', g <= 1, g);
    await chrome.screenshot('npw-today-' + tag);
  }

  /* THE WAITING BOX lists both */
  const box = await api('/api/operator/waiting');
  const rows = (box.data.rows || []).filter((r) => r.order_id === A.id || r.order_id === B.id);
  ok('the waiting box lists both as "Package answer", for Bray and Lyle alike', rows.length === 2 && rows.every((r) => r.kind === 'PACKAGE' && r.what === 'Package answer'), rows.map((r) => [r.order_id, r.kind, r.what]));

  /* TWO DAYS ON (the test clock) */
  console.log('\n######## the follow-up ########');
  await chrome.setViewport(390, 844);
  const NOW = Date.now() + 50 * 3600000;
  await js(`(function(){ if (!window.__realFetch) window.__realFetch = window.fetch;
    window.fetch = function (u, o) { var url = String(u);
      if (url.indexOf('/api/operator/today') !== -1 || url.indexOf('/api/operator/waiting') !== -1) {
        if (!o || !o.method || o.method === 'GET') url += (url.indexOf('?') === -1 ? '?' : '&') + 'now_ms=${NOW}';
        else { var b = JSON.parse(o.body || '{}'); b.now_ms = ${NOW}; o = Object.assign({}, o, { body: JSON.stringify(b) }); } }
      return window.__realFetch.call(window, url, o); }; return 1; })()`);
  await goToday(); await openMore();
  ok('two days on: the card for Dorian offers FOLLOW UP as its first action (primary-styled when it leads TODAY; TODAY quiets the cards that do not)', await waitFor(`[].some.call(document.querySelectorAll('#needsBody .exc'), function (c) { var first = c.querySelector('.rowcard-actions button, .rowcard-actions a'); return c.textContent.indexOf('Dorian') !== -1 && first && first.getAttribute('data-act') === 'nopkg-follow'; })`, 40000), await cardInfo(A));
  await chrome.screenshot('npw-followup-390');
  await js(`(function(){ var b = document.querySelector('[data-act="nopkg-follow"][data-id="${A.id}"]'); if (b) b.click(); return 1; })()`);
  ok('FOLLOW UP opens the two-step Google Voice sheet', await waitFor(`document.getElementById('gvSheet')`, 15000));
  await js(`(function(){ var c = document.getElementById('gvCancel'); if (c) c.click(); return 1; })()`);
  ok('FOLLOW UP records the nudge (once)', await waitFor(`true`) && (await (async () => { for (let i = 0; i < 30; i++) { if (sql("SELECT COUNT(*) FROM communication_events WHERE order_id = '" + A.id + "' AND type = 'WAIT_NUDGE_PACKAGE_SENT'") === '1') return true; await wait(300); } return false; })()));
  ok('  and the card goes quiet: no FOLLOW UP, the next one is days away', await waitFor(`[].some.call(document.querySelectorAll('#needsBody .exc'), function (c) { return c.textContent.indexOf('Dorian') !== -1 && !c.querySelector('[data-act="nopkg-follow"]') && /Follow-up in/.test(c.textContent); })`, 40000));
  await js(`(function(){ if (window.__realFetch) window.fetch = window.__realFetch; return 1; })()`);

  /* A PACKAGE CLEARS IT */
  const fix = await api('/api/operator/orders/' + A.id, { method: 'PATCH', body: { items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED' } });
  ok('the ordinary order edit gives Dorian a package', fix.status === 200, fix.data);
  await goToday(); await openMore();
  ok('the card is gone', await waitFor(`![].some.call(document.querySelectorAll('#needsBody .exc'), function (c) { return c.textContent.indexOf('Dorian') !== -1 && c.textContent.indexOf('no package') !== -1; })`, 40000));
  const after = (await api('/api/operator/waiting')).data.rows.filter((r) => r.order_id === A.id);
  ok('  and the row is gone from the waiting box', after.length === 0, after);
} catch (e) {
  console.log('FAIL the suite crashed: ' + (e && e.stack || e)); failures++;
} finally {
  chrome.close();
}
function eq2(a, b, label) { ok(label + '  got=' + JSON.stringify(a), a === b); }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
