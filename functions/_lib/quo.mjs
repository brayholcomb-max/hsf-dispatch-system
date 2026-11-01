/* QUO (OpenPhone) FOR HSF'S TEXTS (quo-send-1, owner 2026-10-29: "perfect for sending messages through Quo").
 *
 * Everything that talks to Quo, or decides whether a text may go to Quo, lives here: the connection, the client, the
 * rules a text must pass, the webhook signature and what an inbound text means. The send itself (which message, the
 * write key, recording it as sent) is quo-send.mjs.
 *
 * THE API (checked 2026-10-29, https://www.quo.com/docs/mdx/api-reference/messages/send-a-text-message):
 *   POST https://api.quo.com/v1/messages   Authorization: <key> (no "Bearer")   { content, from, to: [E.164] }
 *   202 { data: { id: 'AC…', status: 'queued' | 'sent' | 'delivered' | 'undelivered', … } }
 *   `to` takes up to 10 numbers (a group text). There is no idempotency header: the write key is ours (quo_sends).
 * WEBHOOKS (https://www.quo.com/docs/2026-03-30/webhooks-signature-validation.md): headers webhook-id,
 *   webhook-timestamp, webhook-signature ("v1,<base64>" entries); HMAC-SHA256 over "id.timestamp.rawBody" with the
 *   base64 key after "whsec_"; reject a timestamp more than 5 minutes off. The older OpenPhone-Signature
 *   ("hmac;1;<ms>;<base64>" over "ms.rawBody") is accepted too, for a webhook made in Quo's settings screen.
 *
 * CONFIG, never in source: QUO_API_KEY (Pages secret, set by the owner), QUO_FROM_NUMBER (the HSF inbox, E.164),
 * QUO_WEBHOOK_SECRET (Pages secret). The app never stores or shows the key.
 *
 * TESTS NEVER REACH QUO. Wherever HSF_TEST_CONTROLS is on (local dev, the gate) the client is the stub, whatever keys
 * the environment holds, and "connected" is a test setting (operator_settings key quo_test) that starts OFF, so every
 * existing suite sees the app exactly as production does before the owner adds the key. */

import { testControlsEnabled } from './http.mjs';
import { normalizePhone } from './canonical.mjs';
import { businessHHMM } from './business-date.mjs';
import { customerFacingSenderName, FULL_NAMES } from './sender-identity.mjs';

export const QUO_API = 'https://api.quo.com/v1';
export const MAX_CHARS = 600;
export const MAX_PARTS = 3;
export const MAX_GROUP = 10;
/* Quo sends from 8 AM to 9 PM Georgia time unless the owner overrides it for one send. */
export const SEND_FROM = '08:00';
export const SEND_UNTIL = '21:00';
export const HOURS_WORDS = 'Quo sends between 8 AM and 9 PM';
/* The stub's inbox and webhook key, used only where test controls are on. */
export const TEST_FROM = '+14045550100';
export const TEST_WEBHOOK_SECRET = 'whsec_' + btoa('hsf-test-webhook-signing-key');

const isE164 = (s) => /^\+[1-9]\d{9,14}$/.test(String(s || ''));
/* A US phone as Quo wants it, or null. */
export function toE164(raw) {
  const d = normalizePhone(raw);
  return d.length === 10 && /^[2-9]\d{2}[2-9]/.test(d) ? '+1' + d : null;
}
export const phoneWords = (e164) => {
  const d = normalizePhone(e164);
  return d.length === 10 ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : String(e164 || '');
};

/* ---- the connection ---------------------------------------------------------------------------------------- */

async function testSetting(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'quo_test'`).first().catch(() => null);
  try { return row && row.value_json ? JSON.parse(row.value_json) : {}; } catch { return {}; }
}

/* What the screens need to know, and nothing secret: connected or not, the inbox, whether replies come in. */
export async function quoStatus(env, db) {
  if (testControlsEnabled(env)) {
    const t = await testSetting(db);
    return { connected: !!t.connected, stub: true, from: t.connected ? TEST_FROM : null,
      from_words: t.connected ? phoneWords(TEST_FROM) : null, replies: !!t.connected,
      why_not: t.connected ? null : 'Quo not connected yet' };
  }
  const from = String((env && env.QUO_FROM_NUMBER) || '').trim();
  const key = !!String((env && env.QUO_API_KEY) || '').trim();
  const connected = key && isE164(from);
  return { connected, stub: false, from: connected ? from : null, from_words: connected ? phoneWords(from) : null,
    replies: !!String((env && env.QUO_WEBHOOK_SECRET) || '').trim(),
    why_not: connected ? null : (key ? 'Quo not connected yet: the HSF number is not set' : 'Quo not connected yet') };
}

/* ---- the client -------------------------------------------------------------------------------------------- */

/* Sends one text. Answers { ok, id, status } or { ok: false, code, error, unknown }. `unknown` is true when the call
   broke off and the text may have gone: the caller must not try again on its own. */
export async function quoSendText(env, db, { to, content, from }) {
  if (testControlsEnabled(env)) return stubSend(db, { to, content, from });
  const key = String((env && env.QUO_API_KEY) || '').trim();
  if (!key) return { ok: false, code: 'NOT_CONNECTED', error: 'Quo not connected yet' };
  let res;
  try {
    res = await fetch(QUO_API + '/messages', {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, from, to })
    });
  } catch (e) {
    return { ok: false, unknown: true, code: 'NETWORK', error: 'HSF could not reach Quo (' + String(e && e.message || e) + ')' };
  }
  let j = null;
  try { j = await res.json(); } catch { j = null; }
  if (res.status === 202 || res.status === 200 || res.status === 201) {
    const d = (j && j.data) || {};
    if (!d.id) return { ok: false, unknown: true, code: 'NO_ID', error: 'Quo answered without a message id' };
    return { ok: true, id: d.id, status: d.status || 'queued' };
  }
  /* A 5xx might have queued it; a 4xx never did. */
  const msg = (j && (j.message || (j.error && j.error.message) || j.title)) || ('Quo answered ' + res.status);
  return { ok: false, unknown: res.status >= 500, code: String((j && j.code) || res.status), status: res.status,
    error: quoErrorWords(res.status, j && j.code, msg) };
}

function quoErrorWords(status, code, msg) {
  if (status === 401) return 'Quo did not accept the API key. Make a new key in Quo (Settings, API) and set it again.';
  if (code === '0206400') return 'Quo says the business texting registration is not approved.';
  if (status === 402) return 'The Quo subscription has expired.';
  if (status === 429) return 'Quo is limiting how fast HSF sends. Wait a minute, then try again.';
  return String(msg).slice(0, 200);
}

/* THE STUB. Records what would have gone (operator_settings quo_test.outbox, newest 50) and answers like Quo. A number
   listed in quo_test.fail answers 400; in quo_test.unknown, a broken-off call. */
async function stubSend(db, { to, content, from }) {
  const t = await testSetting(db);
  if (!t.connected) return { ok: false, code: 'NOT_CONNECTED', error: 'Quo not connected yet' };
  const list = (k) => (Array.isArray(t[k]) ? t[k] : []).map(normalizePhone);
  const hit = (k) => to.some((x) => list(k).includes(normalizePhone(x)));
  if (hit('fail')) return { ok: false, code: '0200400', status: 400, error: 'Quo refused this number (test)' };
  if (hit('unknown')) return { ok: false, unknown: true, code: 'NETWORK', error: 'HSF could not reach Quo (test)' };
  const id = 'AC' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  const outbox = (Array.isArray(t.outbox) ? t.outbox : []).concat([{ id, to, from, content, at: new Date().toISOString() }]).slice(-50);
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('quo_test', ?, ?, 'TEST')
                     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
    .bind(JSON.stringify({ ...t, outbox }), now).run();
  return { ok: true, id, status: 'queued' };
}

/* ---- the rules a text must pass before it goes to Quo -------------------------------------------------------- */

const CURLY = /[‘’‚‛“”„‟′″]/;
const DASHES = /[—–‒―]/;
const ODD = /[… ]/;

/* Plain quotes, plain hyphens, three dots: what the screen offers when a text has curly characters. */
export function plainText(s) {
  return String(s || '')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/\s*[—―]\s*/g, ', ')
    .replace(/[–‒]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ');
}

/* Two or three texts, each under MAX_CHARS, cut at blank lines (then sentences). Null when it cannot be done. */
export function splitText(s) {
  const text = String(s || '').trim();
  if (text.length <= MAX_CHARS) return [text];
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const pieces = [];
  for (const p of paras) {
    if (p.length <= MAX_CHARS) { pieces.push(p); continue; }
    const sentences = p.match(/[^.!?]+[.!?]+["']?\s*|[^.!?]+$/g) || [p];
    let cur = '';
    for (const se of sentences) {
      if ((cur + se).trim().length > MAX_CHARS && cur) { pieces.push(cur.trim()); cur = ''; }
      cur += se;
    }
    if (cur.trim()) pieces.push(cur.trim());
  }
  const parts = [];
  let cur = '';
  for (const p of pieces) {
    const next = cur ? cur + '\n\n' + p : p;
    if (next.length > MAX_CHARS && cur) { parts.push(cur); cur = p; } else cur = next;
  }
  if (cur) parts.push(cur);
  if (parts.length > MAX_PARTS || parts.some((x) => x.length > MAX_CHARS)) return null;
  return parts;
}

/* Every reason the words cannot go as they are. Each problem is { code, words }, and the answer carries what the screen
   can offer instead (the plain-character text, the split). */
export function lintText(text, actor) {
  const s = String(text || '');
  const problems = [];
  if (!s.trim()) problems.push({ code: 'EMPTY', words: 'The text is empty.' });
  if (CURLY.test(s) || DASHES.test(s) || ODD.test(s)) {
    problems.push({ code: 'CURLY', words: 'Curly quotes, long dashes or "…" turn a text into a much longer one that carriers drop. Use plain characters.' });
  }
  if (s.length > MAX_CHARS) {
    problems.push({ code: 'TOO_LONG', words: 'This text is ' + s.length + ' characters. Over ' + MAX_CHARS + ', carriers drop it. Send it as ' +
      'two or three texts.' });
  }
  const wrong = wrongSender(s, actor);
  if (wrong) problems.push({ code: 'WRONG_SENDER', words: wrong });
  const fixed = plainText(fixSender(s, actor));
  return { ok: !problems.length, problems, plain: fixed !== s ? fixed : null, split: s.length > MAX_CHARS ? splitText(fixed) : null };
}

/* THE SIGN-OFF FOLLOWS WHO IS SIGNED IN. A text that says "this is Lyle" sent by Bray (or the other way round) is wrong. */
function senderNames() {
  return Object.values(FULL_NAMES).map((n) => n.split(' ')[0]);
}
export function wrongSender(text, actor) {
  const me = customerFacingSenderName(actor);
  for (const name of senderNames()) {
    if (name === me) continue;
    if (new RegExp('\\bthis is ' + name + '\\b', 'i').test(text) || new RegExp('^\\s*-\\s*' + name + '\\s*$', 'mi').test(text)) {
      return 'This text says it is from ' + name + ', but ' + (me ? me + ' is' : 'nobody is') + ' signed in. ' +
        (me ? 'It should say ' + me + '.' : 'Sign in as yourself first.');
    }
  }
  return null;
}
function fixSender(text, actor) {
  const me = customerFacingSenderName(actor);
  if (!me) return text;
  let out = String(text || '');
  for (const name of senderNames()) {
    if (name === me) continue;
    out = out.replace(new RegExp('\\bthis is ' + name + '\\b', 'gi'), 'this is ' + me)
      .replace(new RegExp('^(\\s*-\\s*)' + name + '(\\s*)$', 'gmi'), '$1' + me + '$2');
  }
  return out;
}

/* 8 AM to 9 PM in Georgia. */
export function outsideHours(now = Date.now()) {
  const hhmm = businessHHMM(now);
  if (!hhmm) return false;
  return hhmm < SEND_FROM || hhmm > SEND_UNTIL;
}
/* Production always judges the hours by the clock; under test controls only when a request pins its clock
   (X-HSF-Test-Now), the way quiet-hours.mjs does, so a gate round at 11 PM tests what it tests at noon. */
export function hoursCheck(env, request) {
  if (!testControlsEnabled(env)) return { judge: true, now: Date.now() };
  const h = request && request.headers ? request.headers.get('X-HSF-Test-Now') : null;
  const t = h ? Date.parse(h) : NaN;
  return Number.isFinite(t) ? { judge: true, now: t } : { judge: false, now: Date.now() };
}

/* ---- the webhook ------------------------------------------------------------------------------------------- */

export function webhookSecret(env) {
  if (testControlsEnabled(env)) return String((env && env.QUO_WEBHOOK_SECRET) || '') || TEST_WEBHOOK_SECRET;
  return String((env && env.QUO_WEBHOOK_SECRET) || '').trim() || null;
}

const b64ToBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const bytesToB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function hmacB64(keyBytes, data) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return bytesToB64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}
function sameString(a, b) {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
function keyBytes(secret) {
  const s = String(secret || '');
  try { return b64ToBytes(s.startsWith('whsec_') ? s.slice(6) : s); } catch { return null; }
}

/* True only for a delivery signed with our secret, inside five minutes. `id` is the delivery id to answer once. */
export async function verifyWebhook(secret, headers, rawBody, now = Date.now()) {
  if (!secret) return { ok: false, why: 'NO_SECRET' };
  const kb = keyBytes(secret);
  if (!kb || !kb.length) return { ok: false, why: 'BAD_SECRET' };
  const id = headers.get('webhook-id');
  const ts = headers.get('webhook-timestamp');
  const sig = headers.get('webhook-signature');
  if (id && ts && sig) {
    const secs = Number(ts);
    if (!Number.isFinite(secs) || Math.abs(now / 1000 - secs) > 300) return { ok: false, why: 'STALE' };
    const want = await hmacB64(kb, id + '.' + ts + '.' + rawBody);
    const good = sig.split(' ').some((part) => { const [v, s] = part.split(','); return v === 'v1' && sameString(s, want); });
    return good ? { ok: true, id } : { ok: false, why: 'BAD_SIGNATURE' };
  }
  const legacy = headers.get('openphone-signature');
  if (legacy) {
    const [scheme, version, ms, digest] = legacy.split(';');
    if (scheme !== 'hmac' || version !== '1') return { ok: false, why: 'BAD_SIGNATURE' };
    if (!Number.isFinite(Number(ms)) || Math.abs(now - Number(ms)) > 300000) return { ok: false, why: 'STALE' };
    const want = await hmacB64(kb, ms + '.' + rawBody);
    return sameString(digest, want) ? { ok: true, id: null } : { ok: false, why: 'BAD_SIGNATURE' };
  }
  return { ok: false, why: 'UNSIGNED' };
}
/* What a test (or a setup check) signs with. */
export async function signWebhook(secret, id, ts, rawBody) {
  return 'v1,' + await hmacB64(keyBytes(secret), id + '.' + ts + '.' + rawBody);
}

/* One event, whichever shape Quo sent: { type, id, text, from, to, status, error, at, phoneNumberId }. */
export function readEvent(payload) {
  const p = payload || {};
  const type = String(p.type || '');
  const d = p.data || {};
  if (d.resource) {
    const r = d.resource, c = d.context || {};
    return { type, id: r.id || null, text: r.text ?? r.body ?? '', status: r.status || null, error: r.errorCode || r.error || null,
      from: c.senderIdentifier || r.from || null, to: c.recipientIdentifiers || r.to || [], at: r.createdAt || p.createdAt || null,
      direction: r.direction || null };
  }
  const o = d.object || {};
  return { type, id: o.id || null, text: o.text ?? o.body ?? '', status: o.status || null, error: o.errorCode || null,
    from: o.from || null, to: Array.isArray(o.to) ? o.to : (o.to ? [o.to] : []), at: o.createdAt || p.createdAt || null,
    direction: o.direction || null };
}

/* WHAT A REPLY SAYS ABOUT BEING TEXTED. The carrier keywords (CTIA) are an opt-out; "wrong number" is a wrong number;
   START / UNSTOP is a written opt-in. Anything else is a reply for a person to read. */
const STOP_WORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT', 'STOP ALL', 'OPT OUT']);
export function consentFromReply(text) {
  const t = String(text || '').trim().toUpperCase().replace(/[.!\s]+$/, '').replace(/\s+/g, ' ');
  if (STOP_WORDS.has(t)) return { action: 'OPT_OUT', scope: 'ALL_TEXT', word: t };
  if (t === 'START' || t === 'UNSTOP') return { action: 'OPT_IN_WRITTEN', scope: 'ALL_TEXT', word: t };
  if (/\bwrong (number|person|#)\b/i.test(String(text || ''))) return { action: 'WRONG_NUMBER', scope: 'ALL_TEXT', word: 'WRONG NUMBER' };
  return null;
}
