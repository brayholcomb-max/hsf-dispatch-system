/* SATURDAY, FIELD-READY (5.0H.85).
 *
 * The owner's measure: a normal Saturday understood in seconds, with nothing to
 * read that exists only to explain the interface. This suite holds the changes
 * that pass made, in the real browser, at a phone size:
 *
 *   1  CONNECT THIS PHONE is one job: who, a name, a PIN, one button. The owner
 *      secret field appears only when the first phone needs it, and the
 *      explanation of it is behind "What is the owner secret?".
 *   2  The availability sheet puts the first wave first; a driver nobody has asked
 *      who could drive is still one tap from YES (never behind a fold); the day
 *      is in words; "THIS day only" is said once.
 *   3  Refresh is a quiet fallback, not a button competing with the plan.
 *   4  Coming back to the app reloads the day by itself, without moving the page.
 *   5  A sent day offers PRINT SATURDAY right there, and the print page has one
 *      primary action at a time.
 *
 * Synthetic data only; every name starts "ZZ".
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (label, cond, extra) => {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
};
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  const { readFileSync } = await import('node:fs');
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter(
    (f) => readFileSync(join(root, 'operator', f), 'utf8') !== readFileSync(join(root, 'deploy/operator', f), 'utf8'));
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b)return false;b.click();return true;})()`);

try {
  await chrome.setViewport(375, 812);

  console.log('\n== 1: connect this phone is one job ==');
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
  ok('the setup card is shown to a phone with no device', await waitFor(`document.getElementById('enrollCard') && !document.getElementById('enrollCard').hidden`));
  await waitFor(`!document.getElementById('bootstrapBox').hidden || !document.getElementById('approveOnceBox').hidden`, 10000);
  const setup = JSON.parse(await js(`(function(){
    var vis = function (n) { return n && n.offsetParent !== null && n.getBoundingClientRect().height > 2; };
    var card = document.getElementById('enrollCard');
    var why = card.querySelector('.enroll-why');
    var primaries = [].slice.call(card.querySelectorAll('.btn--primary')).filter(vis).map(function (b) { return b.textContent.trim(); });
    var inputs = [].slice.call(card.querySelectorAll('input, select')).filter(vis).map(function (i) { return i.id; });
    /* A paragraph inside a closed disclosure is one tap away, not on the screen:
       Chrome keeps it laid out (content-visibility) without painting it. */
    var longProse = [].slice.call(card.querySelectorAll('p')).filter(vis)
      .filter(function (p) { return !p.closest('details:not([open])'); })
      .filter(function (p) { return p.textContent.trim().length > 60; })
      .map(function (p) { return p.textContent.trim().slice(0, 60); });
    return JSON.stringify({ title: card.querySelector('h2').textContent.trim(), primaries: primaries, inputs: inputs,
      whyClosed: !!why && !why.open, longProse: longProse,
      secretExplained: /owner already holds/.test(card.innerText) });
  })()`));
  ok('  titled "Set up this phone"', setup.title === 'Set up this phone', setup);
  ok('  one primary action: CONNECT THIS PHONE', setup.primaries.length === 1 && setup.primaries[0] === 'CONNECT THIS PHONE', setup);
  /* The first phone ever is connected with the owner secret; every later phone
     asks a connected phone to approve it and keeps the secret one tap away. */
  const firstPhone = setup.inputs.indexOf('secretInput') !== -1;
  ok('  who, device name, PIN' + (firstPhone ? ' and the owner secret (first phone)' : ' (a phone is already connected, so no secret field)') + ', nothing else',
    JSON.stringify(setup.inputs) === JSON.stringify(firstPhone ? ['identitySel', 'deviceLabel', 'newPin', 'secretInput'] : ['identitySel', 'deviceLabel', 'newPin']), setup.inputs);
  ok('  the explanation is behind "What is the owner secret?", closed', setup.whyClosed && !setup.secretExplained, setup);
  ok('  no paragraph to read before connecting', setup.longProse.length === 0, setup.longProse);
  await chrome.screenshot('field-ready-1-setup-375');
  /* A PIN typed into the secret box is still caught before the server. */
  if (!firstPhone) await js(`(function(){ var t=document.getElementById('bootstrapToggle'); if (t && !t.hidden) t.click(); return 1; })()`);
  await js(`(function(){ document.getElementById('newPin').value='3131'; document.getElementById('secretInput').value='3131'; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('  a PIN in the secret box is explained, not sent', await waitFor(`!document.getElementById('enrollErr').hidden && /looks like a PIN/.test(document.getElementById('enrollErr').textContent)`, 5000));
  await js(`(function(){ document.getElementById('deviceLabel').value='ZZ Field phone'; document.getElementById('secretInput').value=${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('  the right secret connects the phone', await waitFor(`document.getElementById('enrollCard').hidden && document.getElementById('main').children.length > 0`, 15000));
  await chrome.goto(API + '/operator/');
  ok('  and reopening asks only for the PIN', await waitFor(`document.getElementById('pinCard') && !document.getElementById('pinCard').hidden`, 10000));
  await js(`(function(){ document.getElementById('pinInput').value='3131'; document.getElementById('pinBtn').click(); return 1; })()`);
  ok('  the PIN unlocks it', await waitFor(`document.getElementById('pinCard').hidden`, 10000));

  console.log('\n== 2: the first wave first ==');
  const [DAY, SENT_DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8501, count: 2 });
  const stamp = String(Date.now()).slice(-5);
  const day = await seedProductionDay(api, { date: DAY, scenario: 'four', stamp });
  /* Four drivers of this fixture become the first wave, as the owner named four.
     Drivers 5-8: first-wave membership is outreach order and needs no truck. That
     leaves driver 2 (a truck, a phone, READY, nobody asked) as a driver who could
     drive and is NOT in the first wave, which is who the one-tap rule is about. */
  const WAVE = day.drivers.slice(4, 8);
  const UNASKED = day.drivers[1];
  for (const id of WAVE) await api('/api/operator/roster', { body: { driver_id: id, preferred_group: true } });
  await click('.tab[data-screen="today"]'); await wait(1200);
  if (!(await click('[data-act="stage-go"]'))) await click('[data-act="go-routes"]');
  await waitFor(`document.getElementById('routeDate')`, 15000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(DAY)};d.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()`);
  ok('the day loads', await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(DAY)} && !!document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && /First wave/.test((document.getElementById('wsAvail')||{}).textContent||'')`, 30000));
  const region = await js(`(document.getElementById('wsAvail')||{}).textContent||''`);
  ok('  the availability region says how the first wave answered', /First wave: \d+ of \d+ said yes/.test(region), region.slice(0, 160));
  await click('[data-act="open-availability"]');
  ok('  UPDATE AVAILABILITY opens the sheet', await waitFor(`document.querySelector('#opSheet [data-act="avail-set"]')`, 10000));
  const sheet = JSON.parse(await js(`(function(){
    var s = document.querySelector('#opSheet .sheet'); var t = s.innerText;
    var h = [].slice.call(s.querySelectorAll('.avl-wave-h')).map(function (x) { return x.textContent.trim(); });
    var firstRows = []; var n = s.querySelector('.avl-wave-h');
    while (n && (n = n.nextElementSibling) && n.classList.contains('rowcard')) firstRows.push(n);
    var mine = ${JSON.stringify(WAVE)};
    var unasked = ${JSON.stringify(UNASKED)};
    var inWave = mine.filter(function (id) { return firstRows.some(function (r) { return !!r.querySelector('[data-driver="' + id + '"]'); }); }).length;
    var yesBtn = s.querySelector('[data-act="avail-set"][data-response="YES"][data-driver="' + unasked + '"]');
    return JSON.stringify({ headings: h, firstRows: firstRows.length, inWave: inWave,
      unaskedOneTap: !!yesBtn && !yesBtn.closest('details:not([open])'),
      thisDayOnce: (t.match(/THIS day only/g) || []).length, isoDate: /\\d{4}-\\d{2}-\\d{2}/.test(s.querySelector('h2, .sheet-title, h3') ? s.innerText.split('\\n')[0] : ''),
      measured: /Juniors measured/.test(t) });
  })()`));
  ok('  the first heading is the first wave', sheet.headings[0] === 'First wave · ask these first', sheet);
  ok('  with this run\'s four first-wave drivers under it', sheet.inWave === 4 && sheet.firstRows >= 4, sheet);
  ok('  a driver nobody has asked is still one tap from YES, nothing to expand', sheet.unaskedOneTap, sheet);
  ok('  "THIS day only" is said once', sheet.thisDayOnce === 1, sheet);
  ok('  the title names the day in words', !sheet.isoDate, sheet);
  ok('  no model language ("Juniors measured")', !sheet.measured, sheet);
  await chrome.screenshot('field-ready-2-availability-375');
  await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1;})()`);
  await wait(500);

  console.log('\n== 3 + 4: refresh is a fallback; the day refreshes itself ==');
  const head = JSON.parse(await js(`(function(){
    var r = document.getElementById('reload').getBoundingClientRect(); var b = document.getElementById('reload');
    return JSON.stringify({ h: Math.round(r.height), w: Math.round(r.width), cls: b.className, primary: b.classList.contains('btn--primary') || b.classList.contains('btn') });
  })()`));
  ok('Refresh is a quiet link, not a button', head.cls === 'dayhead-refresh' && !head.primary, head);
  ok('  still a 44pt target', head.h >= 44, head);
  await js(`(function(){ window.__planLoads = 0; var real = window.fetch; window.fetch = function (u, o) { if (String(u).indexOf('/operator/plan?') !== -1) window.__planLoads++; return real(u, o); }; window.scrollTo(0, 120); return 1; })()`);
  const y0 = await js('window.scrollY');
  const fired = await js(`window.__hsfAutoRefresh('the suite came back to the app')`);
  ok('coming back to the app reloads the day by itself', fired === true && await waitFor(`window.__planLoads >= 1`, 10000), { fired });
  await wait(2000);
  const y1 = await js('window.scrollY');
  ok('  and the page did not jump', Math.abs(y1 - y0) <= 2, { y0, y1 });
  await click('[data-act="open-availability"]');
  await waitFor(`document.getElementById('opSheet')`, 5000);
  const blocked = await js(`window.__hsfAutoRefresh('while a sheet is open')`);
  ok('  it never refreshes under an open sheet', blocked === false, blocked);
  await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1;})()`);

  /* A FINGER, TWO WAYS (RI1-DECISION, 2026-09-25). CDP's synthesized touch scroll moves the page
     on macOS headless Chrome and does nothing on Linux headless Chrome: CI recorded {"down":0}
     three times out of three on a page that was 2135 px tall, scrolled by script, and had ordinary
     static content with touch-action:auto under the touch point (run 36080898184). So the gesture
     is tried as CDP synthesizes it and, only if the page did not move, sent again as the raw touch
     stream a finger produces — touchstart, twelve moves, touchend — on a touch-enabled page. The
     assertions below still demand that the page moved; this only changes how the finger is made.
     dy < 0 is the finger travelling up the glass, which scrolls the page down. */
  const finger = async (x, y, dy, ms) => {
    const before = await js('window.scrollY');
    await chrome.send('Input.synthesizeScrollGesture', { x, y, yDistance: dy,
      speed: Math.round(Math.abs(dy) / (ms / 1000)), gestureSourceType: 'touch' }, 20000);
    if ((await js('window.scrollY')) !== before) return 'synthesized';
    await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= 12; i++) {
      await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / 12 }] });
      await wait(Math.max(8, Math.round(ms / 12)));
    }
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    return 'touch-events';
  };
  console.log('\n== scroll: a finger on the day screen, with a refresh underneath ==');
  /* THE FIELD RECORDING SHOWED SHAKY SCROLLING. The fix is not scroll-behavior:
     smooth. What makes a scroll shake is layout moving under the finger (a
     repaint that shifts content, a nested scroller catching the gesture, a
     sticky bar resizing). So the gesture is real (CDP synthesizes touch
     scrolling), a refresh fires in the middle of it, and the page is measured:
     layout shift stays near zero and the page never jumps backwards. */
  for (const big of [false, true]) {
    /* The text size changes first and the page settles; only then do the
       counters start, so the reflow of switching to large text is not scored as
       a shift under the finger. */
    await js(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; window.scrollTo(0,0); return 1; })()`);
    await wait(1500);
    await js(`(function(){
      window.__cls = 0; window.__jumps = 0; window.__lastY = window.scrollY; window.__dir = 1;
      if (!window.__scrollInstrumented) { window.__scrollInstrumented = true;
      try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (!e.hadRecentInput) window.__cls += e.value; }); })
        .observe({ type: 'layout-shift', buffered: false }); } catch (e) {}
      window.addEventListener('scroll', function () { var y = window.scrollY;
        if (window.__dir > 0 && y < window.__lastY - 40) window.__jumps++;
        if (window.__dir < 0 && y > window.__lastY + 40) window.__jumps++;
        window.__lastY = y; }, { passive: true }); }
      return 1; })()`);
    await wait(600);
    const tall = await js('document.documentElement.scrollHeight > window.innerHeight + 200');
    const scrollers = await js(`[].slice.call(document.querySelectorAll('#main *')).filter(function (n) { var s = getComputedStyle(n);
      return /(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 4 && n.getBoundingClientRect().height > 4; }).length`);
    ok('  ' + (big ? '200% text' : '100% text') + ': the day screen has no scroller inside the page', scrollers === 0, scrollers);
    /* slow drag down */
    await finger(180, 600, -500, 1250);
    /* a refresh fires while the next, fast flick is under way */
    await js(`window.__dir = 1; setTimeout(function(){ window.__hsfAutoRefresh('mid-gesture'); }, 150); 1`);
    await finger(180, 600, -700, 290);
    await wait(1800);
    const down = await js('window.scrollY');
    /* reverse direction */
    await js('window.__dir = -1; 1');
    await finger(180, 300, 900, 560);
    await wait(900);
    const r = JSON.parse(await js(`JSON.stringify({ cls: Math.round(window.__cls * 1000) / 1000, jumps: window.__jumps, y: window.scrollY })`));
    /* WHAT WAS UNDER THE FINGER, when the page did not move (RI1-DECISION, 2026-09-25). CI's Linux
       Chrome recorded {"down":0} at 200% every time and touch emulation did not change it, so the
       failure now carries the facts needed to tell a harness gesture from a page a finger cannot
       scroll: the element at the touch point, whether it is fixed or blocks touch, the viewport,
       and whether the document scrolls at all when asked directly. */
    let under = null;
    if (tall && !(down > 0)) {
      under = JSON.parse(await js(`(function(){
        var el = document.elementFromPoint(180, 600), out = [], n = el, hops = 0;
        while (n && n.nodeType === 1 && hops++ < 6) { var cs = getComputedStyle(n);
          out.push((n.id ? '#' + n.id : n.tagName.toLowerCase()) + (n.className && typeof n.className === 'string' ? '.' + n.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') +
            ' pos=' + cs.position + ' touch=' + cs.touchAction + ' ovY=' + cs.overflowY); n = n.parentElement; }
        var before = window.scrollY; window.scrollTo(0, 200); var byScript = window.scrollY; window.scrollTo(0, before);
        return JSON.stringify({ viewport: [window.innerWidth, window.innerHeight], scrollHeight: document.documentElement.scrollHeight,
          byScript: byScript, bodyOverflow: getComputedStyle(document.body).overflowY, htmlOverflow: getComputedStyle(document.documentElement).overflowY,
          under: out });
      })()`));
    }
    if (tall) ok('  ' + (big ? '200%' : '100%') + ': the drag and the flick moved the page', down > 0, under ? { down, under } : { down });
    ok('  ' + (big ? '200%' : '100%') + ': layout shift during scroll + refresh stays under 0.05', r.cls < 0.05, r);
    ok('  ' + (big ? '200%' : '100%') + ': the page never jumped against the finger', r.jumps === 0, r);
  }
  await js(`(function(){ document.documentElement.style.fontSize = ''; window.scrollTo(0,0); return 1; })()`);

  console.log('\n== 5: the sent day and Print Saturday ==');
  await seedProductionDay(api, { date: SENT_DAY, scenario: 'four', stamp: String(Number(stamp) + 7) });
  const appr = await approveDay((p, o) => api(p, o), SENT_DAY);
  ok('the second day is approved for the rehearsal', appr.ok, appr.status);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(SENT_DAY)};d.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()`);
  ok('  the sent day offers PRINT SATURDAY', await waitFor(`!!document.querySelector('#wsPlan [data-act="more-open"][data-id="packet"][data-date=${JSON.stringify(SENT_DAY)}]')`, 30000));
  await click('#wsPlan [data-act="more-open"][data-id="packet"]');
  ok('  which opens the print page for that day', await waitFor(`document.getElementById('packetDate') && document.getElementById('packetDate').value === ${JSON.stringify(SENT_DAY)}`, 10000));
  const before = await js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){return b.offsetParent!==null;}).map(function(b){return b.textContent.trim();})`);
  ok('  one primary before building: BUILD THE PAGE', JSON.stringify(before) === JSON.stringify(['BUILD THE PAGE']), before);
  await click('[data-act="packet-load"]');
  ok('  the page builds', await waitFor(`!!document.querySelector('[data-act="packet-print"]')`, 20000));
  const after = await js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){return b.offsetParent!==null;}).map(function(b){return b.textContent.trim();})`);
  ok('  then one primary: PRINT THIS', JSON.stringify(after) === JSON.stringify(['PRINT THIS']), after);
  const foot = await js(`(document.querySelector('.packet-foot')||{}).textContent||''`);
  ok('  the printed time is words, not a machine timestamp', /Printed from HSF [A-Z][a-z]{2}, [A-Z][a-z]{2} \d+/.test(foot) && !/T\d{2}:\d{2}:\d{2}/.test(foot), foot.slice(0, 80));
  await chrome.screenshot('field-ready-5-print-375');
} catch (e) {
  failures++;
  console.log('FAIL the suite crashed: ' + String((e && e.message) || e).slice(0, 300));
} finally {
  chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
