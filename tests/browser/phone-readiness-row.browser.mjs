/* CAN EACH DRIVER LEAVE THE BARN WITH NO SIGNAL? (FR1, Part 2) — what Lyle sees on TODAY.
 *
 * On 2026-09-25 Lowell's Saturday route never reached his phone and nobody could see it. This
 * puts two synthetic drivers on the upcoming Saturday with approved routes: one whose phone
 * reported the route and the whole app, one whose phone has never checked in. TODAY must show
 * one compact row each, the second with one plain action, at phone widths and largest text.
 *
 * The routes are inserted for this suite and removed again at the end, so no later suite sees
 * an approved Saturday it did not make. Synthetic names only.
 *   node tests/browser/phone-readiness-row.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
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
  headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) }; };
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const SAT = (await api('/api/operator/today')).data.saturday.date;
const GEN = (/hsf-driver-v\d+/.exec(readFileSync('precache-manifest.js', 'utf8')) || [])[0];
const stamp = String(Date.now()).slice(-5);
const mkDriver = async (tag, n) => (await api('/api/operator/drivers', { body: {
  display_name: 'Zphone' + tag + ' Row ' + stamp, phone: '(555) 07' + n + '-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
const ready = await mkDriver('ready', 6);
const silent = await mkDriver('silent', 7);
const approvedAt = new Date(Date.now() - 60000).toISOString();
const ROUTES = [];
for (const d of [ready, silent]) {
  const id = 'rte_fr1row_' + d.driver_id.slice(-8);
  sql(`INSERT INTO routes (id, route_date, driver_id, status, approved_at, version, created_at, updated_at)
       VALUES (${lit(id)}, ${lit(SAT)}, ${lit(d.driver_id)}, 'APPROVED', ${lit(approvedAt)}, 1, ${lit(approvedAt)}, ${lit(approvedAt)})`);
  ROUTES.push(id);
}
/* The ready phone reports the route and the whole current app, with a leftover older app beside
   it: the MIXED_GENERATION that put a false red on Conrad's phone. */
const rep = await api('/api/driver/phone-ready', { token: ready.device_token, body: {
  for_date: SAT, app_build: 'fr1-row', cache_generation: GEN, verdict: 'NOT_READY',
  reason_codes: ['MIXED_GENERATION'], sw_controlling: true, cache_complete: true, storage_persisted: true,
  storage_probe: true, queue_probe: true, queue_corrupt: false, identity_ok: true,
  route_ready: true, route_on_server: 'ROUTE', route_id: ROUTES[0], route_version: 1,
  local_route_id: ROUTES[0], local_route_version: 1, stop_count_server: 0, stop_count_local: 0,
  unsent_events: 0, dead_events: 0 } });
eq('the ready phone reports', rep.status, 200);

const cleanup = () => {
  try {
    sql(`DELETE FROM device_readiness WHERE driver_id IN (${lit(ready.driver_id)}, ${lit(silent.driver_id)})`);
    sql(`DELETE FROM routes WHERE id IN (${ROUTES.map(lit).join(',')})`);
    sql(`UPDATE driver_devices SET active = 0 WHERE driver_id IN (${lit(ready.driver_id)}, ${lit(silent.driver_id)})`);
    sql(`UPDATE drivers SET active = 0 WHERE id IN (${lit(ready.driver_id)}, ${lit(silent.driver_id)})`);
  } catch (e) { console.log('cleanup: ' + e.message); }
};

const today = await api('/api/operator/today');
const rows = ((today.data && today.data.saturday && today.data.saturday.phone_readiness) || [])
  .filter((p) => p.driver_id === ready.driver_id || p.driver_id === silent.driver_id);
eq('TODAY carries one phone row per driver on an approved route', rows.length, 2);

const chrome = await Chrome.launch('tests/browser/artifacts');
const shots = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 25000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

try {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='FR1 '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
    return 'OPEN';})()`);
  await wait(3500);
  ok('TODAY draws the driver phones card', await waitFor(`document.querySelector('.card--phones [data-driver-id=${JSON.stringify(silent.driver_id)}]')`, 30000));
  /* TODAY-FOCUS-1: the phones card is the day's status, one tap away under "Recent changes"; what
     needs Lyle about a phone is its own card on the list, whose button opens this. */
  ok('  behind the one Recent changes link, one tap away', await js(`(function(){var b=document.getElementById('recentBox');
    var c=document.querySelector('.card--phones'); if(!b||!c||!b.contains(c)||b.open) return false;
    document.getElementById('recentLink').click(); return b.open;})()`));
  /* operator-redesign-1: Recent changes is on the plan path's page; it is read there. */
  await js(`window.__hsfShowCard('.card--phones')`); await wait(500);

  const row = (id) => js(`(function(){var r=document.querySelector('.card--phones [data-driver-id=${JSON.stringify(id)}]');
    if(!r)return null;return {text:(r.innerText||'').replace(/\\s+/g,' ').trim(),state:r.getAttribute('data-phone-state'),
      buttons:r.querySelectorAll('button').length};})()`);
  const r1 = await row(ready.driver_id), r2 = await row(silent.driver_id);
  eq('the ready driver reads READY', r1 && r1.state, 'READY');
  ok('  route current, offline ready, checked at a time',
     r1 && /ROUTE: Current ✓/.test(r1.text) && /OFFLINE: Ready ✓/.test(r1.text) &&
     /PHONE: Checked \d{1,2}:\d{2} [AP]M/.test(r1.text), r1 && r1.text);
  ok('  and asks nothing of Lyle', r1 && !/Ask /.test(r1.text), r1 && r1.text);
  eq('the silent driver reads NEEDS_PHONE', r2 && r2.state, 'NEEDS_PHONE');
  ok('  route not downloaded, offline needs the phone',
     r2 && /ROUTE: Not downloaded/.test(r2.text) && /OFFLINE: Needs phone/.test(r2.text), r2 && r2.text);
  ok('  with one action in plain words', r2 && /Ask Zphonesilent to open HSF on Wi-Fi\./.test(r2.text), r2 && r2.text);
  eq('  and no button on either row', [r1 && r1.buttons, r2 && r2.buttons], [0, 0]);
  const card = await js(`(document.querySelector('.card--phones')||{}).innerText||''`);
  ok('no machinery words reach Lyle', !/service worker|cache|generation|MIXED|NEEDS_PHONE|ROUTE_STALE/i.test(card), card);
  ok('no em dash in what Lyle reads', !/—/.test(card), card);

  const layout = () => js(`(function(){var vw=document.documentElement.clientWidth,over=[],overlap=[];
    var c=document.querySelector('.card--phones');if(!c)return {vw:vw,sw:document.documentElement.scrollWidth,over:['no card'],overlap:[]};
    [].slice.call(c.querySelectorAll('*')).concat([c]).forEach(function(e){if(e.offsetParent===null)return;var r=e.getBoundingClientRect();
      if(r.width>1&&(r.right>vw+1||r.left<-1))over.push((e.textContent||'').trim().slice(0,30)||e.tagName);});
    [].slice.call(c.querySelectorAll('.prow')).forEach(function(p){
      var parts=[].slice.call(p.children).map(function(k){return k.getBoundingClientRect();});
      for(var i=1;i<parts.length;i++){if(parts[i].top<parts[i-1].bottom-1)overlap.push((p.textContent||'').slice(0,30));}});
    return {vw:vw,sw:document.documentElement.scrollWidth,over:over.slice(0,4),overlap:overlap.slice(0,4)};})()`);
  for (const w of [320, 390]) {
    await chrome.setViewport(w, 800); await wait(900);
    await js(`(function(){var c=document.querySelector('.card--phones');if(c)c.scrollIntoView();return 1;})()`);
    const L = await layout();
    eq(w + 'px: no sideways scroll', L.sw <= L.vw + 1, true);
    eq('  nothing on the card overflows', L.over, []);
    eq('  the lines of a row do not overlap', L.overlap, []);
    shots.push(await chrome.screenshot('phone-row-' + w));
  }
  await chrome.setViewport(320, 800);
  await js(`document.documentElement.style.fontSize='200%'`); await wait(900);
  {
    await js(`(function(){var c=document.querySelector('.card--phones');if(c)c.scrollIntoView();return 1;})()`);
    const L = await layout();
    eq('320px at 200% text: no sideways scroll', L.sw <= L.vw + 1, true);
    eq('  nothing overflows', L.over, []);
    eq('  the lines of a row do not overlap', L.overlap, []);
    shots.push(await chrome.screenshot('phone-row-320-200'));
  }
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  await chrome.close();
  cleanup();
}
console.log('\nartifacts: ' + shots.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
