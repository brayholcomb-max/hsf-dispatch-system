/* NOTIFY LYLE — THE OWNER'S RULES FOR WHAT BUZZES A PHONE (notify-lyle-1; ships as Operator 5.0H.106 in ops-lane-1).
 *
 * Owner, 2026-10-05: "The app has to have the ability to notify Lyle through text messages and
 * stuff." The fastest real path is Web Push to the installed Operator app; SMS is a later provider
 * decision (HSF_RT2_private/notify/NOTIFY_PLAN.md). The push pipeline itself already existed
 * (web-push.mjs, operator-events.mjs, the notifier Worker); what it lacked was an owner's say in
 * it. This file is that say, and nothing else:
 *
 *   WHICH KINDS buzz at all        one switch per kind, default ON
 *   WHO gets them                  the card's owner on TODAY (the default), Lyle, Bray, or both
 *   QUIET HOURS                    a window in which only the kinds marked "even in quiet hours"
 *                                  buzz; everything else is HELD and sent once when the window
 *                                  ends, if the card is still open
 *   WHERE A TAP GOES               the exact TODAY card (cardKeyFor / deepLinkFor)
 *
 * WHAT IT NEVER DOES. It never notifies a customer or a driver: the only recipients that exist
 * are the two Operator identities, OPERATOR (Lyle) and BRAY. It never closes or hides a card:
 * push is a tap on the shoulder and the work stays on TODAY whatever happens to the buzz. It never
 * puts a person, an address or an amount in a notification: the lock-screen sentence is a constant
 * per kind (operator-events.mjs PUSH), and the push itself carries no payload.
 *
 * STORED in operator_settings under `notify_rules` — one row, no migration. A kind that is not in
 * the catalogue below is dropped on save rather than stored, so a typo cannot become a rule that
 * silently never fires. */

import { businessMinutes } from './business-date.mjs';

export const RULES_KEY = 'notify_rules';
export const IDENTITIES = { LYLE: 'OPERATOR', BRAY: 'BRAY' };
export const TO_CHOICES = ['OWNER', 'OPERATOR', 'BRAY', 'BOTH'];

/* THE CATALOGUE. `owner` is who the card lands on (task-ownership.mjs), stated here so the rules
   screen can say it; the actual recipient on a send is always derived from the event's own owner,
   so this and TODAY can never disagree. `urgent` kinds buzz even in quiet hours by default: a
   driver who has not left, or who dropped out, cannot wait until seven in the morning. */
export const NOTIFY_KINDS = [
  { category: 'DRIVER_DROPPED', owner: 'OPERATOR', urgent: true,
    label: 'A driver dropped out with deliveries left' },
  { category: 'ROUTE_NOT_STARTED', owner: 'OPERATOR', urgent: true,
    label: 'A driver has not left the barn 20 minutes after the planned time' },
  { category: 'ROUTE_NO_SHOW', owner: 'OPERATOR', urgent: true,
    label: 'Still not left 45 minutes after the planned time' },
  { category: 'PROMISE_MISS', owner: 'OPERATOR', urgent: true,
    label: 'A delivery is projected to miss its promised window' },
  { category: 'PROMISE_URGENT', owner: 'OPERATOR', urgent: true,
    label: 'A delivery is about to run past its promised window' },
  { category: 'PROMISE_TIGHT', owner: 'OPERATOR', urgent: false,
    label: 'A delivery is close to the end of its promised window' },
  { category: 'DRIVER_TRUCK_CHANGE', owner: 'OPERATOR', urgent: false,
    label: 'A driver is bringing a different truck (their route waits on you)' },
  { category: 'DRIVER_NEEDS_TRUCK', owner: 'OPERATOR', urgent: false,
    label: 'A driver has no truck on file' },
  { category: 'CUSTOMER_COMPLAINT', owner: 'OPERATOR', urgent: false,
    label: 'A customer complaint, damage report or low review' },
  { category: 'LONG_DISTANCE_UNPRICED', owner: 'OPERATOR', urgent: false,
    label: 'A long-distance fee still undecided on a day already sent' },
  /* delivery-fee-economics-1: the fee is the policy's, so Lyle is not asked to price anything; he is
     told a customer is waiting for the fee text. Not urgent: quiet hours hold it until 7 AM. */
  { category: 'LONG_DISTANCE_QUOTE_NEEDED', owner: 'OPERATOR', urgent: false,
    label: 'A long-distance customer needs a fee text' },
  { category: 'LONG_DISTANCE_NO_ANSWER', owner: 'OPERATOR', urgent: false,
    label: 'A long-distance customer has not answered the fee text in a day' },
  { category: 'DRIVER_REQUIRED', owner: 'OPERATOR', urgent: false,
    label: 'A driver is still needed this week' },
  { category: 'REPAIR_APPROVAL', owner: 'OPERATOR', urgent: false,
    label: 'A new plan is waiting for your approval' },
  { category: 'PAYMENT_MISMATCH', owner: 'BRAY', urgent: false,
    label: 'A payment does not match what was due' },
  { category: 'COMMITTED_DRIVER_CHANGED', owner: 'BRAY', urgent: false,
    label: 'A confirmed driver changed plans this week' },
  { category: 'SYSTEM_FAILURE', owner: 'BRAY', urgent: true,
    label: 'New orders are not arriving (order sync off)' },
  /* ops-lane-1 (owner 2026-10-05): both of them are reminded, whoever acts first wins. Once an
     evening at most, never in quiet hours (reorder-notify.mjs). */
  { category: 'REORDER_DUE', owner: 'OPERATOR', shared: true, urgent: false, default_to: 'BOTH',
    label: 'Past customers are due for a reorder text (one evening reminder, to Lyle and Bray)' }
];
const KIND = new Map(NOTIFY_KINDS.map((k) => [k.category, k]));
export const isKnownKind = (c) => KIND.has(String(c || ''));

/* Ten at night to seven in the morning, Eastern — the business clock, not the phone's. */
export const DEFAULT_QUIET = { on: true, start: '21:00', end: '07:00' };

export function defaultRules() {
  const kinds = {};
  for (const k of NOTIFY_KINDS) kinds[k.category] = { on: true, to: k.default_to || 'OWNER', through_quiet: !!k.urgent };
  return { version: 1, kinds, quiet: { ...DEFAULT_QUIET }, updated_at: null, updated_by: null };
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMin = (s) => { const m = HHMM.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/* Merge whatever is stored (or posted) over the defaults, keeping only what is valid. A rule that
   cannot be read is the default, never "off": a corrupt row must not silence Lyle's phone. */
export function normalizeRules(input) {
  const out = defaultRules();
  const src = input && typeof input === 'object' ? input : {};
  const kinds = src.kinds && typeof src.kinds === 'object' ? src.kinds : {};
  for (const [cat, v] of Object.entries(kinds)) {
    if (!KIND.has(cat) || !v || typeof v !== 'object') continue;
    const k = out.kinds[cat];
    if (typeof v.on === 'boolean') k.on = v.on;
    if (TO_CHOICES.includes(String(v.to || '').toUpperCase())) k.to = String(v.to).toUpperCase();
    if (typeof v.through_quiet === 'boolean') k.through_quiet = v.through_quiet;
  }
  const q = src.quiet && typeof src.quiet === 'object' ? src.quiet : {};
  if (typeof q.on === 'boolean') out.quiet.on = q.on;
  if (toMin(q.start) !== null) out.quiet.start = q.start;
  if (toMin(q.end) !== null) out.quiet.end = q.end;
  if (out.quiet.start === out.quiet.end) out.quiet.on = false;   // an empty window is no window
  out.updated_at = src.updated_at || null;
  out.updated_by = src.updated_by || null;
  return out;
}

export async function readRules(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
    .bind(RULES_KEY).first().catch(() => null);
  let v = null; try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return normalizeRules(v);
}

export async function writeRules(db, input, { actor = 'OPERATOR', now = new Date().toISOString() } = {}) {
  const current = await readRules(db);
  /* A save is a PATCH over what is there: a screen that only sends the quiet hours must not reset
     every kind to its default. */
  const merged = normalizeRules({
    kinds: { ...current.kinds, ...((input && input.kinds) || {}) },
    quiet: { ...current.quiet, ...((input && input.quiet) || {}) },
    updated_at: now, updated_by: actor
  });
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                                    updated_by = excluded.updated_by`
  ).bind(RULES_KEY, JSON.stringify(merged), now, actor).run();
  return merged;
}

/* ------------------------------------------------------------------ quiet hours */

export function inQuietMinute(rules, minute) {
  const q = rules && rules.quiet;
  if (!q || !q.on) return false;
  const s = toMin(q.start), e = toMin(q.end);
  if (s === null || e === null || s === e) return false;
  return s < e ? (minute >= s && minute < e) : (minute >= s || minute < e);
}
export const inQuiet = (rules, instantMs) => inQuietMinute(rules, businessMinutes(instantMs));

const STEP = 5 * 60000;
/* The first moment at or after `fromMs` that is outside quiet hours, to five minutes. Walking the
   business clock rather than doing offset arithmetic keeps it right across a daylight-saving
   change, and a day has only 288 steps. */
export function quietEndAfter(rules, fromMs) {
  let t = fromMs;
  for (let i = 0; i < 300 && inQuiet(rules, t); i++) t += STEP;
  return t;
}

/* ------------------------------------------------------------------ the decision */

/* How long an alert stays news. Mirrors operator-events.mjs PUSH_FRESH_MINUTES; repeated here
   only to keep this file free of an import cycle. */
export const FRESH_MINUTES = 30;

/* Who a kind goes to, for an event whose card belongs to `owner`. Only ever OPERATOR and/or BRAY. */
export function recipientsFor(rules, category, owner) {
  const k = rules && rules.kinds && rules.kinds[category];
  if (!k || !k.on) return [];
  const own = owner === IDENTITIES.BRAY ? IDENTITIES.BRAY : IDENTITIES.LYLE;
  switch (k.to) {
    case 'OPERATOR': return [IDENTITIES.LYLE];
    case 'BRAY': return [IDENTITIES.BRAY];
    case 'BOTH': return [IDENTITIES.LYLE, IDENTITIES.BRAY];
    default: return [own];
  }
}

/* THE ONE DECISION, for one push-worthy event at one moment:
 *
 *   { send: true,  recipients, effective_at }       buzz now
 *   { send: false, reason: 'OFF' }                    the owner switched this kind off
 *   { send: false, reason: 'QUIET_HOURS', until }     held; sent when quiet hours end if still open
 *   { send: false, reason: 'STALE' }                  no longer news (or held past its moment)
 *   { send: false, reason: 'UNKNOWN_KIND' }           not a kind HSF sends
 *
 * HELD, NOT DROPPED. An event that arrives in quiet hours — or that was still waiting to be sent
 * when quiet hours began — is news again at the moment they end: its freshness is measured from
 * then. So a truck notice at 9:40 at night buzzes once at 7:00, if Lyle has not already dealt with
 * it from TODAY. */
export function decide(rules, ev, nowMs = Date.now()) {
  const cat = ev && ev.push_category;
  if (!KIND.has(String(cat || ''))) return { send: false, reason: 'UNKNOWN_KIND' };
  const k = rules.kinds[cat];
  const recipients = recipientsFor(rules, cat, ev.owner);
  if (!k || !k.on || !recipients.length) return { send: false, reason: 'OFF' };
  const occurred = Date.parse(ev.occurred_at || '') || nowMs;
  const fresh = FRESH_MINUTES * 60000;
  if (!k.through_quiet && rules.quiet && rules.quiet.on) {
    if (inQuiet(rules, nowMs)) {
      return { send: false, reason: 'QUIET_HOURS', until: new Date(quietEndAfter(rules, nowMs)).toISOString(), recipients };
    }
    /* Did quiet hours begin while this was still news? Then it was held, and it is news again
       from the moment they ended. */
    let effective = occurred;
    for (let t = occurred; t <= occurred + fresh; t += STEP) {
      if (inQuiet(rules, t)) { effective = quietEndAfter(rules, t); break; }
    }
    if (effective > nowMs || nowMs - effective > fresh) return { send: false, reason: 'STALE' };
    return { send: true, recipients, effective_at: new Date(effective).toISOString() };
  }
  if (nowMs - occurred > fresh) return { send: false, reason: 'STALE' };
  return { send: true, recipients, effective_at: new Date(occurred).toISOString() };
}

/* ------------------------------------------------------------------ where a tap goes */

/* THE CARD A NOTIFICATION IS ABOUT, as TODAY names it (today.js stamps the same keys on each card
   as `card_keys`, and the Operator draws them as data-card). One function on each side of the
   wire, built from fields both sides already have, so they cannot drift:
 *
 *   obl:<obligation id>    every obligation card (truck notices, staffing, a new plan, fees, reviews)
 *   exc:<exception id>     a problem a driver reported (complaint, damage, payment mismatch)
 *   drop:<route id>        a driver who dropped out
 *   late:<route id>        a driver who has not left the barn
 *   stop:<route stop id>   a customer's promise at risk */
export function cardKeyFor(ev) {
  if (!ev) return null;
  if (ev.obligation_id) return 'obl:' + ev.obligation_id;
  const id = ev.subject_id;
  if (!id) return null;
  switch (ev.source) {
    case 'EXCEPTION': return 'exc:' + id;
    case 'ROUTE': return 'drop:' + id;
    case 'ROUTE_LATE': return 'late:' + id;
    case 'PROMISE_RISK': return 'stop:' + id;
    default: return null;
  }
}

/* The same keys, for a TODAY card. */
export function cardKeysOfNeed(n) {
  if (!n) return [];
  const keys = [];
  if (n.obligation_id) keys.push('obl:' + n.obligation_id);
  if (n.exception_id) keys.push('exc:' + n.exception_id);
  if (n.type === 'DRIVER_DROPPED_OUT' && n.route_id) keys.push('drop:' + n.route_id);
  if (n.type === 'ROUTE_NOT_STARTED' && n.route_id) keys.push('late:' + n.route_id);
  if (n.type === 'PROMISE_AT_RISK' && n.route_stop_id) keys.push('stop:' + n.route_stop_id);
  return keys;
}

/* `/operator/#card=<key>&open=<screen>`: TODAY finds the card and opens its main target; if the
   card is gone (handled already, or it is the other owner's), the screen the feed would have
   opened is the fallback. */
export function deepLinkFor(ev) {
  const key = cardKeyFor(ev);
  const open = (ev && ev.open_screen) || 'today';
  if (!key) return '/operator/#' + open;
  return '/operator/#card=' + encodeURIComponent(key) + '&open=' + encodeURIComponent(open);
}

/* ------------------------------------------------------------------ what the owner must set */

/* EXACTLY WHICH SECRET, AND WHERE. Pages Functions and the notifier Worker are separate
   deployments with separate secrets; either one holding the key can send, and this side can only
   see its own. Booleans only — a value is never read back, logged or returned. */
export function sendingReadiness(env) {
  const pagesKey = !!(env && env.HSF_VAPID_PRIVATE_KEY);
  const missing = [];
  if (!pagesKey) {
    missing.push({
      secret: 'HSF_VAPID_PRIVATE_KEY', where: 'Cloudflare Pages project "sop" (production)',
      fix: 'npx wrangler pages secret put HSF_VAPID_PRIVATE_KEY --project-name=sop',
      why: 'The Operator app cannot sign a push without it. Use the same private key the notifier Worker ' +
        'already holds (it pairs with the public key in web-push.mjs). Then redeploy so Functions see it.'
    });
  }
  return {
    pages_signing_key: pagesKey,
    /* Not knowable from here: a Worker's secrets are not visible to Pages. */
    notifier_worker: 'UNKNOWN_FROM_HERE',
    notifier_note: 'The 15-minute heartbeat is the hsf-notifier Worker (workers/notifier). Its deployed ' +
      'code predates the event alerts; redeploy it from this branch so a quiet day still buzzes.',
    missing,
    can_send_from_app: pagesKey
  };
}
