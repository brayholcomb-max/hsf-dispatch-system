/* /api/review/enter?as=OWNER|LYLE|DRIVER: ONE TAP INTO A REVIEW PREVIEW (fake data only).

   The owner reviews HSF on his phone. A review preview has no real customer, no real driver and no
   real money, so signing in there buys nothing worth guarding. This endpoint is the one tap: it mints
   the same credential the normal flows mint, stores it where the app looks for it, and sends the
   phone to the app. No login, no owner secret, no enrollment, no pairing.

   THIS CAN NEVER EXIST IN PRODUCTION. It answers only when ALL THREE hold, and otherwise answers
   exactly what an unknown API path answers (the catchall's 404, same body, same status):

     1. env.HSF_REVIEW_ENTRY === '1'. Set ONLY in wrangler.toml [env.preview.vars], written at preview
        deploy time and never committed to the top level. Production has no such variable.
     2. the request host is one of the comma list in env.HSF_REVIEW_ENTRY_HOSTS (exact match, so a
        look-alike host, a sub-domain, or a production host never matches).
     3. the bound D1 carries operator_settings key 'review_world' = '1', a row seeded only into review
        databases. A preview that was ever pointed at a real database has no such row.

   OWNER  -> an operator device for identity BRAY.     LYLE -> an operator device, identity OPERATOR.
   DRIVER -> a driver device for the seeded review driver ("Jake Turner"; review worlds use realistic made-up names, and
   isolation is proven by the review_world marker plus an explicit allow-list, not by a name prefix).
   Each tap mints a new device (the plain token is never stored, only its hash) and writes a
   REVIEW_ENTRY audit row. At most 20 review devices per identity stay active: the oldest are revoked.
   The Driver's pairing-code flow is untouched, so it stays testable beside this convenience. */

import { generateOperatorToken, generateDeviceToken, sha256Hex } from '../../_lib/auth.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { onRequest as unknownRoute } from '../[[catchall]].js';

export const REVIEW_LABEL = 'REVIEW ENTRY';
export const REVIEW_DEVICE_CAP = 20;
export const REVIEW_DRIVER_NAME = 'Jake Turner';
/* A review world seeded before 2026-10-08 named the same driver this; it still signs in until it is reseeded. */
export const LEGACY_REVIEW_DRIVER_NAME = 'ZZ Test Driver';
export const MARKER_KEY = 'review_world';

/* The three storage keys the apps read (operator/operator.js DEVICE_KEY, driver-shared.mjs). */
const OPERATOR_DEVICE_KEY = 'hsfOperatorDevice_v1';
const DRIVER_TOKEN_KEY = 'hsfDriverDeviceToken_v1';
const DRIVER_IDENTITY_KEY = 'hsfDriverIdentity_v1';
const DRIVER_REVOKED_KEY = 'hsfDeviceRevoked_v1';
const DRIVER_PAIR_REQUEST_KEY = 'hsfPairRequest_v1';
const OPERATOR_PAIR_REQUEST_KEY = 'hsfOperatorPairRequest_v1';

const ROLES = {
  OWNER:  { kind: 'OPERATOR', identity: 'BRAY' },
  LYLE:   { kind: 'OPERATOR', identity: 'OPERATOR' },
  DRIVER: { kind: 'DRIVER' }
};

function hostList(env) {
  return String((env && env.HSF_REVIEW_ENTRY_HOSTS) || '')
    .split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
}

async function markerPresent(db) {
  if (!db) return false;
  try {
    const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
      .bind(MARKER_KEY).first();
    return !!row && String(row.value_json).trim() === '1';
  } catch { return false; }
}

/* Gate: returns true only when env var, host and database marker all agree. */
export async function reviewEntryOpen(context) {
  const env = context.env || {};
  if (env.HSF_REVIEW_ENTRY !== '1') return false;
  let host = '';
  try { host = new URL(context.request.url).hostname.toLowerCase(); } catch { return false; }
  if (!host || hostList(env).indexOf(host) === -1) return false;
  return markerPresent(env.HSF_DB);
}

function jsString(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, '');
}

function page({ title, say, target, writes, removes }) {
  const script =
    'try{' +
    writes.map(([k, v]) => 'localStorage.setItem(' + jsString(k) + ',' + jsString(v) + ');').join('') +
    removes.map((k) => 'localStorage.removeItem(' + jsString(k) + ');').join('') +
    '}catch(e){}' +
    'location.replace(' + jsString(target) + ');';
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
    '<title>' + title + '</title>' +
    '<style>body{font:18px/1.4 -apple-system,system-ui,sans-serif;margin:0;padding:32px 20px;background:#faf6ee;color:#2b2118}' +
    'a{color:#7a3b12;font-weight:700}</style></head><body>' +
    '<p>' + say + '</p>' +
    '<p><a href="' + target + '">Tap here if it does not open.</a></p>' +
    '<script>' + script + '</script></body></html>';
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    }
  });
}

function plain(status, words) {
  return new Response(words, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

/* Revoke the oldest review devices beyond the cap, for one identity or one driver. */
async function capOperatorDevices(db, identity, ts) {
  const { results = [] } = await db.prepare(
    `SELECT id FROM operator_devices
      WHERE identity = ? AND label = ? AND active = 1
      ORDER BY created_at DESC, rowid DESC`
  ).bind(identity, REVIEW_LABEL).all();
  const extra = results.slice(REVIEW_DEVICE_CAP);
  for (const r of extra) {
    await db.prepare(`UPDATE operator_devices SET active = 0, revoked_at = ? WHERE id = ?`).bind(ts, r.id).run();
  }
  return extra.length;
}

async function capDriverDevices(db, driverId) {
  const { results = [] } = await db.prepare(
    `SELECT id FROM driver_devices
      WHERE driver_id = ? AND label = ? AND active = 1
      ORDER BY created_at DESC, rowid DESC`
  ).bind(driverId, REVIEW_LABEL).all();
  const extra = results.slice(REVIEW_DEVICE_CAP);
  for (const r of extra) {
    await db.prepare(`UPDATE driver_devices SET active = 0 WHERE id = ?`).bind(r.id).run();
  }
  return extra.length;
}

export async function onRequest(context) {
  /* Anything but a plain GET, or any gate failing, is an unknown route. Nothing is read or written. */
  if (context.request.method !== 'GET' || !(await reviewEntryOpen(context))) return unknownRoute(context);

  const db = context.env.HSF_DB;
  const asked = String(new URL(context.request.url).searchParams.get('as') || '').trim().toUpperCase();
  const role = ROLES[asked];
  if (!role) return plain(400, 'Use ?as=OWNER, ?as=LYLE or ?as=DRIVER.');

  const ts = nowIso();

  if (role.kind === 'OPERATOR') {
    const token = generateOperatorToken();
    const id = newId('opd');
    await db.prepare(
      `INSERT INTO operator_devices (id, identity, label, device_token_hash, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    ).bind(id, role.identity, REVIEW_LABEL, await sha256Hex(token), ts).run();
    const revoked = await capOperatorDevices(db, role.identity, ts);
    await audit(db, {
      actorType: 'SYSTEM', actorId: 'REVIEW_ENTRY', action: 'REVIEW_ENTRY',
      entityType: 'operator_device', entityId: id,
      after: { as: asked, identity: role.identity, revoked_oldest: revoked }
    });
    /* The Operator app has no PIN (5.0H.134). A review-world device on a preview host is forgotten and sent
       back to its review link if the server no longer knows it (operator.js isReviewDevice). */
    const device = JSON.stringify({ token, identity: role.identity, open: true, label: 'Review', review: 'REVIEW_WORLD' });
    return page({
      title: 'Opening the review',
      say: 'Opening the HSF Operator review (' + (asked === 'OWNER' ? 'Bray' : 'Lyle') + ', fake data)...',
      target: '/operator/',
      writes: [[OPERATOR_DEVICE_KEY, device]],
      removes: [OPERATOR_PAIR_REQUEST_KEY]
    });
  }

  /* DRIVER */
  const driver = await db.prepare(
    `SELECT id, display_name, training_status FROM drivers WHERE display_name IN (?, ?) AND active = 1
      ORDER BY (display_name = ?) DESC, created_at LIMIT 1`
  ).bind(REVIEW_DRIVER_NAME, LEGACY_REVIEW_DRIVER_NAME, REVIEW_DRIVER_NAME).first();
  if (!driver) return plain(409, 'This review has no "' + REVIEW_DRIVER_NAME + '" yet. Ask Bray to reseed it.');

  const token = generateDeviceToken();
  const id = newId('dev');
  await db.prepare(
    `INSERT INTO driver_devices (id, driver_id, device_token_hash, label, active, created_at)
     VALUES (?, ?, ?, ?, 1, ?)`
  ).bind(id, driver.id, await sha256Hex(token), REVIEW_LABEL, ts).run();
  const revoked = await capDriverDevices(db, driver.id);
  await audit(db, {
    actorType: 'SYSTEM', actorId: 'REVIEW_ENTRY', action: 'REVIEW_ENTRY',
    entityType: 'driver_device', entityId: id,
    after: { as: asked, driver_id: driver.id, revoked_oldest: revoked }
  });
  const parts = String(driver.display_name).trim().split(/\s+/);
  const shortName = parts.length > 1 ? parts[0] + ' ' + parts[parts.length - 1].charAt(0).toUpperCase() + '.' : parts[0];
  return page({
    title: 'Opening the review',
    say: 'Opening the HSF Driver review (' + driver.display_name + ', fake data)...',
    target: '/',
    writes: [
      [DRIVER_TOKEN_KEY, token],
      [DRIVER_IDENTITY_KEY, JSON.stringify({ id: driver.id, name: driver.display_name, short_name: shortName,
        training_status: driver.training_status })]
    ],
    removes: [DRIVER_REVOKED_KEY, DRIVER_PAIR_REQUEST_KEY]
  });
}
