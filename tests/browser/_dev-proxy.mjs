/* WRANGLER'S DEV PROXY DROPS REQUESTS, AND A TEST MUST BE ABLE TO SAY SO (gate-reliability-2).
 *
 * `wrangler pages dev` puts a ProxyWorker (a Durable Object in its own workerd) in front of the
 * app. Every request the browser makes goes browser -> ProxyWorker -> UserWorker over a pooled
 * loopback connection, and that inner hop occasionally finds its connection gone
 * (cloudflare/workers-sdk#14641; more often when the machine is loaded). Production has no such
 * hop. What happens next depends only on the METHOD:
 *
 *   GET / HEAD   wrangler retries it and logs
 *                  "ProxyWorker: GET <url> recovered on attempt 2 after a dropped connection"
 *   anything     the request fails. wrangler logs
 *   else           "Error inside ProxyWorker (...): POST <url> (failed after 1 attempt): Network
 *                   connection lost." and the browser receives a 500 whose body is miniflare's
 *                   own text/plain stack ("Error: Network connection lost.\n at ... entry.worker.js")
 *
 * The app never answers text/plain (every API reply is JSON), so that response is not something
 * the product said. A browser suite that clicks a button and then finds the change "not stored"
 * used to have no way to tell this apart from a product defect, and the 2026-10-01 rehearsal
 * spent an investigation on exactly that (browser/repeat-revenue, APPROVE).
 *
 * This file does three things, and NONE of them turns a failure into a pass by itself:
 *   1. watchRequests(): records, through CDP, every matching request the page really emitted and
 *      what really came back (status, MIME type, body), or how it failed in the browser.
 *   2. classify(): APP_RESPONSE | DEV_PROXY_DROP | BROWSER_FAILED | NOT_EMITTED | NO_ANSWER_YET.
 *   3. proxyDropsInLog(): reads the dev server's own log for the drop lines above, so a runner can
 *      put HARNESS_DEV_PROXY_DROP next to a failing suite instead of leaving a reader to guess.
 *
 * tapMutationOnce() puts them together for a UI mutation: it taps once and reports exactly what
 * happened. It re-taps ONLY when every one of these holds, and at most once:
 *   - the page emitted the request and got the dev proxy's own 500 back (not an app reply);
 *   - the dev server's log records that exact METHOD and path as failed inside the ProxyWorker;
 *   - the app's access log shows no reply for that METHOD and path beyond the replies the page
 *     actually received (the UserWorker never answered it);
 *   - the caller's server-side read-back (the database) says the mutation did not land.
 * That is the server provably not having received the request, which is the same situation as
 * the owner seeing the error toast and tapping again. Anything short of that proof returns the
 * outcome without re-tapping, and the suite's own assertions decide.
 */
import { existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';

const ANSI = /\x1b\[[0-9;]*m/g;

/** Where the dev server writes its log (scripts/test-server.mjs), as seen from the repo root. */
export function serverLogPath(root = process.cwd()) {
  return process.env.HSF_TEST_SERVER_LOG || join(root, 'release', 'test-server.log');
}
export function logSize(path = serverLogPath()) {
  try { return existsSync(path) ? statSync(path).size : 0; } catch { return 0; }
}
/** The log text written since `offset` bytes. A rotated (smaller) file is read from the start. */
export function readLogSince(path = serverLogPath(), offset = 0) {
  try {
    if (!existsSync(path)) return '';
    const size = statSync(path).size;
    const from = size >= offset ? offset : 0;
    const len = size - from;
    if (len <= 0) return '';
    const buf = Buffer.alloc(len);
    const fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, len, from); } finally { closeSync(fd); }
    return buf.toString('utf8');
  } catch { return ''; }
}

/** Every ProxyWorker drop line in a piece of dev-server log. */
export function proxyDropsInLog(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(ANSI, '');
    let m = line.match(/Error inside ProxyWorker[^:]*:\s*([A-Z]+) (\S+) \(failed after (\d+) attempts?\): (.*)$/);
    if (m) { out.push({ kind: 'FAILED', method: m[1], url: m[2], path: pathOf(m[2]), attempts: Number(m[3]), message: m[4].trim() }); continue; }
    m = line.match(/ProxyWorker: ([A-Z]+) (\S+) recovered on attempt (\d+)/);
    if (m) { out.push({ kind: 'RECOVERED', method: m[1], url: m[2], path: pathOf(m[2]), attempts: Number(m[3]) }); continue; }
    /* An older wrangler said only this, with the cause on the following lines. */
    if (/Error inside ProxyWorker/.test(line)) out.push({ kind: 'FAILED', method: null, url: null, path: null, attempts: null, message: line.trim().slice(0, 200) });
  }
  return out;
}
function pathOf(url) { try { return new URL(url).pathname; } catch { return null; } }

/** How many times the APP (the UserWorker) answered METHOD path, per its own access log. */
export function appRepliesInLog(text, method, path) {
  const re = new RegExp('\\[wrangler:info\\] ' + method + ' ' + path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\d{3}');
  return String(text || '').split('\n').filter((l) => re.test(l.replace(ANSI, ''))).length;
}

/** The dev proxy's own failure, as the browser receives it. Never an app reply: the app answers JSON. */
export function isDevProxyDropResponse(r) {
  return !!r && r.status === 500 && /text\/plain/i.test(r.mimeType || '') &&
    /^Error: Network connection lost\./.test(r.body || '') && /miniflare/.test(r.body || '');
}

/**
 * Record what the page really sends and what really comes back, for requests whose URL matches
 * `urlTest` (and `method`, when given). Uses the CDP Network domain on the suite's own Chrome.
 */
export async function watchRequests(chrome, urlTest, method = null) {
  const seen = new Map();
  const match = (req) => (!method || req.method === method) &&
    (typeof urlTest === 'function' ? urlTest(req.url) : urlTest.test(req.url));
  const off = [
    chrome.on('Network.requestWillBeSent', (p) => {
      if (!match(p.request)) return;
      seen.set(p.requestId, { id: p.requestId, method: p.request.method, url: p.request.url, at: Date.now(),
        status: null, mimeType: null, body: null, done: false, failed: null });
    }),
    chrome.on('Network.responseReceived', (p) => {
      const r = seen.get(p.requestId); if (!r) return;
      r.status = p.response.status; r.mimeType = p.response.mimeType;
    }),
    chrome.on('Network.loadingFinished', async (p) => {
      const r = seen.get(p.requestId); if (!r) return;
      try { const b = await chrome.send('Network.getResponseBody', { requestId: p.requestId }, 10000); r.body = b.base64Encoded ? Buffer.from(b.body, 'base64').toString('utf8') : b.body; }
      catch { r.body = null; }
      r.done = true;
    }),
    chrome.on('Network.loadingFailed', (p) => {
      const r = seen.get(p.requestId); if (!r) return;
      r.failed = p.errorText || 'failed'; r.done = true;
    })
  ];
  await chrome.send('Network.enable', {});
  return {
    all: () => [...seen.values()],
    since: (t) => [...seen.values()].filter((r) => r.at >= t),
    /* A truthful wait: until a matching request emitted at/after `t` has finished or failed. */
    async settled(t, budgetMs = 20000) {
      const end = Date.now() + budgetMs;
      while (Date.now() < end) {
        const rs = [...seen.values()].filter((r) => r.at >= t);
        if (rs.length && rs.every((r) => r.done)) return rs;
        await new Promise((res) => setTimeout(res, 50));
      }
      return [...seen.values()].filter((r) => r.at >= t);
    },
    stop() { for (const f of off) f(); }
  };
}

export function classify(reqs) {
  if (!reqs || !reqs.length) return 'NOT_EMITTED';
  const r = reqs[reqs.length - 1];
  if (!r.done) return 'NO_ANSWER_YET';
  if (r.failed) return 'BROWSER_FAILED';
  if (isDevProxyDropResponse(r)) return 'DEV_PROXY_DROP';
  return 'APP_RESPONSE';
}

/**
 * Tap a mutating control once and say what happened. See the header for the only case in which
 * it taps a second time. Returns { outcome, retapped, proof, requests }.
 *   tap()      performs the real UI tap (a click in the page)
 *   landed()   server-side read-back: true when the mutation is in the database
 */
export async function tapMutationOnce(chrome, { tap, landed, urlTest, method = 'POST', label = 'mutation',
                                               logPath = serverLogPath(), budgetMs = 20000 }) {
  const rec = await watchRequests(chrome, urlTest, method);
  try {
    const attempt = async () => {
      const offset = logSize(logPath), t = Date.now();
      await tap();
      const reqs = await rec.settled(t, budgetMs);
      return { outcome: classify(reqs), reqs, log: readLogSince(logPath, offset) };
    };
    const first = await attempt();
    if (first.outcome !== 'DEV_PROXY_DROP') return { outcome: first.outcome, retapped: false, requests: first.reqs };

    const req = first.reqs[first.reqs.length - 1];
    const path = pathOf(req.url);
    const drops = proxyDropsInLog(first.log).filter((d) => d.kind === 'FAILED' && d.method === req.method && d.path === path);
    const appAnswered = appRepliesInLog(first.log, req.method, path);
    const browserGotAppReplies = first.reqs.filter((r) => r.done && !r.failed && !isDevProxyDropResponse(r)).length;
    const didLand = await landed();
    const proof = { proxy_log_drop: drops.length > 0, app_replies_in_log: appAnswered,
      app_replies_seen_by_browser: browserGotAppReplies, landed: didLand };
    const provenNotReceived = drops.length > 0 && appAnswered <= browserGotAppReplies && didLand === false;
    console.log('HARNESS-NOTE ' + label + ': wrangler\'s dev proxy dropped ' + req.method + ' ' + path +
      ' (HTTP 500 text/plain "Network connection lost" from the ProxyWorker, not from the app); proof ' + JSON.stringify(proof) +
      (provenNotReceived ? ' -> the server never received it; tapping once more, as the owner would after the error' : ' -> NOT proven unreceived; not re-tapping'));
    if (!provenNotReceived) return { outcome: 'DEV_PROXY_DROP', retapped: false, proof, requests: first.reqs };
    const second = await attempt();
    return { outcome: second.outcome, retapped: true, proof, first: first.reqs, requests: second.reqs };
  } finally { rec.stop(); }
}
