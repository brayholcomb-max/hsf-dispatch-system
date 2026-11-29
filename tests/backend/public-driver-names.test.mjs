/* THE PUBLIC DRIVER LIST SHOWS A FIRST NAME AND A LAST INITIAL, AND NOTHING ELSE (livefix-2).

   GET /api/driver/pair-request?names=1 has no credential on it by design: a phone that has not paired yet
   has to be able to draw "which one is you". Drivers are high school students, so the list is as small as
   it can be and still let a person say "that one is me": a first name, one letter of the last name, and
   the opaque id the picker pairs with.

   Part 1 needs no server (the label rules). Part 2 needs the dev server: the endpoint itself, a collision
   between two real-shaped names, pairing by id, and what the Operator still sees.
   All names below are invented. */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicNames } from '../../functions/_lib/public-driver-name.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }

async function req(path, { method = 'GET', body = null, token = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

console.log('== the label rules ==');
eq('a first name and a last initial', publicNames(['Warrick Chalmers']), ['Warrick C.']);
eq('a one-word name stays as it is', publicNames(['Cher']), ['Cher']);
eq('several words: first word and last word', publicNames(['Mary Ann Smith']), ['Mary S.']);
eq('a suffix is not the surname', publicNames(['Pat Lowry Jr.']), ['Pat L.']);
eq('lower case input is tidied', publicNames(['sam okafor']), ['sam O.']);
eq('two different first names do not collide', publicNames(['Warrick Chalmers', 'Wes Chalmers']), ['Warrick C.', 'Wes C.']);
eq('a collision adds letters until the two differ', publicNames(['Warrick Chalmers', 'Warrick Cox']), ['Warrick Ch.', 'Warrick Co.']);
eq('  only the drivers who collide get longer', publicNames(['Warrick Chalmers', 'Warrick Cox', 'Wes Chalmers']), ['Warrick Ch.', 'Warrick Co.', 'Wes C.']);
eq('  a longer shared start needs more letters', publicNames(['Ann Brandt', 'Ann Brandon']), ['Ann Brandt', 'Ann Brando.']);
eq('the same name twice never shows two identical rows', publicNames(['Lee Park', 'Lee Park']), ['Lee Park', 'Lee Park (2)']);
eq('a one-word name next to a short name is not a collision', publicNames(['Warrick', 'Warrick Chalmers']), ['Warrick', 'Warrick C.']);
eq('the same roster always gives the same labels', publicNames(['Warrick Chalmers', 'Warrick Cox']), publicNames(['Warrick Chalmers', 'Warrick Cox']));
{
  const roster = ['Jake Turner', 'Priya Desmond', 'Marta Quinn', 'Rosa Ibarra', 'Ella Foster'];
  const labels = publicNames(roster);
  ok('no label of a normal roster contains a full surname',
     roster.every((n, i) => !labels[i].toLowerCase().includes(n.split(' ')[1].toLowerCase())), labels);
}

console.log('\n== the endpoint is built to publish nothing else ==');
{
  const src = readFileSync(join(ROOT, 'functions/api/driver/pair-request.js'), 'utf8');
  ok('only active drivers are listed', /WHERE active = 1 AND \$\{DRIVES_SQL_BARE\}/.test(src), null);
  ok('the list is built from the short names', /publicNames\(results\.map/.test(src), null);
  const picker = src.slice(src.indexOf("get('names') === '1'"), src.indexOf('/* --- the polling phone --- */'));
  ok('  and the picker branch selects only id and display_name',
     /SELECT id, display_name FROM drivers\s+WHERE active = 1/.test(picker), null);
  ok('  and builds each row from the id and the short label alone',
     /\(\{ driver_id: d\.id, display_name: shortNames\[i\] \}\)/.test(picker), null);
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server: the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const stamp = String(Date.now()).slice(-6);
const nonce = (n) => 'pn' + stamp + n + 'x'.repeat(30);
/* Invented, and made unique per run: the first name carries the stamp so these two always collide with each
   other and with nobody already in the database. */
const FIRST = 'Zqx' + stamp;
const CREATED = [];
async function makeDriver(display_name) {
  const r = await req('/api/operator/drivers', { method: 'POST', token: OP, body: { display_name } });
  if (r.data && r.data.driver_id) CREATED.push(r.data.driver_id);
  return r;
}
const bell = await makeDriver(FIRST + ' Bellamy');
const brook = await makeDriver(FIRST + ' Brookshire');
const solo = await makeDriver('Quillon' + stamp);
ok('the invented drivers were created', !!(bell.data && bell.data.driver_id && brook.data.driver_id && solo.data.driver_id), null);

console.log('\n== what an anonymous caller gets ==');
let list = [], raw = null;
{
  const r = await req('/api/driver/pair-request?names=1');
  raw = r.data;
  eq('it answers without any credential', r.status, 200);
  eq('the answer has the list and one sentence (plus the standard ok flag)', Object.keys(raw || {}).sort(), ['drivers', 'note', 'ok']);
  list = (raw && raw.drivers) || [];
  ok('it names the drivers', list.length > 0, list.length);
  ok('every row is exactly an id and a name',
     list.every((d) => Object.keys(d).sort().join(',') === 'display_name,driver_id'), list.slice(0, 2));
  const blob = JSON.stringify(raw || {});
  ok('no phone numbers', !/\(\d{3}\)|\d{3}-\d{4}|\+\d{7,}/.test(blob), null);
  ok('no tier, training status or device state',
     !/tier|training|device|phone|notes|role|active/i.test(Object.keys(list[0] || {}).join(' ')), null);
}

console.log('\n== a surname is never published ==');
{
  const names = list.map((d) => d.display_name);
  const mineBell = list.find((d) => d.driver_id === bell.data.driver_id) || {};
  const mineBrook = list.find((d) => d.driver_id === brook.data.driver_id) || {};
  const mineSolo = list.find((d) => d.driver_id === solo.data.driver_id) || {};
  eq('two drivers with the same first name and initial get more letters (Bellamy)', mineBell.display_name, FIRST + ' Be.');
  eq('  (Brookshire)', mineBrook.display_name, FIRST + ' Br.');
  eq('a one-word name stays as it is', mineSolo.display_name, 'Quillon' + stamp);
  const blob = JSON.stringify(raw);
  ok('the full surnames appear nowhere in the answer', !/Bellamy|Brookshire/.test(blob), null);
  ok('no two rows read the same', new Set(names.map((n) => n.toLowerCase())).size === names.length, names);
  /* The Operator knows full names; compare every two-word driver against what the public list says. */
  const roster = await req('/api/operator/drivers', { token: OP });
  const full = (roster.data && roster.data.drivers) || [];
  ok('the Operator still sees full names', full.some((d) => d.display_name === FIRST + ' Bellamy'), full.length);
  const publicIds = new Set(list.map((d) => d.driver_id));
  /* A surname may be spelled out only when another listed driver shares the first name and the surname's
     first letter (the collision rule needs more letters). Earlier gate suites leave many same-name fixture
     drivers on the roster, so the check is per driver, never "no surname anywhere in any label". */
  const parts = (n) => String(n).trim().split(/\s+/);
  const listed = full.filter((d) => publicIds.has(d.id) && parts(d.display_name).length > 1);
  const labelOf = new Map(list.map((d) => [d.driver_id, String(d.display_name).toLowerCase()]));
  const leaks = listed.filter((d) => {
    const p = parts(d.display_name), first = p[0].toLowerCase(), last = p[p.length - 1].toLowerCase();
    if (last.length <= 3 || !(labelOf.get(d.id) || '').includes(last)) return false;
    const twin = listed.some((o) => o.id !== d.id && parts(o.display_name)[0].toLowerCase() === first &&
      parts(o.display_name).slice(-1)[0].toLowerCase()[0] === last[0]);
    return !twin;
  });
  eq('no listed driver\'s full surname appears in its own public name unless a namesake forces it', leaks.map((d) => d.id), []);
  ok('  the id is opaque (random, not built from the name)',
     [bell, brook, solo].every((x) => /^drv_[0-9a-f]{20}$/.test(x.data.driver_id)), null);
}

console.log('\n== pairing by id still works, once an Operator approves ==');
{
  const pick = bell.data.driver_id;
  const created = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: pick, nonce: nonce('a'), device_label: 'QA phone' } });
  eq('the phone is accepted', created.status, 200);
  eq('  and waits for an Operator (security-1)', created.data.status, 'PENDING');
  eq('  and the answer to an anonymous caller carries the short name only', created.data.driver_name, FIRST + ' Be.');
  ok('  no surname in the answer', !/Bellamy/.test(JSON.stringify(created.data)), created.data);
  const again = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: pick, nonce: nonce('a'), device_label: 'QA phone' } });
  eq('  the same phone tapping twice gets the same row, still short', again.data.driver_name, FIRST + ' Be.');
  await req('/api/operator/pair-requests', { method: 'POST', token: OP,
    body: { request_id: created.data.request_id, kind: 'DRIVER', action: 'APPROVE' } });
  const poll = await req('/api/driver/pair-request?nonce=' + nonce('a'));
  eq('once approved the phone collects its token', poll.data.status, 'APPROVED');
  ok('  a real device token', /^hsfd_/.test(String(poll.data.device_token || '')), null);
  eq('  and the paired phone is told which driver it now is', poll.data.driver && poll.data.driver.id, pick);
  const token = poll.data.device_token;
  const me = await req('/api/driver/location', { token });
  eq('  and the token works as that driver', me.status, 200);
  const wrong = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: 'drv_doesnotexist0000000', nonce: nonce('b'), device_label: 'QA phone' } });
  eq('an id that is not on the list is refused', wrong.status, 404);
  const typed = await req('/api/driver/pair-request', { method: 'POST', body: {
    driver_id: 'Warrick C.', nonce: nonce('c'), device_label: 'QA phone' } });
  eq('a typed label is not an id', typed.status, 404);
}

console.log('\n== the driver app shows the short names as they come ==');
{
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  /* driver-redesign-1 (design D1): the names are buttons, drawn by app.js from the roster the server sent. */
  ok('the name button is the name the server sent',
     /data-driver="' \+\s*esc\(d\.driver_id\) \+ '"><span class="rd-name-txt">' \+ esc\(d\.display_name\) \+ '<\/span><\/button>'/.test(app), null);
  ok('  and pairing posts the id', /driver_id: state\.chosenDriverId/.test(shared) || /driver_id: d\.driver_id|driver_id: id/.test(shared), null);
}

/* Leave nothing that a later suite could plan around: the invented crew stop being delivery drivers. */
for (const id of CREATED) await req('/api/operator/roster', { method: 'POST', token: OP, body: { driver_id: id, role: 'SPLITTER' } });
{
  const after = await req('/api/driver/pair-request?names=1');
  const ids = ((after.data && after.data.drivers) || []).map((d) => d.driver_id);
  ok('once they are not delivery drivers they are not listed', CREATED.every((id) => !ids.includes(id)), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
