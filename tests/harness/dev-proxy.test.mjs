/* tests/browser/_dev-proxy.mjs — telling wrangler's dev-proxy drop apart from an app reply
 * (gate-reliability-2).
 *
 *   node tests/harness/dev-proxy.test.mjs
 *
 * Starts no server and no browser. The log lines and the response body below are verbatim from
 * wrangler 4.138.0 (the test server's wrangler, scripts/test-server.mjs): the FAILED line from
 * ~/Desktop/hsf-ps1/release/test-server.2026-10-01T15-30-26-945Z.log (POST /api/driver/phone-ready),
 * the RECOVERED line from a sheet-geometry run, and the 500 body from a deliberately killed
 * UserWorker on a scratch server. A wrangler upgrade that changes either wording makes this fail,
 * which is the point: the detector must never silently stop detecting. */
import { writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyDropsInLog, appRepliesInLog, isDevProxyDropResponse, classify, readLogSince, logSize } from '../browser/_dev-proxy.mjs';

let passes = 0, failures = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const FAILED = '\x1b[31m✘ \x1b[41;31m[\x1b[41;97mERROR\x1b[41;31m]\x1b[0m \x1b[1mError inside ProxyWorker (the affected request failed; the dev server continues): POST http://127.0.0.1:8796/api/driver/phone-ready (failed after 1 attempt): Network connection lost.\x1b[0m';
const RECOVERED = '\x1b[33m▲ \x1b[43;33m[\x1b[43;30mWARNING\x1b[43;33m]\x1b[0m \x1b[1mProxyWorker: GET http://127.0.0.1:8790/api/operator/outreach?date=2145-01-23 recovered on attempt 2 after a dropped connection to the UserWorker\x1b[0m';
const INFO = '[wrangler:info] POST /api/operator/repeat-revenue 200 OK (4ms)';
const DROP_BODY = 'Error: Network connection lost.\n    at async Object.fetch (file:///Users/x/.npm/_npx/221ece93afb3b6ee/node_modules/miniflare/dist/src/workers/core/entry.worker.js:5315:22)';

console.log('\n== the dev server log says which request the proxy dropped ==');
{
  const d = proxyDropsInLog([INFO, FAILED, '', RECOVERED].join('\n'));
  ok('two drops found', d.length === 2, d);
  ok('  the POST failed, with its method and path', d[0].kind === 'FAILED' && d[0].method === 'POST' && d[0].path === '/api/driver/phone-ready' && d[0].attempts === 1, d[0]);
  ok('  the GET was retried by wrangler and recovered', d[1].kind === 'RECOVERED' && d[1].method === 'GET' && d[1].path === '/api/operator/outreach', d[1]);
  ok('an ordinary log has no drops', proxyDropsInLog(INFO + '\n' + INFO).length === 0);
  ok('an older wrangler\'s bare "Error inside ProxyWorker" still counts as a drop',
     proxyDropsInLog('✘ [ERROR] Error inside ProxyWorker').length === 1);
  ok('the app\'s own replies are counted per method and path',
     appRepliesInLog([INFO, INFO, '[wrangler:info] GET /api/operator/repeat-revenue 200 OK (6ms)'].join('\n'), 'POST', '/api/operator/repeat-revenue') === 2);
}

console.log('\n== the browser can tell the proxy\'s 500 from anything the app says ==');
{
  ok('the dev proxy drop is recognised', isDevProxyDropResponse({ status: 500, mimeType: 'text/plain', body: DROP_BODY }));
  ok('  an app error (JSON) is not', !isDevProxyDropResponse({ status: 500, mimeType: 'application/json', body: '{"ok":false,"error":{"message":"Network connection lost."}}' }));
  ok('  a Cloudflare HTML error page is not', !isDevProxyDropResponse({ status: 500, mimeType: 'text/html', body: '<html>error</html>' }));
  ok('  an app 200 is not', !isDevProxyDropResponse({ status: 200, mimeType: 'application/json', body: '{"ok":true}' }));
  ok('classify: nothing emitted', classify([]) === 'NOT_EMITTED');
  ok('classify: still in flight', classify([{ done: false }]) === 'NO_ANSWER_YET');
  ok('classify: the browser itself failed it', classify([{ done: true, failed: 'net::ERR_CONNECTION_RESET' }]) === 'BROWSER_FAILED');
  ok('classify: the proxy dropped it', classify([{ done: true, status: 500, mimeType: 'text/plain', body: DROP_BODY }]) === 'DEV_PROXY_DROP');
  ok('classify: the app answered (even an error)', classify([{ done: true, status: 409, mimeType: 'application/json', body: '{}' }]) === 'APP_RESPONSE');
}

console.log('\n== the log is read from where the mutation started, and survives rotation ==');
{
  const dir = mkdtempSync(join(tmpdir(), 'hsf-devproxy-test-'));
  const f = join(dir, 'test-server.log');
  writeFileSync(f, INFO + '\n');
  const at = logSize(f);
  appendFileSync(f, FAILED + '\n');
  const since = readLogSince(f, at);
  ok('only what was written after the offset', !since.includes('[wrangler:info]') && proxyDropsInLog(since).length === 1, since);
  writeFileSync(f, 'x\n');
  ok('a rotated (shorter) log is read from its start', readLogSince(f, at) === 'x\n');
  ok('a missing log reads as empty, never throws', readLogSince(join(dir, 'nope.log'), 0) === '');
  rmSync(dir, { recursive: true, force: true });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
