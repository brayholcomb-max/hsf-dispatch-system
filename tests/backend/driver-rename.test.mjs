/* RENAME A DRIVER (operator-release-b-3, owner 2026-10-12).
 *
 * There was no supported way to change a driver's display_name, and the roster import matches BY NAME: importing the new
 * spelling would have created a second driver with no phone, no truck and no history. The smallest honest action is
 * POST /api/operator/roster { driver_id, display_name }.
 *
 *   1. it renames, and says what it was before
 *   2. one audit row, with the name before and after
 *   3. a blank name is refused; so is a name another ACTIVE driver has (any case, any spacing); the driver's own name
 *      with different case is allowed; an INACTIVE driver's name is free to reuse
 *   4. the id never changes
 *   5. pairing is unaffected: the paired phone still resolves to the same driver, and the name picker lists the same id
 *      under the new name
 *   6. nothing else about the driver moves (training, role, phone, preferred group)
 *   7. the Operator screen has the one field, and the driver app is untouched
 *
 * Against the real schema in memory, calling the real handlers.
 *   node tests/backend/driver-rename.test.mjs */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as rosterPost, onRequestGet as rosterGet } from '../../functions/api/operator/roster.js';
import { onRequestGet as pairNamesGet } from '../../functions/api/driver/pair-request.js';
import { driverGuard, sha256Hex } from '../../functions/_lib/auth.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const NOW = new Date().toISOString();
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' };
const call = async (fn, method, path, body, headers = { Authorization: 'Bearer t', 'Content-Type': 'application/json' }) => {
  const res = await fn({ request: new Request('https://x' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const driver = (id, name, extra = {}) => ins(raw, 'drivers', { id, display_name: name, phone: '(555) 019-' + String(id.slice(-4)).padStart(4, '0'), active: 1,
  training_status: 'READY', driver_tier: 1, role: 'DRIVER', preferred_group: 1, notes: 'keeps this note', created_at: NOW, updated_at: NOW, ...extra });
const rename = (id, name) => call(rosterPost, 'POST', '/api/operator/roster', { driver_id: id, display_name: name });
const nameOf = (id) => raw.prepare('SELECT display_name FROM drivers WHERE id = ?').get(id).display_name;

driver('drv_aaaa', 'Jon Doe');
driver('drv_bbbb', 'Sam Smith');
driver('drv_cccc', 'Retired Rick', { active: 0 });
/* A phone already paired to Jon. */
const token = 'dtok_' + 'a'.repeat(40);
ins(raw, 'driver_devices', { id: 'dev_1', driver_id: 'drv_aaaa', device_token_hash: await sha256Hex(token), label: 'Jon’s phone', active: 1, created_at: NOW });

console.log('\n== 1. it renames ==');
{
  const r = await rename('drv_aaaa', '  Jonathan   Doe ');
  eq('renamed, spacing tidied, and it says what he was called', [r.status, r.data.renamed, r.data.display_name, r.data.previous_display_name], [200, true, 'Jonathan Doe', 'Jon Doe']);
  eq('  the roster shows the new name', nameOf('drv_aaaa'), 'Jonathan Doe');
  const g = (await call(rosterGet, 'GET', '/api/operator/roster')).data.drivers.find((d) => d.id === 'drv_aaaa');
  eq('  the roster list reads it under the same id', [g.id, g.display_name], ['drv_aaaa', 'Jonathan Doe']);
  const same = await rename('drv_aaaa', 'Jonathan Doe');
  eq('the same name again changes nothing and writes nothing', [same.data.unchanged, raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DRIVER_RENAMED'`).get().n], [true, 1]);
  const own = await rename('drv_aaaa', 'JONATHAN DOE');
  eq('a different case of his own name is a rename, not a clash with himself', [own.status, nameOf('drv_aaaa')], [200, 'JONATHAN DOE']);
  await rename('drv_aaaa', 'Jonathan Doe');
}

console.log('\n== 2. it is audited, with the name before and after ==');
{
  const rows = raw.prepare(`SELECT actor_type, actor_id, action, entity_type, entity_id, before_json, after_json FROM audit_log WHERE action = 'DRIVER_RENAMED' AND entity_id = 'drv_aaaa' ORDER BY created_at, rowid`).all();
  ok('one audit row per real rename (three: first, the case change, and back)', rows.length === 3, rows.length);
  eq('  the first says who, what, and the name before and after', [rows[0].actor_type, rows[0].entity_type, rows[0].entity_id, JSON.parse(rows[0].before_json), JSON.parse(rows[0].after_json)],
    ['OPERATOR', 'driver', 'drv_aaaa', { display_name: 'Jon Doe' }, { display_name: 'Jonathan Doe' }]);
}

console.log('\n== 3. a blank name and a name another active driver has are refused ==');
{
  const before = nameOf('drv_bbbb');
  for (const [label, v] of [['empty', ''], ['spaces', '   '], ['null', null]]) {
    const r = await rename('drv_bbbb', v);
    eq(label + ' is refused', [r.status, nameOf('drv_bbbb')], [400, before]);
  }
  const clash = await rename('drv_bbbb', 'jonathan  doe');
  eq('another active driver’s name is refused, whatever the case or spacing', [clash.status, clash.data.error.name_taken, nameOf('drv_bbbb')], [400, true, before]);
  ok('  and says who has it', /already called Jonathan Doe/.test(clash.data.error.message), clash.data.error.message);
  const long = await rename('drv_bbbb', 'x'.repeat(81));
  eq('a name longer than 80 letters is refused', long.status, 400);
  const reuse = await rename('drv_bbbb', 'Retired Rick');
  eq('an INACTIVE driver’s name is free to reuse', [reuse.status, nameOf('drv_bbbb')], [200, 'Retired Rick']);
  await rename('drv_bbbb', 'Sam Smith');
  const audits = raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'DRIVER_RENAMED' AND entity_id = 'drv_bbbb'`).get().n;
  eq('  only the real renames were audited (to Retired Rick, and back)', audits, 2);
  const nobody = await rename('drv_zzzz', 'Nobody');
  eq('a driver that does not exist is a 404', nobody.status, 404);
}

console.log('\n== 4. the id never changes, and nothing else about the driver moves ==');
{
  const d = raw.prepare('SELECT * FROM drivers WHERE id = ?').get('drv_aaaa');
  eq('id, role, tier, training, preferred group, phone and notes are as they were', [d.id, d.role, d.driver_tier, d.training_status, d.preferred_group, d.phone, d.notes],
    ['drv_aaaa', 'DRIVER', 1, 'READY', 1, '(555) 019-aaaa', 'keeps this note']);
  eq('  still exactly two active drivers (a rename never creates one)', raw.prepare('SELECT COUNT(*) AS n FROM drivers WHERE active = 1').get().n, 2);
  eq('  and the training history has no rename in it', raw.prepare(`SELECT COUNT(*) AS n FROM training_events WHERE driver_id = 'drv_aaaa'`).get().n, 0);
}

console.log('\n== 5. pairing is unaffected ==');
{
  await rename('drv_aaaa', 'Jonathan D.');
  const g = await driverGuard({ request: new Request('https://x/api/driver/anything', { headers: { Authorization: 'Bearer ' + token } }) }, db);
  eq('the phone paired before the rename still resolves to the same driver', [g.driverId, g.deviceId], ['drv_aaaa', 'dev_1']);
  const names = (await call(pairNamesGet, 'GET', '/api/driver/pair-request?names=1', null, {})).data.drivers;
  eq('the name picker lists the same id under the new name, and the old name is gone', [names.find((n) => n.driver_id === 'drv_aaaa').display_name, names.some((n) => n.display_name === 'Jon Doe')], ['Jonathan D.', false]);
  eq('  the paired device is still active and still his', raw.prepare('SELECT driver_id, active FROM driver_devices WHERE id = ?').get('dev_1'), { driver_id: 'drv_aaaa', active: 1 });
  /* A roster IMPORT by the old spelling is the thing this action exists to avoid. It still works as an import (matched by name):
     it would create a second driver. That is documented and unchanged; the rename is how to avoid it. */
  const imp = await call(rosterPost, 'POST', '/api/operator/roster', { drivers: [{ display_name: 'Jon Doe' }] });
  eq('(an import under the OLD spelling would make a new driver; that is why this action exists)', imp.data.drivers[0].created, true);
}

console.log('\n== 6. the other roster actions are untouched ==');
{
  const t = await call(rosterPost, 'POST', '/api/operator/roster', { driver_id: 'drv_bbbb', training_status: 'NEEDS_TRAINING' });
  eq('a training change still works and does not rename', [t.status, nameOf('drv_bbbb')], [200, 'Sam Smith']);
}

console.log('\n== 7. the screen has one field, and the driver app is untouched ==');
{
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  ok('every roster row has an EDIT NAME button', /data-act="rename-driver"/.test(op));
  ok('  it opens a sheet with one Name field and saves through the roster endpoint', /act === 'rename-driver'[\s\S]{0,1200}display_name: typed/.test(op));
  const drv = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('the driver app has no rename', !/rename-driver|display_name: typed/.test(drv));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
