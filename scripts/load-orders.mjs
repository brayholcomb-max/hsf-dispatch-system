/* Load real orders into the live Operator app from a LOCAL file.

   The file is never committed and never deployed — see owner-setup/README.md.
   The Operator token is read from ~/Desktop/HSF_OPERATOR_TOKEN.txt and is
   never printed.

     node scripts/load-orders.mjs owner-setup/today.local.json [--api https://…]
*/

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const apiFlag = args.indexOf('--api');
const API = (apiFlag !== -1 ? args[apiFlag + 1] : 'https://sop-20i.pages.dev').replace(/\/$/, '');

if (!file) {
  console.error('Usage: node scripts/load-orders.mjs owner-setup/today.local.json');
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

async function post(path, body) {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(path + ' → ' + res.status + ' ' + JSON.stringify(data.error || data));
  }
  return data;
}

const run = async () => {
  console.log('Loading ' + (doc.orders || []).length + ' order(s) into ' + API);
  for (const o of doc.orders || []) {
    const payload = {
      ...o,
      planned_date: o.planned_date || doc.planned_date || null,
      source_timestamp: o.source_timestamp || new Date().toISOString()
    };
    delete payload._comment;
    const res = await post('/api/operator/orders', payload);
    console.log('  ' + o.customer_name.padEnd(24) + res.decision + '  ' + (res.order_id || ''));
    if (res.decision === 'DUPLICATE' || res.decision === 'SOURCE_ALREADY_IMPORTED') {
      console.log('    (collapsed into the existing canonical delivery — correct for a repeated form row)');
    }
  }
  console.log('\nOpen the Operator app → ORDERS to see them, then SATURDAY to assign.');
};

run().catch((err) => { console.error('FAILED: ' + err.message); process.exit(1); });
