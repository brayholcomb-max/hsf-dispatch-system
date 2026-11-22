/* THE PRIVACY POLICY AND THE SUPPORT PAGE ARE STATIC PAGES IN deploy/, NOT THE APP (livefix-2).

   App Store Connect needs https://sop-20i.pages.dev/privacy.html and a support URL to resolve. Cloudflare
   Pages answers any path it does not know with the Driver shell (status 200), so a status code proves
   nothing: this suite reads the files, checks every copy list ships them, and, if a dev server is up,
   fetches them and checks the TITLE. It also holds what the pages may and may not promise: only what this
   release enforces.

     node tests/backend/store-pages.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const md5 = (f) => createHash('md5').update(readFileSync(join(ROOT, f))).digest('hex');
const text = (html) => html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ');

const PAGES = { 'privacy.html': 'HSF Driver Privacy Policy', 'support.html': 'HSF Driver Support' };

console.log('== the pages are real, self-contained documents ==');
for (const [file, title] of Object.entries(PAGES)) {
  ok(file + ' exists in the source', existsSync(join(ROOT, file)), null);
  const html = read(file);
  ok(file + ' has its own title', html.includes('<title>' + title + '</title>'), null);
  ok('  and is not the Driver shell', !/id="app"|app\.js|service-worker|precache-manifest/.test(html), null);
  ok('  it loads no script and no outside file', !/<script|<link[^>]+href=|src=/.test(html), null);
  ok('  it is readable on a phone', /name="viewport"/.test(html), null);
  ok('  it has no em or en dashes', !/[—–]/.test(html), null);
}

console.log('\n== what deploy/ carries ==');
for (const file of Object.keys(PAGES)) {
  ok('deploy/' + file + ' is the same file as the source', existsSync(join(ROOT, 'deploy', file)) && md5(file) === md5('deploy/' + file), null);
}
for (const script of ['deploy-to-cloudflare.sh', 'scripts/gate-round.sh', 'scripts/gate-two-rounds.sh', 'scripts/run-targeted.mjs']) {
  ok(script + ' copies both pages into deploy/', /privacy\.html support\.html/.test(read(script)), null);
}
ok('the release gate checks source/deploy parity for both', /'privacy\.html', 'support\.html'/.test(read('scripts/release-gate.mjs')), null);
{
  const dep = read('deploy-to-cloudflare.sh');
  ok('a deploy refuses without either page, because Pages would answer 200 with the shell',
     dep.includes("<title>HSF Driver Privacy Policy</title>' deploy/privacy.html") &&
     dep.includes("<title>HSF Driver Support</title>' deploy/support.html"), null);
}

console.log('\n== the Driver service worker leaves them alone ==');
{
  const sw = read('service-worker.js');
  const m = sw.match(/if \((\/\^\\\/\(privacy\|support\)\(\\\.html\)\?\\\/\?\$\/)\.test\(url\.pathname\)\) return;/);
  ok('a navigation to /privacy or /support is not answered with the cached app', !!m, null);
  ok('  and that line comes before the navigation handler',
     sw.indexOf('(privacy|support)') > 0 && sw.indexOf('(privacy|support)') < sw.indexOf("req.mode === 'navigate'"), null);
  if (m) {
    const re = new RegExp(m[1].slice(1, -1));
    for (const p of ['/privacy.html', '/privacy', '/support.html', '/support', '/privacy/']) ok('  ' + p + ' matches', re.test(p), null);
    for (const p of ['/', '/index.html', '/privacy-old.html', '/operator/privacy.html']) ok('  ' + p + ' does not', !re.test(p), null);
  }
  ok('the precache list does not hold them (they are documents, not part of the offline app)',
     !/privacy|support/.test(read('precache-manifest.js').replace(/\/\*[\s\S]*?\*\//g, '')), null);
}

console.log('\n== the privacy policy promises only what this release does ==');
{
  const t = text(read('privacy.html'));
  ok('it names the contact address', t.includes('highschool.firewood@gmail.com'), null);
  /* barn-checkin-1 (2026-11-22): sharing starts at "I'm at the barn", else GO. */
  ok('it says location is from I\u2019m at the barn (or GO) to FINISH DAY', /from when you tap\s+I\u2019m at the barn\s+\(or\s+GO\s*,\s*if you did not\s*\)\s+until you tap\s+FINISH DAY/.test(t) &&
    /Between\s+I\u2019m at the barn\s+\(or\s+GO\s*\)\s+and\s+FINISH DAY/.test(t), null);
  ok('it says there are no ads and no tracking', /no ads/.test(t) && /no tracking/.test(t), null);
  ok('it names who sees data: owners and dispatch, Google Maps for drive times',
     /owners and the person running dispatch/.test(t) && /Google Maps Platform/.test(t) && /drive times/.test(t), null);
  ok('it offers deletion by email within 30 days', /ask(?:s|ing)?.{0,40}delete|delete your driver data within 30 days/.test(t) && /within 30 days/.test(t), null);
  ok('it does NOT claim a 48-hour photo purge', !/48/.test(t), null);
  ok('it says individual location points are deleted after 90 days (owner 2026-10-15; location-retention.mjs)',
     /Individual location points are deleted after 90 days/.test(t), null);
  ok('  and that a summary of each day is kept first, with no map positions', /keeps a summary of each day/.test(t) && /holds no map positions/.test(t), null);
  ok('it does NOT claim a dispute or incident hold', !/dispute|incident/i.test(t), null);
  /* livefix-3-store-1: Settings, Privacy and your data, Delete my data is a screen that opens an EMAIL to HSF.
     The policy says exactly that and nothing more: no in-app request, no instant deletion. */
  ok('it says Delete my data opens an email (the app screen does exactly that)',
     /Delete my data opens that email/.test(t), null);
  ok('  and does NOT claim the app deletes or records the request itself', !/(deletes|records) (it|your request|the request) (for you|in the app)/i.test(t), null);
  /* price-photo-1 (owner 2026-11-09): the stack photo saves itself to HSF, so the policy says so, and nothing more. */
  ok('it says the stack photo is taken only by the button and saved to HSF with the delivery (price-photo-1)',
     /Take stack photo/.test(t) && /saves it to HSF with that delivery/.test(t) && /camera opens only when you tap/.test(t), null);
  ok('  and no other photo, video or sound, and never the photo library',
     /No photos except the stack photo you take with the button, and no video or sound/.test(t) && /no photo library/.test(t), null);
  ok('it does NOT mention COPPA or parental consent', !/COPPA|parent.{0,20}consent|consent/i.test(t), null);
  ok('it does NOT claim the phone wipes customer data after close-out', !/removes it from the phone|wipe/i.test(t), null);
  ok('it does NOT claim the Keychain', !/Keychain/i.test(t), null);
  ok('it says drivers must be 18 or older (owner decision 2026-10-07)', /Drivers must be 18 or older/.test(t), null);
  ok('  and has no under-18 section', !/under 18|minors?\b/i.test(t), null);
}

console.log('\n== the support page ==');
{
  const t = text(read('support.html'));
  ok('it says how to get help and gives the address', /How to get help/.test(t) && t.includes('highschool.firewood@gmail.com'), null);
  ok('it says how to reset or unpair a phone', /Reset or unpair/i.test(t), null);
  ok('it links the privacy policy', /href="privacy\.html"/.test(read('support.html')), null);
  ok('it says Delete my data (in Settings) opens an email to HSF', /Delete my data opens an email to HSF/.test(t), null);
}

/* If a dev server is up it serves deploy/. A status code proves nothing here, so the title is checked. */
const up = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (up === 200) {
  console.log('\n== served by the dev server (title, not status) ==');
  for (const [file, title] of Object.entries(PAGES)) {
    for (const path of ['/' + file, '/' + file.replace('.html', '')]) {
      const r = await fetch(API + path, { redirect: 'follow' });
      const body = await r.text();
      ok(path + ' is the ' + title + ' page', body.includes('<title>' + title + '</title>'), { status: r.status });
    }
  }
  const home = await (await fetch(API + '/')).text();
  ok('/ is still the Driver app', /id="app"|app\.js/.test(home) && !home.includes('<title>HSF Driver Privacy Policy</title>'), null);
} else {
  console.log('\n   (no dev server: the served-page checks were skipped; they run in the gate and in the local check)');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
