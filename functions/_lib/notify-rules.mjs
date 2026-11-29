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
 *   WHERE A TAP GOES               one target per alert (notify-target.mjs)
 *
 * WHAT IT NEVER DOES. It never notifies a customer, and it never sends a driver an Operator alert: the only
 * recipients of a NOTIFY_KINDS alert are the two Operator identities, OPERATOR (Lyle) and BRAY. (A driver hears
 * only about his own route, from the separate DRIVER_NOTIFY_KINDS below, sent by driver-notify.mjs.) It never closes or hides a card:
 * push is a tap on the shoulder and the work stays on TODAY whatever happens to the buzz. It never
 * puts an address or an amount in a notification. A first name (the driver's, or the customer's by
 * the canonical salutation) is in the title (notify-target.mjs); the push itself carries no payload,
 * the phone asks for its own alert (operator-events.mjs latestPushFor).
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
  /* new-order-push-1 (Lyle, through Bray, 2026-11-02): "The absolute only time I get a notification on my phone through
     the Operator app is from the new order comes in." One push per order, the moment it arrives (held through quiet
     hours, then sent at the end of them), opening that order's confirmation. It is the ONLY kind Lyle's phone gets:
     see LYLE_ONLY_KINDS and recipientsFor below. */
  { category: 'NEW_ORDER', owner: 'OPERATOR', urgent: false,
    label: 'A new order came in (one push per order, opening its confirmation)' },
  { category: 'DRIVER_DROPPED', owner: 'BRAY', urgent: true,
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
  { category: 'CUSTOMER_COMPLAINT', owner: 'OPERATOR', urgent: false,
    label: 'A customer complaint or damage report from a delivery' },
  /* notify-deeplink-1: a low review used to buzz as a "complaint". Same trigger, same person (the
     back office owns review follow-ups), its own words. A rule saved for CUSTOMER_COMPLAINT before
     the split still applies to it (normalizeRules). */
  { category: 'REVIEW_LOW', owner: 'OPERATOR', urgent: false,
    label: 'A customer left a low review' },
  /* notify-deeplink-1 (owner-approved 2026-10-11): a customer raised an issue from the day-after text. Its
     own push, naming the customer, opening their case. The routine day-after texts never buzz one by
     one: they are the single morning aggregate below. */
  { category: 'CUSTOMER_ISSUE_OPEN', owner: 'OPERATOR', urgent: false,
    label: 'A customer has an issue (raised from a day-after text)' },
  /* lyle-texts-1 (owner 2026-11-02): the customer texts are Lyle's, so the morning push and the low-review push are his. */
  { category: 'DAY_AFTER_READY', owner: 'OPERATOR', urgent: false,
    label: 'The day-after texts are ready (one push each morning, never one per customer)' },
  /* TIME-DEPENDENT, SO URGENT (owner 2026-10-11): a customer must hear about a long-distance fee BEFORE the
     plan is sent, so these buzz through quiet hours (always_urgent: the quiet-hours switch does not apply to
     them; the owner can still turn the kind off or choose who gets it). */
  { category: 'LONG_DISTANCE_UNPRICED', owner: 'OPERATOR', urgent: true, always_urgent: true,
    label: 'A long-distance fee still undecided on a day already sent' },
  /* delivery-fee-economics-1: the fee is the policy's, so Lyle is not asked to price anything; he is
     told a customer is waiting for the fee text. notify-deeplink-1: the moment the order is known to need
     it, urgent. */
  { category: 'LONG_DISTANCE_QUOTE_NEEDED', owner: 'OPERATOR', urgent: true, always_urgent: true,
    label: 'A new order needs a long-distance fee text (the moment it comes in)' },
  /* notify-deeplink-1: the map could not measure the drive (it is off, or it cannot find the address). Said,
     not silent: the order might be far away. */
  { category: 'LONG_DISTANCE_UNMEASURED', owner: 'OPERATOR', urgent: true, always_urgent: true,
    label: 'The drive to a new order could not be measured (check the address)' },
  { category: 'LONG_DISTANCE_NO_ANSWER', owner: 'OPERATOR', urgent: false,
    label: 'A long-distance customer has not answered the fee text in a day' },
  { category: 'DRIVER_REQUIRED', owner: 'BRAY', urgent: false,
    label: 'A driver is still needed this week' },
  { category: 'REPAIR_APPROVAL', owner: 'OPERATOR', urgent: false,
    label: 'A new plan is waiting for your approval' },
  { category: 'PAYMENT_MISMATCH', owner: 'BRAY', urgent: false,
    label: 'A payment does not match what was due' },
  { category: 'COMMITTED_DRIVER_CHANGED', owner: 'BRAY', urgent: false,
    label: 'A confirmed driver changed plans this week' },
  { category: 'SYSTEM_FAILURE', owner: 'BRAY', urgent: true,
    label: 'New orders are not arriving (order sync off)' },
  /* release-c location (owner 2026-10-16): Lyle "should get a notification", and Bray too. Once per driver
     per day (notification_sends keys it on the route), cleared by itself when the phone is back on Always. */
  { category: 'DRIVER_LOCATION_OFF', owner: 'OPERATOR', urgent: false, default_to: 'BOTH',
    label: 'A driver\u2019s phone is not sharing location properly (not on Always, location off, or sharing turned off)' },
  /* live-track-1 (owner 2026-11-13: "I need to know immediately if any of these guys don't allow location permission,
     that's really, really important, ASAP"). During his route today HSF cannot see the truck at all: location off or
     blocked, sharing turned off, or GO with no position for 5 minutes. Urgent: it buzzes even in quiet hours. Once per
     route (notification_sends), apart from the milder kind above, so getting worse always buzzes. */
  { category: 'DRIVER_LOCATION_DENIED', owner: 'OPERATOR', urgent: true, default_to: 'BOTH',
    label: 'A driver on his route has location OFF, or tapped GO and HSF has no position from his phone' },
  /* release-c gear (owner 2026-10-17, after Bowman reached the barn with no wheelbarrow): from 7 PM the evening
     before, Lyle and Bray both hear about a driver on tomorrow's route who has not confirmed his wheelbarrow and
     strap. Once per driver per day (notification_sends keys it on the route), cleared by itself when his phone
     confirms them (gear-check.mjs). */
  { category: 'DRIVER_GEAR_NOT_CONFIRMED', owner: 'OPERATOR', shared: true, urgent: false, default_to: 'BOTH',
    label: 'A driver on tomorrow\u2019s route has not confirmed his wheelbarrow, strap and blower or broom (from 7 PM the night before)' },
  /* security-1 (owner 2026-11-29): a driver phone waiting for approval is a driver who cannot start, so it buzzes
     through quiet hours (a 6 AM barn time is inside them). Once per request (notification_sends). */
  { category: 'DRIVER_PHONE_APPROVAL', owner: 'BRAY', urgent: true, always_urgent: true, default_to: 'BOTH',
    label: 'A new phone asked to pair as a driver (it sees nothing until you approve it)' },
  /* ops-lane-1 (owner 2026-10-05): both of them are reminded, whoever acts first wins. Once an
     evening at most, never in quiet hours (reorder-notify.mjs). */
  { category: 'REORDER_DUE', owner: 'OPERATOR', shared: true, urgent: false, default_to: 'BOTH',
    label: 'Past customers are due for a reorder text (one evening reminder, to Lyle and Bray)' }
];
const KIND = new Map(NOTIFY_KINDS.map((k) => [k.category, k]));
export const isKnownKind = (c) => KIND.has(String(c || ''));

/* THE DRIVER ALERTS (driver-push-1, owner 2026-10-17: "make sure the app can send notifications to the drivers.
 * Make it easy for them."). A SEPARATE CATALOGUE, not more rows in NOTIFY_KINDS, because the rule above is that a
 * kind in NOTIFY_KINDS can only ever reach Lyle or Bray, and every reader of it (recipientsFor, decide, the TODAY
 * push loop, the rules test) depends on that. A driver kind has exactly one possible recipient: THE DRIVER WHOSE
 * ROUTE IT IS. There is no "send to" choice for it, and nothing in this file can point one at anybody else; the
 * sender (driver-notify.mjs) reads the driver from the route row it is about.
 *
 * The owner's say is the same as for his own alerts: a switch per kind, and whether it may buzz in quiet hours (the
 * ONE quiet window below; default no for all four). Owner, 2026-10-17 ~9 PM: "the driver alert should just be the
 * morning of the day before so they're ready, and then another one the night before too" — so there is no
 * morning-of alert; the two scheduled ones are the morning of the day before and 7 PM the night before. */
export const DRIVER_NOTIFY_KINDS = [
  { category: 'DRIVER_ROUTE_READY', audience: 'DRIVER', urgent: false,
    label: 'Driver: his route for a day is ready (the moment it is approved)' },
  { category: 'DRIVER_ROUTE_CHANGED', audience: 'DRIVER', urgent: false,
    label: 'Driver: his route changed (stops, their order, or his barn time) after he was told' },
  { category: 'DRIVER_DAY_BEFORE', audience: 'DRIVER', urgent: false,
    label: 'Driver: the morning before his route day (9 AM), "Tomorrow you\u2019re driving" with his barn time' },
  { category: 'DRIVER_NIGHT_BEFORE', audience: 'DRIVER', urgent: false,
    label: 'Driver: 7 PM the night before, if he has not done Prepare for tomorrow (wheelbarrow, strap, blower or broom, barn time)' },
  /* live-track-1 (owner 2026-11-14): urgent, because a 6 AM barn time is inside the 9 PM - 7 AM quiet window. */
  { category: 'DRIVER_GO_REMINDER', audience: 'DRIVER', urgent: true,
    label: 'Driver: his barn time + 10 minutes and GO not tapped, "Tap GO in HSF when you leave the barn"' }
];
const DRIVER_KIND = new Map(DRIVER_NOTIFY_KINDS.map((k) => [k.category, k]));
export const isDriverKind = (c) => DRIVER_KIND.has(String(c || ''));
/* Is this driver kind switched on, and may it buzz right now? The quiet window is the owner's one window. */
export function driverKindRule(rules, category) {
  const k = rules && rules.kinds && rules.kinds[category];
  return k ? { on: !!k.on, through_quiet: !!k.through_quiet } : { on: false, through_quiet: false };
}

/* Ten at night to seven in the morning, Eastern — the business clock, not the phone's. */
export const DEFAULT_QUIET = { on: true, start: '21:00', end: '07:00' };

export function defaultRules() {
  const kinds = {};
  for (const k of NOTIFY_KINDS) kinds[k.category] = { on: true, to: k.default_to || 'OWNER', through_quiet: !!k.urgent };
  /* `to` is stated for the screen only: a driver kind goes to the driver whose route it is, and nothing reads it. */
  for (const k of DRIVER_NOTIFY_KINDS) kinds[k.category] = { on: true, to: 'DRIVER', through_quiet: !!k.urgent };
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
  /* A rule saved for CUSTOMER_COMPLAINT before low reviews were split into REVIEW_LOW still governs them. */
  const entries = Object.entries(kinds);
  if (kinds.CUSTOMER_COMPLAINT && !kinds.REVIEW_LOW) entries.push(['REVIEW_LOW', kinds.CUSTOMER_COMPLAINT]);
  for (const [cat, v] of entries) {
    if (DRIVER_KIND.has(cat) && v && typeof v === 'object') {
      /* No `to` for a driver kind: there is nobody else it could go to. */
      if (typeof v.on === 'boolean') out.kinds[cat].on = v.on;
      if (typeof v.through_quiet === 'boolean') out.kinds[cat].through_quiet = v.through_quiet;
      continue;
    }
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
/* WHAT LYLE'S PHONE HEARS (new-order-push-1, Lyle through Bray, 2026-11-02): new orders, and nothing else. "I am already
   ignoring the notifications on the Operator app because when I click on the notification, I can't tell what the
   notification is." Every other kind that would have reached Lyle goes to Bray instead, whatever a saved rule says,
   so nothing that matters goes unheard and Lyle's phone buzzes only for what he asked for. */
export const LYLE_ONLY_KINDS = new Set(['NEW_ORDER']);
export const lyleHears = (category) => LYLE_ONLY_KINDS.has(String(category || ''));

export function recipientsFor(rules, category, owner) {
  /* A driver kind never reaches Lyle or Bray (and is never sent by the Operator push loop). */
  if (DRIVER_KIND.has(String(category || ''))) return [];
  const k = rules && rules.kinds && rules.kinds[category];
  if (!k || !k.on) return [];
  const own = owner === IDENTITIES.BRAY ? IDENTITIES.BRAY : IDENTITIES.LYLE;
  let to;
  switch (k.to) {
    case 'OPERATOR': to = [IDENTITIES.LYLE]; break;
    case 'BRAY': to = [IDENTITIES.BRAY]; break;
    case 'BOTH': to = [IDENTITIES.LYLE, IDENTITIES.BRAY]; break;
    default: to = [own];
  }
  if (lyleHears(category)) return to;
  return [...new Set(to.map((w) => (w === IDENTITIES.LYLE ? IDENTITIES.BRAY : w)))];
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
  const through = k.through_quiet || !!(KIND.get(String(cat)) || {}).always_urgent;
  if (!through && rules.quiet && rules.quiet.on) {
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
 *   loc:<route id>         a driver whose phone is not sharing location properly
 *   gear:<route id>        a driver who has not confirmed his wheelbarrow and strap for the day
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
    case 'ROUTE_LOCATION': return 'loc:' + id;
    case 'ROUTE_GEAR': return 'gear:' + id;
    case 'PROMISE_RISK': return 'stop:' + id;
    case 'PAIR': return 'pair:' + id;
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
  if (n.type === 'DRIVER_PHONE_NEEDS_APPROVAL' && n.request_id) keys.push('pair:' + n.request_id);
  if (n.type === 'ROUTE_NOT_STARTED' && n.route_id) keys.push('late:' + n.route_id);
  /* on-time-1: the late-to-the-barn card stands in for the not-left card on its route, so it answers to the same key. */
  if (n.type === 'DRIVER_LATE_TO_BARN' && n.route_id) keys.push('late:' + n.route_id);
  if (n.type === 'DRIVER_LOCATION_NOT_ALWAYS' && n.route_id) keys.push('loc:' + n.route_id);
  if (n.type === 'DRIVER_GEAR_NOT_CONFIRMED' && n.route_id) keys.push('gear:' + n.route_id);
  if (n.type === 'PROMISE_AT_RISK' && n.route_stop_id) keys.push('stop:' + n.route_stop_id);
  return keys;
}

/* WHERE A TAP GOES is notify-target.mjs (targetFor / notifyUrl): one target per alert, one address
   builder, shared by the push and the feed. cardKeyFor above is only the name of the TODAY card. */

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
