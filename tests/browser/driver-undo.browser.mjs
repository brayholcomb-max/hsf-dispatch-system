/* THE WAY BACK, AND THE CUSTOMER'S NUMBER ON THE STOP (driver-undo-1, owner Bray, Sun 2026-11-22 12:25 PM).
 *
 * "Ansel is at the Sudbury's house... nobody is answering. He didn't get the chance to send a text to him because he
 * accidentally hit that he sent it, and he wasn't able to go back... Needs their number so he can contact them."
 *
 * The real Driver app (this worktree's index.html, app.js, styles.css, served by a tiny static server this suite runs:
 * no dev server, no database), at 390 px, on one open stop held on the phone. HSF.shared.mirror is replaced by a
 * recorder so every fact the phone would send is seen with its event id:
 *   1. THE CUSTOMER AT THE TOP of every page: the name, the number in full, Call (tel:) and Text (sms:); under the page
 *      the whole card: address, where it goes, the note (gate code), the promised time, and the map
 *   2. "I already sent it. Start driving" with no text opened: the drive page asks "Did <name> get your arrival text?"
 *      with Send the arrival text; that takes him back to the text (UNDO naming the ETA_SENT he took back), and the real
 *      send afterwards records a NEW ETA_SENT
 *   3. "I'm parked" too soon: the next page has "Not parked yet? Undo"; it lands back on the drive page (UNDO naming
 *      that PARKED), and the next "I'm parked" is a new PARKED
 *   4. Start unloading can be taken back the same way
 *   5. AFTER DELIVERED nothing on the stop offers a way back, and a stray undo tap records nothing
 *   6. THE BARN: LOAD READY can be taken back until GO ("Not ready yet? Fix the count", LOAD_REOPENED), never after
 * Screenshots: driver-undo-01-contact-390, driver-undo-02-eta-check-390, driver-undo-03-parked-undo-390.
 *
 *   node tests/browser/driver-undo.browser.mjs
 *
 * Synthetic ZZ customer, a 555-01xx number, an invented street. */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chrome } from './_chrome.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(String(req.url || '/').split('?')[0].split('#')[0]);
  /* No API here: the phone is unpaired and offline-first, which is the point (the card is what is on the phone). */
  if (path.startsWith('/api/')) { res.statusCode = 503; res.end('{}'); return; }
  const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(ROOT, rel));
    res.setHeader('Content-Type', TYPES[extname(rel)] || 'application/octet-stream');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { server.close(); console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; }
const stopJs = (body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift(); var s = (sh.stops || [])[0]; if (!s) return 'NO_STOP'; ${body} })()`);
const tap = async (sel) => { const r = await js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`); await wait(450); return r; };
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const calls = async () => JSON.parse(await js(`JSON.stringify(window.__mirror || [])`));
const shot = async (name) => { await wait(300); await chrome.screenshot(name); };

const PHONE = '(555) 012-3456';
try {
  await chrome.setViewport(390, 844);
  await chrome.goto(BASE + '/index.html');
  /* A set-up phone (the name tapped once), as every driver's is. */
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: 'ZZ Ansel' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true }));
    return 1; })()`);
  await chrome.goto(BASE + '/?undo=1#/home'); await wait(1500);
  ok('the Driver app boots from this worktree', await waitFor(`window.HSFApp && window.HSFApp.newStop && window.HSF && window.HSF.shared`, 20000));

  /* One open stop on the phone, the route under way, and the shared layer recording what it would send. */
  await js(`(function(){
    window.__mirror = []; var n = 0;
    HSF.shared.mirror = function (type, stop, payload, opts) {
      var id = (opts && opts.eventId) || ('ev-' + (++n));
      window.__mirror.push({ type: type, id: id, payload: payload || {} });
      return { durable: true, event_id: id };
    };
    var a = HSFApp, sh = a.getShift(), s = a.newStop();
    s.name = 'Martha Zzsutherfield'; s.title = 'Ms.'; s.phone = ${J(PHONE)};
    s.address = '41 Invented Hollow Rd, Cumming, GA 30040'; s.pkg = 'JUNIOR'; s.service = 'STACKED'; s.amountDue = '345.00';
    s.notes = 'Gate code 4412. Dog in the back yard.'; s.placement = 'Left of the garage, against the fence';
    s.promiseKind = 'AFTER'; s.promiseOpenMin = 12 * 60; s.promiseCloseMin = 18 * 60;
    s.flow.enoughWood = true; s.flow.step = 'navigate';
    sh.stops = [s]; sh.startedAt = Date.now(); sh.startRouteSent = true; sh.truckConfirmed = true;
    a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 1; })()`);
  await wait(600);

  console.log('\n== 1. the customer, at the top and under every page ==');
  /* driver-undo-1, owner call 2026-11-22: the name and the number share the Show customer row, so the top of the page is
     no taller than before (the minute buttons and the door's statement stay above the fold); the number is the Call
     link; Call and Text buttons live in the card under the page. */
  const strip = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('#main [data-contact-strip]'); if (!c) return null;
    var tel = c.querySelector('a[href^="tel:"][data-contact-phone="1"]'), chip = c.querySelector('[data-show-customer]');
    var main = document.getElementById('main'); var first = main.innerText.replace(/\\s+/g, ' ').trim().indexOf('Martha \u00b7 (555) 012-3456') === 0;
    var line = c.querySelector('.rd-contact-line').getBoundingClientRect(), cr = chip ? chip.getBoundingClientRect() : null;
    return { text: c.innerText.replace(/\\s+/g, ' ').trim(), tel: tel && tel.getAttribute('href'), first: first,
      height: Math.round(c.getBoundingClientRect().height), chipHeight: cr ? Math.round(cr.height) : null,
      oneRow: !!cr && Math.abs((line.top + line.bottom) / 2 - (cr.top + cr.bottom) / 2) < 3,
      telVisible: !!tel && tel.getBoundingClientRect().right <= (cr ? cr.left : 9999) && tel.getBoundingClientRect().width > 60 }; })())`));
  ok('the stop page starts with the name and the number in full', strip && strip.first && strip.text.indexOf(PHONE) !== -1, strip);
  ok('  on the Show customer row, one row, no taller than the chip (the page grows by nothing)', !!strip && strip.oneRow &&
    strip.height <= strip.chipHeight && (await js(`document.querySelectorAll('#main [data-show-customer]').length`)) === 1, strip);
  eq('  the number itself is the Call link (tap = call), whole and beside the chip', [strip && strip.tel, strip && strip.telVisible], ['tel:5550123456', true]);
  const card = await js(`(function(){ var c = document.querySelector('#main [data-contact-card]'); return c ? c.innerText.replace(/\\s+/g, ' ') : ''; })()`);
  ok('  under the page: the whole card (number, address, where it goes, the note, the promised time, the map)',
    card.indexOf(PHONE) !== -1 && /41 Invented Hollow Rd/.test(card) && /Left of the garage/.test(card) && /Gate code 4412/.test(card) &&
    /Not before 12:00/.test(card) && await has('#main [data-contact-card] [data-nav-app]'), card.slice(0, 400));
  ok('  and its own Call and Text', await has('#main [data-contact-card] a[href="tel:5550123456"]') && await has('#main [data-contact-card] a[href="sms:5550123456"]'));
  await shot('driver-undo-01-contact-390');

  console.log('\n== 2. "I already sent it" when it did not go ==');
  eq('the arrival-text page is up', await has('[data-eta-page]'), true);
  await tap('[data-act="rd-eta-min"][data-v="15"]');
  eq('  "I already sent it. Start driving" is offered', await tap('[data-act="start-driving"][data-sent]'), 'OK');
  let m = await calls();
  const eta1 = m.find((c) => c.type === 'ETA_SENT');
  ok('  it recorded ETA_SENT and STARTED_DRIVING', !!eta1 && m.some((c) => c.type === 'STARTED_DRIVING'), m.map((c) => c.type));
  ok('the drive page asks "Did Martha get your arrival text?"', await has('[data-problem="eta-check"] [data-act="rd-undo-eta"]') &&
    /Did Martha get your arrival text\?/.test(await js(`document.getElementById('main').innerText`)));
  ok('  the number is still at the top, tap to call; Text is in the card under the page', await has('#main [data-contact-strip] a[href="tel:5550123456"]') &&
    await has('#main [data-contact-card] a[href="sms:5550123456"]'));
  await shot('driver-undo-02-eta-check-390');
  await tap('[data-act="rd-undo-eta"]');
  m = await calls();
  const undo1 = m.filter((c) => c.type === 'UNDO').pop();
  eq('Send the arrival text: an UNDO naming that ETA_SENT', undo1 && [undo1.payload.undoes, undo1.payload.undoes_event_id], ['ETA_SENT', eta1 && eta1.id]);
  eq('  back on the arrival-text page, with a fresh time to pick', [await has('[data-eta-page]'), await has('[data-act="rd-eta-min"]'),
    await stopJs(`return [s.flow.etaTextSent, s.flow.startedDriving];`)], [true, true, [false, true]]);
  await tap('[data-act="rd-eta-min"][data-v="10"]');
  await stopJs(`s.flow.etaTextOpenedAt = Date.now(); HSFApp.saveShift(); HSFApp.render(); return 1;`);   /* he tapped Text (Messages opened) */
  await wait(300);
  eq('  he sent it: "I sent it. Start driving"', await tap('[data-act="start-driving"][data-sent]'), 'OK');
  m = await calls();
  const etas = m.filter((c) => c.type === 'ETA_SENT');
  ok('  a NEW ETA_SENT, and no second STARTED_DRIVING', etas.length === 2 && etas[1].id !== etas[0].id &&
    m.filter((c) => c.type === 'STARTED_DRIVING').length === 1, m.map((c) => c.type + ':' + c.id));
  ok('  the drive page has the quiet way back, no question (the text was opened here)', !(await has('[data-problem="eta-check"]')) &&
    await has('[data-undo="ETA_SENT"] [data-act="rd-undo-eta"]'));

  console.log('\n== 3. "I’m parked" too soon ==');
  await tap('[data-act="rd-parked"]');
  m = await calls();
  const park1 = m.filter((c) => c.type === 'PARKED').pop();
  const stepNow = await stopJs(`return s.flow.step;`);
  ok('I’m parked: PARKED recorded, on to the next page (' + stepNow + ')', !!park1 && stepNow !== 'navigate');
  ok('  that page has "Not parked yet? Undo"', await has('#main [data-undo="PARKED"] [data-act="rd-undo-parked"]'));
  await shot('driver-undo-03-parked-undo-390');
  await tap('[data-act="rd-undo-parked"]');
  m = await calls();
  const undo2 = m.filter((c) => c.type === 'UNDO').pop();
  eq('  Undo: an UNDO naming that PARKED', undo2 && [undo2.payload.undoes, undo2.payload.undoes_event_id], ['PARKED', park1 && park1.id]);
  eq('  back on the drive page, not parked, the stop clock cleared', [await stopJs(`return [s.flow.step, s.flow.parked, s.flow.serviceStartedAt];`),
    await has('[data-act="rd-parked"]')], [['navigate', false, null], true]);
  await tap('[data-act="rd-parked"]');
  m = await calls();
  const parks = m.filter((c) => c.type === 'PARKED');
  ok('  the real "I’m parked" is a new PARKED', parks.length === 2 && parks[1].id !== parks[0].id, parks);

  console.log('\n== 4. Start unloading, taken back ==');
  await stopJs(`s.lines = null; s.flow.unloadStartedAt = Date.now(); HSFApp.saveShift(); return 1;`);
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-undo-unload'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id);
    b.id = 'zzUndoUnload'; document.getElementById('main').appendChild(b); return 1; })()`);
  await tap('#zzUndoUnload');
  m = await calls();
  const undo3 = m.filter((c) => c.type === 'UNDO').pop();
  eq('Undo start unloading: an UNDO for UNLOAD_STARTED, and the clock is off', [undo3 && undo3.payload.undoes, await stopJs(`return [s.flow.unloadStartedAt, s.flow.unloadUndos];`)],
    ['UNLOAD_STARTED', [null, 1]]);

  console.log('\n== 5. after DELIVERED there is no way back ==');
  await stopJs(`s.flow.deliveredRecordedAt = Date.now(); s.flow.step = 'door'; HSFApp.saveShift(); location.hash = '#/stop/' + s.id; HSFApp.render(); return 1;`);
  await wait(400);
  const before = (await calls()).length;
  eq('no Undo on the page once the wood is delivered', await js(`document.querySelectorAll('#main [data-undo]').length`), 0);
  await stopJs(`s.flow.step = 'navigate'; HSFApp.saveShift(); HSFApp.render(); return 1;`);
  await wait(300);
  eq('  not on the drive page either', await js(`document.querySelectorAll('#main [data-undo], #main [data-problem="eta-check"]').length`), 0);
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-undo-parked'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id);
    b.id = 'zzUndoLate'; document.getElementById('main').appendChild(b); return 1; })()`);
  await tap('#zzUndoLate');
  eq('  a stray undo tap records nothing and he stays parked', [(await calls()).length - before, await stopJs(`return s.flow.parked;`)], [0, true]);
  ok('  the customer’s number is still on the page', await has('#main [data-contact-strip] a[href="tel:5550123456"]'));

  console.log('\n== 6. the barn: LOAD READY taken back before GO ==');
  await js(`(function(){ window.__loads = []; HSF.shared.recordLoad = function (o) { window.__loads.push(o); return Promise.resolve({ ok: true }); };
    var sh = HSFApp.getShift(); sh.sharedRoute = sh.sharedRoute || {}; sh.sharedRoute.route_id = 'rte_zz_undo';
    sh.loads = { '1': { confirmedAt: new Date().toISOString(), wood: 'MEXICAN' } }; HSFApp.saveShift(); location.hash = '#/load/1'; HSFApp.render(); return 1; })()`);
  await wait(500);
  ok('a ready load still at the barn offers "Not ready yet? Fix the count"', await has('#main [data-undo="LOAD_CONFIRMED"] [data-act="load-reopen"]'),
    (await js(`(document.getElementById('main') || document.body).innerText.slice(0, 300)`)));
  await tap('[data-act="load-reopen"]');
  const lds = JSON.parse(await js(`JSON.stringify(window.__loads)`));
  eq('  tapped: the load is open again and HSF is told LOAD_REOPENED (take-back 1)', [await js(`HSFApp.getShift().loads['1'].confirmedAt || null`),
    lds.map((l) => [l.event, l.seq, l.loadIndex])], [null, [['LOAD_REOPENED', 1, 1]]]);
  await js(`(function(){ var st = HSFApp.getShift().loads['1']; st.confirmedAt = new Date().toISOString(); st.leftBarnAt = new Date().toISOString(); HSFApp.saveShift(); HSFApp.render(); return 1; })()`);
  await wait(300);
  eq('  after GO there is no way back', await has('#main [data-act="load-reopen"]'), false);

  const sideways = await js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
  eq('nothing scrolls sideways at 390 px', sideways, false);
} catch (e) {
  failures++; console.log('FAIL the suite threw: ' + (e && e.stack || e));
} finally {
  try { chrome.close(); } catch {}
  server.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
