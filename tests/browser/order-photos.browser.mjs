/* PHOTOS ON THE ORDER, AND A NOTE CHANGED AFTER APPROVAL, IN A REAL BROWSER (order-photos-1, Operator 5.0H.155.0 /
 * Driver 4.29.0 / hsf-driver-v106).
 *
 *   OPERATOR (390 x 844, then 200% text): the order sheet has "Photos for the driver" beside the notes. ADD PHOTO takes a
 *   phone photo (here a real 2400 x 1800 JPEG made in the page), shrinks it on the phone to 1600 x 1200 JPEG, saves it
 *   with its caption without SAVE, and shows the thumbnail (a blob, never a token URL); a tap shows it full screen with
 *   the caption; REMOVE takes two taps. The route was approved BEFORE the photo and the note were added.
 *   DRIVER (iPhone, 390 x 844, then 320 px at 200% text): after one sync the stop has the photo and "Updated note from
 *   HSF" on Drive there and the photo on Placement; a tap opens the one full-screen viewer with the caption; the photo
 *   is saved on the phone ("hsf-order-photos") and still draws with the network off after a reload.
 *
 * Believable made-up names and invented streets (screenshots go to the owner): ophoto-* in HSF_SHOTS.
 *
 *   API=http://127.0.0.1:8846 node tests/browser/order-photos.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN - no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
mkdirSync(SHOTS, { recursive: true });
const stamp = String(Date.now());
const tail = stamp.slice(-4);
const DRIVER = 'Grant Ellison';
const CARBRIDGE = 'Martha Carruthers';
const KENMORE = 'Dale Kennamer';
const CAPTION = 'Stack between these two trees';
const NOTE = 'Dog in the back yard. Text before you open the gate.';

const chrome = await Chrome.launch(SHOTS);
if (!chrome) { console.log('\nNOT RUN - no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
/* How many customer photos this phone has saved, polled until it is `n` (or 15 s). */
async function savedCount(n, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const k = await js(`caches.open('hsf-order-photos').then(function (c) { return c.keys(); }).then(function (k) { return k.length; }, function () { return -1; })`);
    if (Number(k) === n) return true;
    await wait(400);
  }
  return false;
}
const sideways = () => js(`(function(){var d=document.documentElement;return d.scrollWidth>d.clientWidth+1;})()`);
const shot = (name) => chrome.screenshot('ophoto-' + name);
const clickAct = (act, id) => js(`(function(){var b=document.createElement('button');b.setAttribute('data-act',${J(act)});${id ? `b.setAttribute('data-id',${J(id)});` : ''}b.hidden=true;(document.getElementById('main')||document.body).appendChild(b);b.click();b.remove();return 1;})()`);
/* A real camera-sized JPEG, made in the page, handed to the sheet's file input the way a phone's picker does. */
const pickPhoto = (w, h, label) => js(`(function(){
  var c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; var g = c.getContext('2d');
  var grd = g.createLinearGradient(0, 0, ${w}, ${h}); grd.addColorStop(0, '#5b7f3a'); grd.addColorStop(1, '#a3c27a');
  g.fillStyle = grd; g.fillRect(0, 0, ${w}, ${h});
  g.fillStyle = '#6b4a2b'; g.fillRect(${Math.round(w * 0.2)}, ${Math.round(h * 0.15)}, ${Math.round(w * 0.06)}, ${Math.round(h * 0.75)});
  g.fillRect(${Math.round(w * 0.72)}, ${Math.round(h * 0.15)}, ${Math.round(w * 0.06)}, ${Math.round(h * 0.75)});
  g.fillStyle = '#fff'; g.font = 'bold ' + Math.round(${h} / 12) + 'px sans-serif'; g.fillText(${J(label)}, ${Math.round(w * 0.3)}, ${Math.round(h * 0.55)});
  return new Promise(function (res) { c.toBlob(function (b) {
    var input = document.getElementById('o_photo_file'); if (!input) { res('NO_INPUT'); return; }
    var dt = new DataTransfer(); dt.items.add(new File([b], 'IMG_2041.JPG', { type: 'image/jpeg' }));
    input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); res('PICKED ' + b.size);
  }, 'image/jpeg', 0.92); }); })()`);

try {
  /* ============================================================================ the day, approved first */
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 41140, count: 1 });
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 017-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const token = dv.data && dv.data.device_token;
  ok('a paired phone exists', !!token, dv.status);
  await api('/api/operator/trucks', { body: { driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'order-photos fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: dv.data.driver_id, response: 'YES' } });
  const mk = async (name, n, extra) => (await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ophoto-' + n + '-' + stamp,
    customer_name: name, phone: '(555) 01' + n + '-' + tail, address: (300 + n) + ' Zzhickory Bend Ct, Cumming, GA 30040', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } })).data;
  const A = await mk(CARBRIDGE, 1, { placement_access: 'Left of the garage' });
  const B = await mk(KENMORE, 2, {});
  const AID = A && A.order_id, BID = B && B.order_id;
  ok('two orders', !!AID && !!BID, [A, B]);
  const ap = await approveDay((p, x = {}) => api(p, x), DAY);
  ok('the day is approved and sent BEFORE any photo or note', ap.ok, { status: ap.status, reason: ap.data && ap.data.reason });

  /* ============================================================================ operator */
  console.log('\n== Operator: the order sheet, ADD PHOTO, the thumbnail, full screen, REMOVE ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Photos '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));
  await clickAct('order-edit', AID);
  ok('the order sheet opens', await waitFor(`document.querySelector('#opSheet #o_photos')`, 15000));
  const block = await js(`(function(){ var b = document.getElementById('o_photos'); var notes = document.getElementById('o_notes');
    return { text: b.innerText.replace(/\\s+/g, ' '), afterNotes: !!notes && !!(notes.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING),
      add: !!b.querySelector('[data-act="ophoto-add"]'), file: (b.querySelector('#o_photo_file') || {}).accept, count: b.getAttribute('data-count') }; })()`);
  ok('"Photos for the driver" right after the notes, with ADD PHOTO and a camera/library picker', /Photos for the driver/.test(block.text) && block.afterNotes &&
    block.add && block.file === 'image/*' && block.count === '0', block);
  await js(`document.getElementById('o_photo_caption').value = ${J(CAPTION)}; 1`);
  eq('he picks a 2400 x 1800 photo from the phone', String(await pickPhoto(2400, 1800, 'TREES')).slice(0, 6), 'PICKED');
  ok('the thumbnail appears without SAVE', await waitFor(`document.querySelectorAll('#o_photos [data-ophoto]').length === 1 && /^blob:/.test((document.querySelector('#o_photos [data-ophoto] img') || {}).src || '')`, 20000));
  const saved = (await api('/api/operator/orders/' + AID + '/photos')).data;
  const ph = saved && saved.photos && saved.photos[0];
  eq('the server has it: shrunk on the phone to 1600 x 1200 JPEG, with the caption', ph && [ph.width, ph.height, ph.content_type, ph.caption, ph.source],
    [1600, 1200, 'image/jpeg', CAPTION, 'OPERATOR_UPLOAD']);
  ok('  and it is small enough for one bar of signal (under 1 MB)', ph && ph.bytes > 1000 && ph.bytes < 1024 * 1024, ph && ph.bytes);
  eq('  the caption shows under the thumbnail', await js(`(document.querySelector('#o_photos figcaption') || {}).textContent`), CAPTION);
  ok('  no token in any address on the page', !(await js(`document.documentElement.innerHTML.indexOf(${J(ADMIN)}) !== -1`)));
  eq('nothing sideways at 390', await sideways(), false);
  await js(`document.getElementById('o_photos').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('01-operator-sheet-390');
  await js(`document.querySelector('#o_photos [data-act="ophoto-view"]').click(); 1`);
  ok('a tap shows it full screen with the caption', await waitFor(`document.getElementById('ophotoZoom') && /Stack between/.test(document.getElementById('ophotoZoom').innerText)`, 5000));
  await shot('02-operator-full-screen-390');
  await js(`document.getElementById('ophotoZoom').click(); 1`);
  ok('  a tap closes it', await waitFor(`!document.getElementById('ophotoZoom')`, 3000));

  /* A second one, then REMOVE (two taps). */
  await js(`document.getElementById('o_photo_caption').value = 'Wrong photo'; 1`);
  await pickPhoto(1200, 1600, 'OOPS');
  ok('a second photo (portrait, already small) is added', await waitFor(`document.querySelectorAll('#o_photos [data-ophoto]').length === 2`, 20000));
  const second = (await api('/api/operator/orders/' + AID + '/photos')).data.photos[1];
  eq('  portrait stays portrait (1200 x 1600)', [second.width, second.height], [1200, 1600]);
  const rm = `#o_photos [data-act="ophoto-remove"][data-photo="${second.photo_id}"]`;
  await js(`document.querySelector(${J(rm)}).click(); 1`); await wait(400);
  eq('REMOVE asks first', await js(`document.querySelector(${J(rm)}).textContent`), 'TAP AGAIN TO REMOVE');
  eq('  nothing removed yet', (await api('/api/operator/orders/' + AID + '/photos')).data.photos.length, 2);
  await wait(1000);
  await js(`document.querySelector(${J(rm)}).click(); 1`);
  ok('the second tap removes it', await waitFor(`document.querySelectorAll('#o_photos [data-ophoto]').length === 1`, 10000));
  eq('  the server agrees', (await api('/api/operator/orders/' + AID + '/photos')).data.photos.map((p) => p.caption), [CAPTION]);

  await js(`document.documentElement.style.fontSize='32px';1`); await wait(600);
  eq('200% text: nothing sideways', await sideways(), false);
  const geo = await js(`(function(){ var b = document.querySelector('#o_photos [data-act="ophoto-add"]'), r = document.querySelector('#o_photos .ophoto-rm');
    var x = b.getBoundingClientRect(), y = r.getBoundingClientRect();
    return { addH: Math.round(x.height), rmH: Math.round(y.height), inside: x.right <= innerWidth + 1 && y.right <= innerWidth + 1 }; })()`);
  ok('  ADD PHOTO and REMOVE are 44 px or more and on screen', geo.addH >= 44 && geo.rmH >= 44 && geo.inside, geo);
  await js(`document.getElementById('o_photos').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('03-operator-sheet-390-200pct');
  await js(`document.documentElement.style.fontSize='';1`); await wait(300);
  await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);

  /* Lyle adds the note on the already-sent route (the order sheet's own PATCH). */
  const cur = (await api('/api/operator/orders/' + AID)).data.order;
  const p = await api('/api/operator/orders/' + AID, { method: 'PATCH', body: { expected_revision: cur.revision, notes: NOTE } });
  ok('Lyle adds a note to the order after the route was sent', p.status === 200, p.data);

  /* ============================================================================ driver */
  console.log('\n== Driver: the photo and the updated note on the stop, full screen, saved on the phone ==');
  await chrome.goto(API + '/'); await wait(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true,
      settingsVersion: 3, driverName: ${J(DRIVER)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?ophoto=' + Date.now()); await wait(2200);
  await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }, function(){ return 0; }); })()`);
  await wait(2500);
  const findStop = (oid) => `(HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${J(oid)}; })`;
  const held = await js(`(function(){ var s = ${findStop(AID)}; return s ? { photos: (s.orderPhotos || []).map(function (p) { return p.caption; }),
    upd: s.liveUpdate, notes: s.notes } : null; })()`);
  ok('one sync: the stop holds the photo and the updated note; its own approved note is unchanged', !!held && held.photos.length === 1 && held.photos[0] === CAPTION &&
    held.upd && held.upd.notesChanged && held.upd.notes === NOTE && held.notes === '', held);
  ok('the photo is saved on the phone (hsf-order-photos)', await savedCount(1));
  const keyUrl = await js(`caches.open('hsf-order-photos').then(function (c) { return c.keys(); }).then(function (k) { return k[0] && k[0].url; })`);
  ok('  under a key with no token in it', !!keyUrl && /\/__hsf-order-photo\/oph_/.test(keyUrl) && keyUrl.indexOf(token) === -1, keyUrl);

  const toArrive = (oid) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    var s = ${findStop(oid)}; if (!s) return 'NO_STOP';
    s.flow.etaTextSent = true; s.flow.enoughWood = true; s.flow.step = 'navigate';
    a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`);
  await chrome.setViewport(390, 844);
  eq('Martha: Drive there', await toArrive(AID), 'OK');
  await wait(900);
  const arrive = await js(`(function(){ var n = document.querySelector('[data-order-notes]'); var ph = document.querySelector('[data-order-photos]');
    var img = ph && ph.querySelector('img'); var check = document.querySelector('[data-order-check]');
    return { updated: !!(n && n.hasAttribute('data-notes-updated')), label: n && n.querySelector('.rd-note-label').textContent,
      note: n && n.querySelector('.rd-note-text').textContent, on: ph && ph.getAttribute('data-photos-on'), cap: ph && (ph.querySelector('figcaption') || {}).textContent,
      src: img && img.src.slice(0, 5), pending: img && img.hasAttribute('data-photo-pending'), w: img && img.naturalWidth,
      after: !!(n && ph && (n.compareDocumentPosition(ph) & Node.DOCUMENT_POSITION_FOLLOWING)), where: check && check.innerText.replace(/\\s+/g, ' ') }; })()`);
  ok('Drive there: "Updated note from HSF" with Lyle\'s note', arrive.updated && arrive.label === 'Updated note from HSF' && arrive.note === NOTE, arrive);
  ok('  the customer\'s photo right after it, with its caption, drawn from the phone\'s copy', arrive.on === 'arrive' && arrive.cap === CAPTION &&
    arrive.src === 'blob:' && !arrive.pending && arrive.w === 1600 && arrive.after, arrive);
  ok('  the order check still says where (the approved placement)', /Where: Left of the garage/.test(arrive.where || ''), arrive.where);
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`document.querySelector('[data-order-notes]').scrollIntoView({ block: 'start' }); 1`); await wait(300);
  await shot('04-driver-drive-there-390');
  await js(`document.querySelector('[data-order-photos] img').click(); 1`);
  ok('a tap opens the one full-screen viewer with the caption', await waitFor(`(function(){ var z = document.getElementById('zoomView');
    return z && !z.hidden && /Stack between these two trees/.test(z.innerText) && /^blob:/.test((z.querySelector('img') || {}).src || ''); })()`, 5000));
  await shot('05-driver-full-screen-390');
  await js(`document.getElementById('zoomView').click(); 1`); await wait(400);

  eq('Placement shows the photo too', await js(`(function(){ var a = window.HSFApp; var s = ${findStop(AID)};
    s.flow.present = true; s.flow.agendaSaid = 'YES'; s.flow.checks.agenda = true; s.flow.woodDoor = s.flow.woodDoor || 'NORMAL'; s.flow.step = 'placement';
    a.saveShift(); a.render(); return new Promise(function (r) { setTimeout(function () {
      var ph = document.querySelector('[data-order-photos]'); r(s.flow.step + ':' + (ph ? ph.getAttribute('data-photos-on') : 'none')); }, 700); }); })()`), 'placement:placement');

  /* Kenmore changes nothing: no box, no photos. */
  await toArrive(BID); await wait(700);
  eq('Dale (nothing added): no note box, no photos', await js(`[!!document.querySelector('[data-order-notes]'), !!document.querySelector('[data-order-photos]')].join()`), 'false,false');

  /* 320 px at 200% text on Martha's Drive there. */
  await toArrive(AID);
  await chrome.setViewport(320, 640);
  await js(`document.documentElement.style.fontSize='32px';1`); await wait(700);
  const small = await js(`(function(){ var ph = document.querySelector('[data-order-photos]'); var r = ph.getBoundingClientRect();
    return { side: document.documentElement.scrollWidth > innerWidth + 1, inside: r.left >= -1 && r.right <= innerWidth + 1 }; })()`);
  ok('320 px, 200% text: nothing sideways, the photos inside the screen', !small.side && small.inside, small);
  await js(`document.querySelector('[data-order-photos]').scrollIntoView({ block: 'center' }); 1`); await wait(300);
  await shot('06-driver-drive-there-320-200pct');
  await js(`document.documentElement.style.fontSize='';1`);
  await chrome.setViewport(390, 844);

  /* No signal: a fresh page (nothing in memory), the network off, the photo still draws from the phone's copy. */
  await chrome.goto(API + '/?ophoto-offline=' + Date.now()); await wait(3500);
  await chrome.send('Network.enable');
  await chrome.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const net = await js(`fetch('/api/health', { cache: 'no-store' }).then(function () { return 'ONLINE'; }, function () { return 'OFFLINE'; })`);
  eq('the network is off', net, 'OFFLINE');
  await toArrive(AID);
  ok('with no signal the photo still draws, from the phone\'s copy', await waitFor(`(function(){ var i = document.querySelector('[data-order-photos] img');
    return i && !i.hasAttribute('data-photo-pending') && /^blob:/.test(i.src) && i.naturalWidth === 1600; })()`, 10000));
  await chrome.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  /* The photo removed in the Operator: off the phone (and its saved copy) on the next sync. */
  const phId = ph.photo_id;
  await api('/api/operator/orders/' + AID + '/photos/' + phId, { method: 'DELETE' });
  await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`);
  ok('removed in the Operator: gone from the stop on the next sync', await waitFor(`(function(){ var s = ${findStop(AID)}; return !!s && !(s.orderPhotos || []).length; })()`, 15000));
  ok('  and from the phone\'s saved photos', await savedCount(0));
} catch (e) {
  failures++; console.log('FAIL the suite threw: ' + (e && e.stack || e));
} finally {
  try { chrome.close(); } catch (e) { /* fine */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
