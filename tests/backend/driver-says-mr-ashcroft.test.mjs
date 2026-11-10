/* THE DRIVER APP CALLS HIM MR. ASHCROFT (driver-ashcroft-1, Driver 4.28.2, owner 2026-10-30).
 *
 * The drivers are high schoolers. They call the operator Mr. Ashcroft, never "Lyle", so nothing on the driver's
 * phone says "Lyle" either: "Mr. Ashcroft has not sent your route yet", "Text Mr. Ashcroft to drop off the cash",
 * "tell Mr. Ashcroft directly as well".
 *
 * CUSTOMER TEXTS ARE NOT TOUCHED. Lyle signs his own customer texts as Lyle (sender-identity.mjs,
 * hsf-customer-sender-identity), and those templates live outside the files scanned here.
 *
 * The scan reads every string literal (comments stripped) in the files a driver's phone shows words from: the
 * Driver app itself, every /api/driver endpoint, and the _lib modules that write a driver's own sentences. A bare
 * "Lyle" in any of them fails, unless it is on ALLOWED below: words the phone writes for the Operator to read
 * (a close-out note Lyle and Bray see), which the driver never sees.
 *
 *   node tests/backend/driver-says-mr-ashcroft.test.mjs        (no server needed)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { hoursNote } from '../../functions/_lib/driver-availability.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 900) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

/* The string literals of a JS source, comments skipped. Template literals are read whole (their ${} parts
   included), which is enough to find a word in them. A '/' starts a regex only where an expression can start. */
function stringLiterals(src) {
  const out = [];
  let i = 0, line = 1, prev = '';
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '\n') { line++; i++; continue; }
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      for (let k = i; k < stop; k++) if (src[k] === '\n') line++;
      i = stop; continue;
    }
    if (c === '\'' || c === '"' || c === '`') {
      const startLine = line;
      let j = i + 1, s = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') { s += src[j] + (src[j + 1] || ''); j += 2; continue; }
        if (src[j] === '\n') { if (c !== '`') break; line++; }
        s += src[j]; j++;
      }
      out.push({ line: startLine, text: s });
      i = j + 1; prev = 'x'; continue;
    }
    if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|in|of)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false;
        else if (src[j] === '/' && !cls) break;
        j++;
      }
      i = j + 1; prev = 'x'; continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : (/\.(m?js)$/.test(f) ? [p] : []);
});

const FILES = [
  'app.js', 'driver-shared.mjs', 'driver-sync.mjs', 'event-queue.mjs', 'driver-location.mjs', 'sop-data.js',
  'pricing.js', 'business-date-client.js',
  ...walk(join(ROOT, 'functions/api/driver')).map((p) => relative(ROOT, p)),
  ...readdirSync(join(ROOT, 'functions/_lib')).filter((f) => /^driver-.*\.mjs$/.test(f)).map((f) => 'functions/_lib/' + f),
  'functions/_lib/truck-switch.mjs', 'functions/_lib/load-wood.mjs'
];

/* Written by the phone for the Operator's close-out, never shown on the driver's screen. */
const ALLOWED = [
  { file: 'app.js', text: '. He texted Lyle to drop it off.' },
  { file: 'app.js', text: 'Handed to Lyle in person: ' }
];

console.log('\n== 1. the scanner reads strings, not comments ==');
{
  const got = stringLiterals("/* Lyle */ var a = 'Mr. Ashcroft'; // Lyle\nvar r = /Lyle/.test(x); var b = `x ${a} Lyle`;");
  ok('  a comment and a regex are not strings; quotes and templates are',
    JSON.stringify(got.map((s) => s.text)) === JSON.stringify(['Mr. Ashcroft', 'x ${a} Lyle']), got);
  const app = stringLiterals(readFileSync(join(ROOT, 'app.js'), 'utf8'));
  ok('  and it finds the Driver app\'s own words in app.js', app.some((s) => s.text === 'Mr. Ashcroft has not sent your route yet. It is still being planned.'),
    app.length);
}

console.log('\n== 2. no bare "Lyle" on the driver\'s phone ==');
{
  ok('  ' + FILES.length + ' files scanned, the Driver app and every /api/driver endpoint among them',
    FILES.includes('app.js') && FILES.includes('functions/api/driver/day-truck.js') && FILES.includes('functions/_lib/driver-availability.mjs'), FILES);
  const hits = [];
  const allowedSeen = new Set();
  for (const f of FILES) {
    for (const s of stringLiterals(readFileSync(join(ROOT, f), 'utf8'))) {
      if (!/\bLyle\b/.test(s.text)) continue;
      const a = ALLOWED.findIndex((x) => x.file === f && x.text === s.text);
      if (a >= 0) { allowedSeen.add(a); continue; }
      hits.push(f + ':' + s.line + '  ' + s.text.slice(0, 120));
    }
  }
  ok('  every driver-visible sentence says Mr. Ashcroft (owner 2026-10-30)', hits.length === 0, hits);
  ok('  and every allowlisted Operator note still exists (no stale allowlist)', allowedSeen.size === ALLOWED.length,
    ALLOWED.filter((_, k) => !allowedSeen.has(k)));
}

console.log('\n== 3. the words themselves ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('  no route yet: "Mr. Ashcroft has not sent your route yet"', /'Mr\. Ashcroft has not sent your route yet\. It is still being planned\.'/.test(app) &&
    (shared.match(/Mr\. Ashcroft has not sent your route yet/g) || []).length === 2);
  ok('  the cash: "Text Mr. Ashcroft to drop off the cash" and "I gave it to Mr. Ashcroft in person"',
    /rdMain\('Text Mr\. Ashcroft to drop off the cash'/.test(app) && /rdTextBtn\('I gave it to Mr\. Ashcroft in person'/.test(app));
  ok('  phone check: "tell Mr. Ashcroft before you drive", "ask Mr. Ashcroft", "Tell Mr. Ashcroft or Bray"',
    /tell Mr\. Ashcroft before you drive/.test(app) && /ask Mr\. Ashcroft\./.test(app) && /Tell Mr\. Ashcroft or Bray before you drive/.test(app));
  ok('  the load list: "call Mr. Ashcroft"', /If it stays wrong, call Mr\. Ashcroft\./.test(shared));
  const late = hoursNote({ start: '18:30', end: null });
  ok('  availability: a too-late start says "worth telling Mr. Ashcroft directly"', /worth telling Mr\. Ashcroft directly\./.test(late.says || ''), late);
}

console.log('\n== 4. customer texts sign as Bray (owner 2026-11-10, today-truth-1), whoever is signed in ==');
{
  const sid = readFileSync(join(ROOT, 'functions/_lib/sender-identity.mjs'), 'utf8');
  ok('  sender-identity.mjs signs OPERATOR as \'Bray\' to customers; the app still shows Lyle Ashcroft as who is signed in',
    /OPERATOR: 'Bray',/.test(sid) && /OPERATOR: 'Lyle Ashcroft'/.test(sid));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
