/* tapMutationOnce, in a real headless Chrome, against a dev-proxy drop made on purpose
 * (gate-reliability-2).
 *
 *   node tests/harness/dev-proxy-browser.test.mjs
 *
 * Starts no server. Chrome's Fetch domain answers every request for http://hsf-drop.test/, so the
 * page, its button and its POST never leave the browser. The "dev proxy" answers the POST the way
 * wrangler 4.138.0's ProxyWorker does when it loses the UserWorker connection (HTTP 500,
 * text/plain, miniflare's stack), and a temporary file stands in for release/test-server.log.
 *
 * What it proves: the helper re-taps ONLY on full proof that the server never received the
 * request, at most once, and otherwise reports the drop without touching anything. */
import { mkdtempSync, appendFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome } from '../browser/_chrome.mjs';
import { tapMutationOnce } from '../browser/_dev-proxy.mjs';

let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const DIR = mkdtempSync(join(tmpdir(), 'hsf-devproxy-browser-'));
const LOG = join(DIR, 'test-server.log');
const DROP_BODY = 'Error: Network connection lost.\n    at async Object.fetch (file:///x/node_modules/miniflare/dist/src/workers/core/entry.worker.js:5315:22)';
const FAILED_LINE = '✘ [ERROR] Error inside ProxyWorker (the affected request failed; the dev server continues): POST http://hsf-drop.test/api/thing (failed after 1 attempt): Network connection lost.';
const PAGE = '<!doctype html><button id="go" onclick="fetch(\'/api/thing\',{method:\'POST\',body:\'{}\'}).then(function(r){return r.text()}).then(function(t){document.title=\'answered\'},function(){document.title=\'failed\'})">go</button>';

const chrome = await Chrome.launch(DIR);
if (!chrome) { console.log('NOT RUN — no Chrome on this machine\n\nPASSED 0   FAILED 0'); process.exit(0); }

/* The scenario for the current case: how many POSTs the "proxy" drops, whether wrangler logs it. */
let plan = { drops: 0, logIt: true }, posts = 0;
chrome.on('Fetch.requestPaused', async (p) => {
  const respond = (status, type, body) => chrome.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: status,
    responseHeaders: [{ name: 'Content-Type', value: type }], body: Buffer.from(body).toString('base64') });
  if (p.request.method !== 'POST') return respond(200, 'text/html', PAGE);
  posts += 1;
  if (posts <= plan.drops) {
    if (plan.logIt) appendFileSync(LOG, FAILED_LINE + '\n');
    return respond(500, 'text/plain;charset=UTF-8', DROP_BODY);
  }
  appendFileSync(LOG, '[wrangler:info] POST /api/thing 200 OK (3ms)\n');
  return respond(200, 'application/json; charset=utf-8', '{"ok":true}');
});
await chrome.send('Fetch.enable', { patterns: [{ urlPattern: 'http://hsf-drop.test/*', requestStage: 'Request' }] });

async function run(name, scenario, landedAnswer) {
  plan = scenario; posts = 0;
  writeFileSync(LOG, '');
  await chrome.goto('http://hsf-drop.test/');
  return tapMutationOnce(chrome, { label: name, method: 'POST', logPath: LOG, budgetMs: 8000,
    urlTest: (u) => /\/api\/thing$/.test(new URL(u).pathname),
    tap: () => chrome.eval(`(function(){ document.getElementById('go').click(); return 1; })()`),
    landed: async () => landedAnswer });
}

try {
  console.log('\n== an ordinary tap is one request and one answer ==');
  {
    const r = await run('ordinary', { drops: 0, logIt: true }, true);
    ok('the app answered', r.outcome === 'APP_RESPONSE', r);
    ok('  and nothing was tapped twice', r.retapped === false && posts === 1, { posts });
  }
  console.log('\n== a drop the server provably never received: one more tap, once ==');
  {
    const r = await run('proven', { drops: 1, logIt: true }, false);
    ok('the second tap reached the app', r.outcome === 'APP_RESPONSE', r);
    ok('  after exactly one re-tap', r.retapped === true && posts === 2, { posts });
    ok('  with the proof recorded', r.proof && r.proof.proxy_log_drop === true && r.proof.landed === false && r.proof.app_replies_in_log === 0, r.proof);
  }
  console.log('\n== no re-tap without every piece of the proof ==');
  {
    const a = await run('no-log-line', { drops: 1, logIt: false }, false);
    ok('no ProxyWorker line in the server log: reported, not re-tapped', a.outcome === 'DEV_PROXY_DROP' && a.retapped === false && posts === 1, { a, posts });
    const b = await run('landed', { drops: 1, logIt: true }, true);
    ok('the database says it landed: reported, not re-tapped', b.outcome === 'DEV_PROXY_DROP' && b.retapped === false && posts === 1, { b, posts });
    const c = await run('twice', { drops: 2, logIt: true }, false);
    ok('dropped again after the one re-tap: reported, never a third tap', c.outcome === 'DEV_PROXY_DROP' && c.retapped === true && posts === 2, { c, posts });
  }
  console.log('\n== a tap that sends nothing is called that ==');
  {
    plan = { drops: 0, logIt: true }; posts = 0; writeFileSync(LOG, '');
    await chrome.goto('http://hsf-drop.test/');
    const r = await tapMutationOnce(chrome, { label: 'nothing', method: 'POST', logPath: LOG, budgetMs: 1500,
      urlTest: (u) => /\/api\/thing$/.test(new URL(u).pathname), tap: async () => 1, landed: async () => false });
    ok('NOT_EMITTED, and no tap invented', r.outcome === 'NOT_EMITTED' && r.retapped === false && posts === 0, { r, posts });
  }
} catch (e) {
  failures++; console.log('FAIL the test threw  ' + String((e && e.stack) || e));
} finally {
  chrome.close();
  rmSync(DIR, { recursive: true, force: true });
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
