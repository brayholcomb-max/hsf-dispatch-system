/* Update real driver details (phone, training status, preferred group) in the
   live roster from a LOCAL file.

   Real phone numbers belong in the database, not in shipped source. The file is
   git-ignored and never deployed. The Operator token is read from
   ~/Desktop/HSF_OPERATOR_TOKEN.txt and is never printed.

     node scripts/load-drivers.mjs owner-setup/drivers.local.json [--api https://…]
*/

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const apiFlag = args.indexOf('--api');
const API = (apiFlag !== -1 ? args[apiFlag + 1] : 'https://sop-20i.pages.dev').replace(/\/$/, '');

if (!file) {
  console.error('Usage: node scripts/load-drivers.mjs owner-setup/drivers.local.json');
  process.exit(1);
}

function readToken() {
  if (process.env.TOKEN) return process.env.TOKEN.trim();
  const txt = readFileSync(join(homedir(), 'Desktop', 'HSF_OPERATOR_TOKEN.txt'), 'utf8');
  const line = txt.split('\n').map((l) => l.trim()).find((l) => l.startsWith('hsfop_'));
  if (!line) throw new Error('Could not find the Operator token');
  return line;
}

const TOKEN = readToken();
const doc = JSON.parse(readFileSync(file, 'utf8'));

async function call(path, options = {}) {
  const res = await fetch(API + path, {
    method: options.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(path + ' → ' + res.status + ' ' + JSON.stringify(data.error || data));
  }
  return data;
}

/* Match on the name already in the roster — this script updates people, it does
   not invent them. An unmatched name is reported, not created. */
const run = async () => {
  const roster = await call('/api/operator/roster');
  const byName = new Map(roster.drivers.map((d) => [d.display_name.toLowerCase(), d]));

  for (const want of doc.drivers || []) {
    const found = byName.get(String(want.display_name || '').toLowerCase());
    if (!found) {
      console.log('  ' + String(want.display_name).padEnd(22) + 'NOT ON THE ROSTER — skipped');
      continue;
    }
    const body = { driver_id: found.id };
    const changes = [];
    if (want.phone && want.phone !== found.phone) { body.phone = want.phone; changes.push('phone'); }
    if (want.notes !== undefined && want.notes !== found.notes) { body.notes = want.notes; changes.push('notes'); }
    if (want.role && String(want.role).toUpperCase() !== String(found.role || 'DRIVER').toUpperCase()) {
      body.role = String(want.role).toUpperCase();
      changes.push('role ' + (found.role || 'DRIVER') + '→' + body.role);
    }
    if (want.training_status && want.training_status !== found.training_status) {
      body.training_status = want.training_status;
      body.note = want.note || 'Owner set training status';
      changes.push(found.training_status + '→' + want.training_status);
    }
    if (!changes.length) {
      console.log('  ' + found.display_name.padEnd(22) + 'already correct');
      continue;
    }
    const res = await call('/api/operator/roster', { body });
    console.log('  ' + found.display_name.padEnd(22) + 'updated: ' + changes.join(', '));
    for (const r of res.routes_needing_review || []) {
      console.log('      route ' + r.route_date + ' needs review — ' + r.reason);
    }

    if (want.preferred_group !== undefined && !!want.preferred_group !== !!found.preferred_group) {
      await call('/api/operator/roster', { body: { driver_id: found.id, preferred_group: !!want.preferred_group } });
      console.log('  ' + ''.padEnd(22) + 'preferred group: ' + (want.preferred_group ? 'YES' : 'no'));
    }
  }
};

run().catch((e) => { console.error(String(e.message)); process.exit(1); });
