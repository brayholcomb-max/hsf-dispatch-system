/* PASS 5.0H.33, Phase 8 — the owner's copy of his own business.

   Not a backup. HSF already has those. This is the promise that the records
   belong to Bray and stay readable WITHOUT this application, by a person, in a
   spreadsheet — including on the day he decides to stop using HSF software.

   So the tests are about a human opening a file, not about a schema: are the
   headings words, is the money in dollars, does the README explain itself, and
   is anything secret in there.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/business-export.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BASE = '/api/operator/export-business-data';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const raw = async (path, opts = {}) => {
  const headers = {};
  if (opts.token !== null) headers.Authorization = 'Bearer ' + (opts.token || ADMIN);
  const res = await fetch(API + path, { headers });
  return { status: res.status, text: await res.text(),
           type: res.headers.get('content-type') || '',
           disposition: res.headers.get('content-disposition') || '' };
};

console.log('== it needs an operator ==');
{
  const r = await raw(BASE, { token: null });
  ok('an unauthenticated export is refused  got=' + r.status,
     r.status === 401 || r.status === 403, r.status);
  ok('and no data leaks in the refusal', !/customer|order_id/i.test(r.text), r.text.slice(0, 80));
}

console.log('\n== the manifest lists real files ==');
let manifest;
{
  const r = await raw(BASE);
  eq('it answers', r.status, 200);
  manifest = JSON.parse(r.text);
  const names = Object.keys(manifest.files || {});
  for (const want of ['orders.csv', 'order_items.csv', 'revenue.csv', 'expenses.csv',
                      'drivers.csv', 'trucks.csv', 'routes.csv', 'route_stops.csv',
                      'order_sources.csv', 'audit_log.csv']) {
    ok('it includes ' + want, names.includes(want), names);
  }
  ok('every file explains itself in plain words',
     names.every((n) => /[a-z]/.test(manifest.files[n].what || '') &&
                        (manifest.files[n].what || '').trim().endsWith('.')),
     names.map((n) => manifest.files[n].what));
}

console.log('\n== the files are really CSV a spreadsheet can open ==');
{
  const r = await raw(BASE + '?file=orders.csv');
  eq('orders.csv downloads', r.status, 200);
  ok('served as CSV', /text\/csv/.test(r.type), r.type);
  ok('and as an attachment with its name', /orders\.csv/.test(r.disposition), r.disposition);
  const header = r.text.split('\n')[0];
  ok('the headings are words, not column names',
     /"customer"/.test(header) && /"address"/.test(header), header.slice(0, 200));
  ok('there is no raw cents column in the headings',
     !/_cents/.test(header), header);
  ok('money is a dollars-and-cents heading',
     /"amount_due"/.test(header), header.slice(0, 200));
}

console.log('\n== quoting survives the things that break CSV ==');
{
  const r = await raw(BASE + '?file=orders.csv');
  const lines = r.text.split('\n').filter(Boolean);
  ok('every field is quoted', lines.slice(0, 5).every((l) => l.startsWith('"')), lines[1]);

  /* THE ASSERTION THAT ACTUALLY MATTERS: every row has the same number of
     columns as the heading. An address with a comma in it, or a note with a
     quote, would otherwise shift a customer's phone number into the address
     column and nobody would notice until they read it. Counting commas is not
     enough — the fields must be parsed the way a spreadsheet parses them. */
  const parseCsv = (text) => {
    const rows = []; let row = [], cur = '', inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) { if (c === '"') { if (text[i+1] === '"') { cur += '"'; i++; } else inQ = false; } else cur += c; }
      else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
      else if (c !== '\r') cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows;
  };
  const parsed = parseCsv(r.text).filter((x) => x.length > 1);
  const width = parsed[0].length;
  const ragged = parsed.filter((x) => x.length !== width);
  eq('every row has exactly as many columns as the heading', ragged.length, 0);
  ok('and there are real rows to check  ' + parsed.length, parsed.length > 1, parsed.length);
}

console.log('\n== money reads as dollars, not cents ==');
{
  const r = await raw(BASE + '?file=revenue.csv');
  eq('revenue.csv downloads', r.status, 200);
  const body = r.text.split('\n').slice(1).filter(Boolean);
  const amounts = body.map((l) => (l.split('","')[3] || '').replace(/"/g, '')).filter(Boolean);
  ok('amounts look like dollars  e.g. ' + amounts.slice(0, 3).join(', '),
     amounts.length === 0 || amounts.every((a) => /^\d+\.\d{2}$/.test(a)), amounts.slice(0, 5));
}

console.log('\n== the README is written for a person ==');
{
  const r = await raw(BASE + '?file=README.txt');
  eq('it downloads', r.status, 200);
  const t = r.text;
  ok('it says what each file is', /orders\.csv/.test(t) && /route_stops\.csv/.test(t));
  ok('it explains how the files join up', /order_id/.test(t) && /match rows/i.test(t));
  ok('it explains the timezone', /UTC/.test(t) && /Georgia/.test(t), 'timezone note missing');
  ok('it explains the money format', /two decimals/i.test(t) && /cents/i.test(t));
  ok('it explains the capacity distinction that matters',
     /5-ft bed/.test(t) && /UNKNOWN/.test(t), 'truck note missing');
  ok('it states what is deliberately excluded',
     /no API keys/i.test(t) || /No passwords/i.test(t), 'exclusion note missing');
  ok('it gives row counts', /ROW COUNTS/.test(t));
  ok('and it does not talk like an engineer',
     !/\bschema\b|\bforeign key\b|\bnormali[sz]ed\b/i.test(t), 'jargon found');
}

console.log('\n== nothing secret is in the export ==');
{
  for (const f of ['orders.csv', 'drivers.csv', 'audit_log.csv', 'revenue.csv']) {
    const r = await raw(BASE + '?file=' + f);
    const t = r.text;
    ok(f + ' carries no device tokens', !/hsfo_|hsfd_/.test(t), f);
    ok(f + ' carries no key-shaped secrets', !/AIza[0-9A-Za-z_-]{10}/.test(t), f);
    ok(f + ' carries no token hash column', !/device_token_hash/i.test(t), f);
  }
}

console.log('\n== an unknown file is refused, not guessed ==');
{
  const r = await raw(BASE + '?file=passwords.csv');
  ok('it is refused  got=' + r.status, r.status >= 400 && r.status < 500, r.status);
  ok('and it says what IS available', /orders\.csv/.test(r.text), r.text.slice(0, 120));
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
