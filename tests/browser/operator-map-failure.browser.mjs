/* PASS 5.0H.49C — the map failing is not the route failing (Parts 20, 25).
 *
 * Three different things can go wrong and they must look different:
 *
 *   the street map cannot load      → "Map unavailable", one line; the route
 *                                     list and SEND are untouched
 *   the road geometry is missing    → pins and no line, with the reason named;
 *                                     never a straight line standing in
 *   the road DATA was never there   → the planner's own degraded warning, which
 *                                     is a planning fact and not a map fact
 *
 * This drives the real Operator app in a real browser with the Maps script
 * BLOCKED at the network, which is what a rejected key, a quota stop or an
 * outage all look like from the page's point of view.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/operator-map-failure.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const rough = new Date(stamp + 86400000 * (7400 + 16 * RUN_BLOCK));
const day = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000).toISOString().slice(0, 10);

const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ Map Fail ' + stamp,
  phone: '(555) 761-' + String(stamp).slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Map-failure fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: day, driver_id: d.data.driver_id, response: 'YES' } });
const ids = [];
for (let i = 0; i < 3; i++) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'mf-' + stamp + '-' + i,
    customer_name: 'ZZ MapFail ' + i + ' ' + stamp, phone: '(555) 762-' + String(stamp + i).slice(-4),
    address: (40 + i * 13) + ' Failure Lane, Canton', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ids.push(o.data.order_id);
}
await api('/api/operator/suggest-assignments', { body: { date: day, write_key: 'mf_' + stamp } });
await api('/api/operator/test-geocode', { body: { date: day, order_ids: ids } });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* THE FAILURE: the Maps script never arrives. */
await chrome.send('Network.enable');
await chrome.send('Network.setBlockedURLs', { urls: ['*maps.googleapis.com/maps/api/js*'] });

await chrome.setViewport(390, 1200);
await chrome.goto(API + '/operator/');
await wait(1800);
await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
  document.getElementById('deviceLabel').value='MapFail '+Date.now();
  document.getElementById('newPin').value='3131';
  document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
  document.getElementById('enrollBtn').click();}})()`);
await wait(3200);
await chrome.eval(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return;}
  var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();})()`);
await wait(2000);
await chrome.eval(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();})()`);
await wait(1500);
await chrome.eval(`(function(){var x=document.getElementById('routeDate');if(x){x.value=${JSON.stringify(day)};x.dispatchEvent(new Event('change'));}})()`);

let state = '';
for (let i = 0; i < 40; i++) {
  state = String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`));
  const text = String(await chrome.eval(`((document.getElementById('mapBody')||{}).innerText||'')`));
  if (state === 'unavailable' || /Map unavailable/.test(text)) break;
  await wait(500);
}
const mapText = String(await chrome.eval(`((document.getElementById('mapBody')||{}).innerText||'').replace(/\\s+/g,' ')`));
const config = await api('/api/operator/route-map?date=' + day);

console.log('\n== the street map cannot load ==');
ok('the server offered a Google basemap (a key is configured here)',
   config.data && config.data.basemap && config.data.basemap.mode === 'GOOGLE', config.data && config.data.basemap && config.data.basemap.mode);
ok('and with the script blocked the card says so in one line',
   /Map unavailable/.test(mapText), mapText.slice(0, 160));
ok('  without drawing anything in its place', state === 'unavailable', state);
ok('  and without an essay', mapText.length < 220, mapText.length);
ok('  no dashed schematic, no straight lines', !/order of the visits|dashed/i.test(mapText));

console.log('\n== and nothing else cares ==');
const cards = String(await chrome.eval(`((document.getElementById('byDriverBody')||{}).innerText||'').replace(/\\s+/g,' ')`));
ok('the route list is still there', /expected paid time/.test(cards), cards.slice(0, 120));
ok('  with every customer on it', ids.length === 3 && /ZZ MapFail 0/.test(cards) && /ZZ MapFail 2/.test(cards));
const sendBtn = await chrome.eval(`!!document.querySelector('[data-act="approve-all"]')`);
ok('  and the day can still be approved and sent', sendBtn === true, sendBtn);
ok('  because the map failing is not the route failing',
   config.data && config.data.drivers && config.data.drivers.length === 1);

console.log('\n== the road geometry is a different failure, named differently ==');
const drv = config.data.drivers[0];
ok('geometry status is named, not blank', typeof drv.road.status === 'string' && drv.road.status.length > 0, drv.road.status);
ok('and when it is absent there is no line at all', drv.road.available === true ? drv.road.polylines.length > 0 : drv.road.polylines.length === 0, drv.road);
ok('and the reason is a sentence about roads, not about the map',
   drv.road.available || /road|route|Google|address|configured/i.test(String(drv.road.why)), drv.road.why);

chrome.close();
console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
