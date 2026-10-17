/* FIELD UX AUDIT (5.0H.85): the real screens Lyle and a driver meet on a normal
 * Saturday, photographed and measured with ONE instrument, so "before" and
 * "after" are the same numbers taken the same way.
 *
 *   node scripts/field-ux-audit.mjs --label before --group operator
 *   node scripts/field-ux-audit.mjs --label before --group driver
 *   options: --widths 320,375,390,430  --no-large  --out <dir>
 *
 * FOREGROUND AND SELF-CONTAINED. It migrates a throwaway database, starts its own
 * dev server on its own port, seeds synthetic data (every name starts "ZZ"),
 * captures, and stops the server before it returns. Nothing touches the shared
 * local database or production.
 *
 * Per screen it records: the primary actions, how many big buttons compete, the
 * scroll depth in screens, explanatory paragraphs, nested scroll containers,
 * sticky/fixed controls covering other controls, overlap, sideways scroll,
 * clipping, and engine/debug words a person should never have to read.
 */
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, existsSync, readdirSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Chrome } from '../tests/browser/_chrome.mjs';
import { ensureServer, stopServer, isUp, freePort } from './test-server.mjs';
import { seedProductionDay } from '../tests/fixtures/production-day.mjs';
import { approveDay } from '../tests/backend/_approve-helper.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const LABEL = arg('label', 'before');
const GROUP = arg('group', 'operator');
const WIDTHS = String(arg('widths', '320,375,390,430')).split(',').map(Number);
const LARGE = !process.argv.includes('--no-large');
const OUT = arg('out', join(ROOT, 'release', 'field-ux', LABEL));
const PORT = Number(arg('port', '8796'));
const API = 'http://127.0.0.1:' + PORT;
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* ---- a throwaway world ---------------------------------------------------- */
const PERSIST = mkdtempSync(join(tmpdir(), 'hsf-ux-audit-'));
const server = { child: null, adopted: false, restarts: [], starts: 0 };
let chrome = null;
const results = [];
let exitCode = 0;

/* MIGRATED ONCE, COPIED EACH RUN. Applying seventy migrations to a fresh database
   takes minutes, and a foreground run cannot spend them every time. The template
   is keyed by the newest migration, so a new migration builds a new template. */
const LATEST = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort().pop().replace(/\.sql$/, '');
const TEMPLATE = join(tmpdir(), 'hsf-ux-audit-template-' + LATEST);
function prepareTemplate() {
  if (existsSync(join(TEMPLATE, 'READY'))) return 'cached';
  rmSync(TEMPLATE, { recursive: true, force: true });
  mkdirSync(TEMPLATE, { recursive: true });
  const mig = spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply', 'hsf-shared-data',
    '--local', '--persist-to', TEMPLATE], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CI: 'true' }, timeout: 540000,
    /* wrangler prints a table per migration; the default 1 MB buffer overflowed
       and spawnSync killed it with SIGTERM (exit 143) seven seconds in. */
    maxBuffer: 64 * 1024 * 1024 });
  if (mig.status !== 0) throw new Error('migrations failed (exit ' + mig.status + '): ' + String(mig.stdout + mig.stderr).slice(-600));
  writeFileSync(join(TEMPLATE, 'READY'), LATEST);
  return 'built';
}
async function bringUp() {
  console.log('database template:', prepareTemplate(), '(' + LATEST + ')');
  cpSync(TEMPLATE, PERSIST, { recursive: true });
  await freePort(PORT);
  await ensureServer(server, PORT, 'field ux audit', { persistTo: PERSIST, logName: 'field-ux-server.log' });
  if (!(await isUp(PORT))) throw new Error('the audit server never came up');
}

/* ---- the instrument ------------------------------------------------------- */
const JARGON = /\b(JE|junior[- ]equivalents?|solver|engine|fingerprint|input_hash|plan_id|capacity_je|debug|idempotenc\w*|payload|endpoint|stale input|envelope)\b/i;
async function measure() {
  return chrome.eval(`(function(){
    /* Content inside a closed disclosure is one tap away, not on the screen.
       Chrome keeps it laid out (content-visibility) without painting it, so a
       plain box check counted it as visible. */
    var vis = function (n) { if (!n) return false; var s = getComputedStyle(n);
      if (s.visibility === 'hidden' || s.display === 'none') return false;
      if (n.closest && n.closest('details:not([open])') && !n.matches('summary') && !n.closest('summary')) return false;
      var r = n.getBoundingClientRect(); return r.width > 4 && r.height > 4; };
    var doc = document.documentElement;
    var all = [].slice.call(document.body.querySelectorAll('*'));
    var btns = [].slice.call(document.querySelectorAll('button, [role="button"], a.btn')).filter(vis);
    var big = btns.filter(function (b) { var r = b.getBoundingClientRect(); return r.height >= 52 && r.width >= window.innerWidth * 0.6; });
    var primary = [].slice.call(document.querySelectorAll('.btn--primary')).filter(vis);
    var prose = [].slice.call(document.querySelectorAll('p, .note-inline, .sub, .muted')).filter(vis)
      .filter(function (p) { return (p.textContent || '').replace(/\\s+/g, ' ').trim().length >= 90; });
    var scrollers = all.filter(function (n) { var s = getComputedStyle(n);
      return n !== doc && n !== document.body && /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4 && vis(n); });
    var pinned = all.filter(function (n) { var p = getComputedStyle(n).position; return (p === 'sticky' || p === 'fixed') && vis(n); });
    var controls = [].slice.call(document.querySelectorAll('button, input, select, a.btn, [data-act]')).filter(vis);
    var rects = controls.map(function (c) { return c.getBoundingClientRect(); });
    var overlaps = [];
    for (var i = 0; i < rects.length; i++) for (var j = i + 1; j < rects.length; j++) {
      if (controls[i].contains(controls[j]) || controls[j].contains(controls[i])) continue;
      var a = rects[i], b = rects[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
        if (overlaps.length < 4) overlaps.push((controls[i].textContent || controls[i].id || '').trim().slice(0, 16) + ' x ' + (controls[j].textContent || controls[j].id || '').trim().slice(0, 16));
    }
    var covered = [];
    pinned.forEach(function (p) { var pr = p.getBoundingClientRect();
      controls.forEach(function (c) { if (p.contains(c)) return; var r = c.getBoundingClientRect();
        if (r.top < pr.bottom - 1 && pr.top < r.bottom - 1 && r.left < pr.right - 1 && pr.left < r.right - 1)
          if (covered.length < 4) covered.push((c.textContent || c.id || '').trim().slice(0, 18)); }); });
    var text = (document.body.innerText || '');
    var jargon = text.match(${JARGON.toString()}g) || [];
    return {
      screens: Math.round(doc.scrollHeight / window.innerHeight * 10) / 10,
      primary: primary.map(function (b) { return (b.textContent || '').replace(/\\s+/g, ' ').trim(); }),
      big_buttons: big.length,
      buttons: btns.length,
      prose_paragraphs: prose.length,
      prose_sample: prose.slice(0, 2).map(function (p) { return (p.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 110); }),
      nested_scrollers: scrollers.length,
      pinned: pinned.length,
      covered_by_pinned: covered,
      overlaps: overlaps,
      sideways: doc.scrollWidth > window.innerWidth + 1,
      clipped: primary.some(function (b) { var r = b.getBoundingClientRect(); return r.right > window.innerWidth + 1 || r.left < -1; }),
      jargon: jargon.slice(0, 6)
    };
  })()`);
}
async function shoot(name) {
  const dims = await chrome.eval(`({w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight})`);
  const r = await chrome.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: dims.w, height: Math.min(dims.h, 5000), scale: 1 } });
  const file = join(OUT, name + '.png');
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  return file;
}
async function capture(state, task, prepare) {
  for (const w of WIDTHS) {
    for (const big of (LARGE ? [false, true] : [false])) {
      await chrome.setViewport(w, 844);
      await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; window.scrollTo(0,0); return 1; })()`);
      if (prepare) await prepare(w, big);
      await wait(700);
      let m;
      try { m = await measure(); } catch (e) { m = { error: String(e.message || e).slice(0, 200) }; }
      const file = await shoot([LABEL, GROUP, state, w + (big ? '-200' : '')].join('-'));
      results.push({ group: GROUP, state, task, width: w, large_text: big, ...m, file: file.slice(ROOT.length + 1) });
      writeFileSync(join(OUT, LABEL + '-' + GROUP + '-measurements.json'), JSON.stringify(results, null, 1));
      console.log(state.padEnd(14), String(w).padStart(3) + (big ? ' 200%' : '     '),
        '| screens', String(m.screens).padStart(4), '| primary', JSON.stringify(m.primary), '| big', m.big_buttons,
        '| prose', m.prose_paragraphs, '| scrollers', m.nested_scrollers, m.overlaps && m.overlaps.length ? '| OVERLAP ' + JSON.stringify(m.overlaps) : '',
        m.covered_by_pinned && m.covered_by_pinned.length ? '| COVERED ' + JSON.stringify(m.covered_by_pinned) : '',
        m.sideways ? '| SIDEWAYS' : '', m.clipped ? '| CLIPPED' : '', m.jargon && m.jargon.length ? '| JARGON ' + JSON.stringify(m.jargon) : '');
    }
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
}
const evalWait = async (cond, ms = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
};
const click = (sel) => chrome.eval(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b)return false;b.click();return true;})()`);

/* ---- operator ------------------------------------------------------------- */
async function operatorGroup() {
  const stamp = String(Date.now()).slice(-5);
  const sat = (off) => { const d = new Date(Date.now() + (7 * off + ((6 - new Date().getUTCDay() + 7) % 7 || 7)) * 86400000); return d.toISOString().slice(0, 10); };
  const DAY = sat(1), SENT_DAY = sat(2);

  /* A: first device setup, as a fresh phone meets it. */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await evalWait(`document.getElementById('enrollCard') && !document.getElementById('enrollCard').hidden`, 15000);
  await wait(1500);
  await capture('A-device-setup', 'Connect this phone');

  /* Enrol with the local test secret (a disposable server; never a real credential). */
  await chrome.eval(`(function(){ var t=document.getElementById('bootstrapToggle'); if(t && !t.hidden) t.click();
    document.getElementById('deviceLabel').value='ZZ Audit phone'; document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  await evalWait(`document.getElementById('main') && document.getElementById('main').children.length > 0 && document.getElementById('enrollCard').hidden`, 15000);

  const four = await seedProductionDay(api, { date: DAY, scenario: 'four', stamp });
  /* Production names four first-wave drivers; so does the audit's roster. */
  for (const id of four.drivers.slice(0, 4)) await api('/api/operator/roster', { body: { driver_id: id, preferred_group: true } });
  const sent = await seedProductionDay(api, { date: SENT_DAY, scenario: 'four', stamp: String(Number(stamp) + 7) });
  const approved = await approveDay((p, o) => api(p, o), SENT_DAY);
  if (!approved.ok) console.log('WARN: the sent-day fixture was not approved', approved.status);

  const openDay = async (date) => {
    await click('.tab[data-screen="today"]'); await wait(1200);
    if (!(await click('[data-act="stage-go"]'))) await click('[data-act="go-routes"]');
    await evalWait(`document.getElementById('routeDate')`, 15000);
    await chrome.eval(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()`);
    await evalWait(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && !!document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 30000);
    await wait(800);
  };

  /* B: TODAY, then the availability sheet. */
  await click('.tab[data-screen="today"]');
  await wait(2500);
  await capture('B-today', 'See what Saturday needs');
  await openDay(DAY);
  await click('[data-act="open-availability"]');
  await evalWait(`document.querySelector('#opSheet .sheet')`, 10000);
  await capture('B-availability', 'Record who can drive');
  await chrome.eval(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1;})()`);
  await wait(600);

  /* C: HSF's plan. D: review. E: route edit. */
  await openDay(DAY);
  await capture('C-plan', 'Understand HSF\'s plan');
  await click('[data-act="open-review"]');
  await evalWait(`!!document.querySelector('#reviewRoutes .route')`, 30000);
  await capture('D-review', 'Review, then send');
  await click('[data-act="edit-route"]');
  await evalWait(`!!document.querySelector('[data-drag-handle]')`, 15000);
  await capture('E-edit', 'Move a stop');
  await click('[data-act="edit-route"]'); await wait(400);
  await click('[data-act="close-review"]'); await wait(800);

  /* F: the sent day. */
  await openDay(SENT_DAY);
  await capture('F-sent', 'Know it went');

  /* G: day-before texts (TODAY's texts action for the sent day, when due). */
  await click('.tab[data-screen="today"]'); await wait(2000);
  const hadTexts = await chrome.eval(`(function(){ var b=document.querySelector('[data-act="texts-open"]'); if(!b) return false; b.click(); return true; })()`);
  if (hadTexts) { await evalWait(`document.querySelector('#opSheet .sheet')`, 10000); await capture('G-texts', 'Send the day-before texts'); }
  else { console.log('G-texts        no day-before texts action on TODAY for a far-future day (texts are due the day before)'); await capture('G-today-after-send', 'TODAY once the day is sent'); }
  await chrome.eval(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1;})()`);

  /* H: the Daily plan (PDF). */
  await chrome.eval(`(function(){ var m=document.getElementById('moreBtn'); if(m) m.click(); return 1; })()`); await wait(1000);
  await capture('H-more-menu', 'Find the fallback');
  await chrome.eval(`(function(){ var it=[].slice.call(document.querySelectorAll('[data-more], [data-act], .rowlink, button')).find(function(n){ return /Daily plan \(PDF\)/.test(n.textContent||''); }); if(it) it.click(); return !!it; })()`);
  await wait(1200);
  await chrome.eval(`(function(){ var d=document.getElementById('packetDate'); if(d){ d.value=${JSON.stringify(SENT_DAY)}; } var b=document.querySelector('[data-act="packet-load"]'); if(b) b.click(); return !!b; })()`);
  await wait(2500);
  await capture('H-print-saturday', 'The daily plan (PDF)');
}

/* ---- driver --------------------------------------------------------------- */
async function driverGroup() {
  const stamp = String(Date.now()).slice(-6);
  const d = new Date(Date.now() + 86400000).toISOString().slice(0, 10); // tomorrow: READY FOR TOMORROW is about tomorrow
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Audit Driver ' + stamp, phone: '(555) 085-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'Test fixture capacity.' } });
  for (const date of [today, d]) {
    await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
    for (let i = 0; i < 3; i++) {
      await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ux-' + stamp + '-' + date + '-' + i,
        customer_name: 'ZZ ' + ['Alder', 'Birch', 'Cedar'][i] + ' ' + stamp, phone: '(555) 086-' + String(Number(stamp.slice(-3)) * 3 + i).slice(-4),
        address: '110 Academy St, Canton, GA 30114', service: 'STACKED', requested_date: date, expected_home: 'YES',
        source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    }
    const a = await approveDay((p, o) => api(p, o), date);
    if (!a.ok) console.log('WARN: driver fixture day not approved', date, a.status, String(JSON.stringify(a.data || a.reason || (a.plan && a.plan.data)) || '').slice(0, 300));
  }

  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try{localStorage.clear();}catch(e){}
    try{ var regs=await navigator.serviceWorker.getRegistrations(); for (var i=0;i<regs.length;i++) await regs[i].unregister(); }catch(e){}
    try{ var ks=await caches.keys(); for (var j=0;j<ks.length;j++) await caches.delete(ks[j]); }catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1500);
  await capture('D0-first-open', 'Open the app for the first time');
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(token)});
    var st={}; try{ st=JSON.parse(localStorage.getItem('hsf_driver_settings_v1')||'{}'); }catch(e){}
    st.configured=true; st.driverName='ZZ Audit Driver'; localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st)); return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true }); return 1; })()`);
  await wait(3500);
  await capture('D1-home', 'Know what to do next');
  if (await click('[data-act="goto-checkapp"]')) { await wait(2500); await capture('D2-ready-for-tomorrow', 'Check the phone is ready'); await click('[data-act="step-back"]'); await wait(800); }
  await chrome.goto(API + '/'); await wait(2500);
  if (await click('[data-act="goto-load"]')) { await wait(1500); await capture('D3-load', 'Load the truck'); }
  await chrome.goto(API + '/'); await wait(2500);
  if (await click('[data-act="goto-stop"]')) { await wait(1500); await capture('D4-customer', 'Deliver to the customer'); }
  await chrome.goto(API + '/'); await wait(2500);
  if (await click('[data-act="finish-day"], [data-act="goto-finish"]')) { await wait(1500); await capture('D5-finish', 'Finish the day'); }
}

try {
  console.log('field ux audit —', LABEL, GROUP, 'widths', WIDTHS.join(','), LARGE ? '+ 200% text' : '');
  if (process.argv.includes('--prepare-only')) {
    console.log('database template:', prepareTemplate(), '(' + LATEST + ')');
  } else {
  await bringUp();
  chrome = await Chrome.launch(OUT);
  if (!chrome) throw new Error('no Chrome on this machine');
  if (GROUP === 'operator') await operatorGroup(); else await driverGroup();
  console.log('\nwrote', results.length, 'captures to', OUT.slice(ROOT.length + 1));
  }
} catch (e) {
  exitCode = 1;
  console.log('\nAUDIT FAILED:', String((e && e.stack) || e).slice(0, 900));
} finally {
  try { if (chrome) chrome.close(); } catch { /* already gone */ }
  try { await stopServer(server); } catch { /* already gone */ }
  await wait(800);
  try { rmSync(PERSIST, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log('server stopped:', !(await isUp(PORT)));
}
process.exit(exitCode);
