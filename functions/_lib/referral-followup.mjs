/* REVIEWS LEAD INTO REFERRALS (referral-followup-1, owner 2026-10-20).
 *
 * "The driver now asks at the door, but Lyle's follow-up should do it too." After a customer is known to have left a
 * review, the follow-up card's last step asks them to share HSF's information with friends; when they answer with
 * names and numbers, each friend becomes a REFERRAL LEAD tied to the customer who sent them, with a first text Lyle
 * sends himself.
 *
 *   STEP 3 OF 3       ONE WEEK LATER (followup-seq-2, Lyle 2026-10-21): eight days after the delivery, seven after the
 *                     check-in, a customer who answered Happy or already reviewed gets SHARE_ASK_TEXT, signed by the
 *                     sender's first name. It replaced referral-followup-1's same-day thank-you-plus-ask. I sent it
 *                     records REFERRAL_ASK_SENT. Never after a problem.
 *   ONCE A SEASON     never asked twice per customer (phone) per season (July to June, repeat-revenue seasonOf).
 *   AT THE DOOR       the Driver app records its own ask as a NOTE event { kind: 'REFERRAL_ASK', answer: 'YES' | 'NO',
 *                     sent } on the stop (driver-fixes-2). YES: "Asked at the door: said yes", the names question is
 *                     open at once, and the day-8 text still comes. NO: "Asked at the door: said no", no day-8 text.
 *   LEADS             "They gave us names": each name + phone is a communication_events row of type REFERRAL_LEAD on
 *                     the referring customer's order (status OPEN, body_text JSON { name, phone, phone_key }), so no
 *                     new table is needed and the lead stays tied to who sent it. Its first text is drafted signed by
 *                     the sender; I sent it closes the lead (status TEXTED, the words, who and when kept in its
 *                     body_text); Skip closes it (SKIPPED). One lead per referring order per number. The lead's
 *                     text is deliberately NOT a SENT row on the referring order: that order's phone is the
 *                     referrer's, and every "was this customer texted today" reader would count it against them.
 *
 * NOTHING IS EVER SENT BY THE APP. Every text here is sent by a person from his own phone. */
import { senderPhrase, customerFacingSenderName } from './sender-identity.mjs';
import { salutationOrNull } from './customer-name.mjs';
import { phoneKey } from './review-lineage.mjs';
import { seasonOf } from './repeat-revenue.mjs';
import { businessDayOf } from './business-date.mjs';
import { newId, nowIso } from './db.mjs';

/* HSF's public number and site, as the website gives them (highschoolfirewood.com: 404-698-1463). Customer-facing only. */
export const HSF_PUBLIC_PHONE = '(404) 698-1463';
export const HSF_WEBSITE = 'highschoolfirewood.com';

export const REFERRAL_ASK_SENT = 'REFERRAL_ASK_SENT';
export const REFERRAL_LEAD = 'REFERRAL_LEAD';
export const LEAD_OPEN = 'OPEN', LEAD_TEXTED = 'TEXTED', LEAD_SKIPPED = 'SKIPPED';

/* STEP 3, ONE WEEK LATER (followup-seq-2), Lyle's words (2026-10-21) in ONE string so an edit is one line. {name} is the
   usual greeting; {sender} is the sender's first name (Bray when Bray sends). With nobody signed in as a person the
   opening is "this is High School Firewood." rather than a guessed name. */
/* LINKS LAST, LINES APART (links-last-1, owner 2026-10-31): a blank line between lines so Messages keeps the spacing,
   and our info at the bottom with the website alone on the very last line, never mid-sentence. */
export const SHARE_ASK_TEXT = "Hi {name}, it's {sender} with High School Firewood. Hope you've been enjoying your firewood " +
  "this past week!\n\nIf you have a friend or neighbor who could use some, we'd be grateful if you passed along our info. " +
  'A quick post in your neighborhood Nextdoor or Facebook group helps a lot too.\n\nThanks for supporting our students!' +
  '\n\n' + HSF_PUBLIC_PHONE + '\n\n' + HSF_WEBSITE;
export function shareAskText(order, actor = null) {
  const who = salutationOrNull(order && order.customer_name, { title: order && order.title });
  if (!who) return null;
  const sender = customerFacingSenderName(actor);
  const text = SHARE_ASK_TEXT.replace('{name}', who);
  return sender ? text.replace('{sender}', sender)
    : text.replace("it's {sender} with High School Firewood.", 'this is High School Firewood.');
}

/* A friend's first name, from what Lyle typed ("Sarah Jones" -> "Sarah"). */
const firstOf = (name) => {
  const w = String(name || '').trim().split(/\s+/)[0] || '';
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
};

/* "Hi Sarah, this is <sender> with High School Firewood. Nancy Fields thought you might be interested in firewood. ..."
   The owner's opening, finished plainly: who we are and how to order, no discount, nothing about a driver. */
export function leadText({ leadName, referrerName, actor = null }) {
  const first = firstOf(leadName);
  const ref = String(referrerName || '').trim();
  return 'Hi' + (first ? ' ' + first : '') + ', ' + senderPhrase(actor) + ' ' +
    (ref || 'One of our customers') + ' thought you might be interested in firewood.\n\nWe are a local high school crew ' +
    'that delivers and stacks firewood. Call or text ' + HSF_PUBLIC_PHONE + ', or order online:\n\n' + HSF_WEBSITE;
}

/* THE DRIVER'S ASK AT THE DOOR, from the stop's NOTE events (payload already parsed), newest last. */
export function doorAskRead(notes) {
  let out = null;
  for (const n of Array.isArray(notes) ? notes : []) {
    const p = (n && n.payload) || {};
    if (String(p.kind || '').toUpperCase() !== 'REFERRAL_ASK') continue;
    const answer = String(p.answer || '').toUpperCase() === 'YES' ? 'YES' : 'NO';
    out = { answer, sent: !!p.sent, asked: p.asked !== false, at: p.at || n.at || null };
  }
  return out;
}
export function doorAskWords(door) {
  if (!door) return null;
  if (!door.asked) return door.sent ? 'The driver texted our information (nobody was home).' : null;
  return 'Asked at the door: said ' + (door.answer === 'YES' ? 'yes' : 'no') + '.';
}

/* WAS THIS CUSTOMER ASKED THIS SEASON? Any REFERRAL_ASK_SENT on any order with the same phone, in the season of `today`. */
export async function askedThisSeason(db, { phones = [], today }) {
  const keys = [...new Set(phones.map(phoneKey).filter(Boolean))];
  const out = new Map();
  if (!keys.length) return out;
  const season = seasonOf(today);
  const { results = [] } = await db.prepare(
    `SELECT o.phone, c.occurred_at, c.order_id FROM communication_events c JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.status = 'SENT'`).bind(REFERRAL_ASK_SENT).all().catch(() => ({ results: [] }));
  for (const r of results) {
    const k = phoneKey(r.phone);
    const day = businessDayOf(r.occurred_at);
    if (k && keys.includes(k) && day && seasonOf(day) === season && !out.has(k)) out.set(k, { at: r.occurred_at, order_id: r.order_id });
  }
  return out;
}

/* THE LEADS ON SOME ORDERS (any status), for the card. */
export async function leadsOn(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const { results = [] } = await db.prepare(
    `SELECT id, order_id, body_text, status, actor_id, occurred_at FROM communication_events
      WHERE type = ? AND order_id IN (${ids.map(() => '?').join(',')}) ORDER BY occurred_at`).bind(REFERRAL_LEAD, ...ids).all()
    .catch(() => ({ results: [] }));
  return results.map(leadRow);
}
function leadRow(r) {
  let b = {};
  try { b = JSON.parse(r.body_text || '{}') || {}; } catch { b = {}; }
  return { id: r.id, order_id: r.order_id, name: b.name || '', phone: b.phone || '', phone_key: b.phone_key || phoneKey(b.phone),
    status: r.status, added_by: r.actor_id || null, added_at: r.occurred_at,
    texted_at: b.texted_at || null, texted_by: b.texted_by || null, text: b.text || null,
    /* review-ref-1: a lead the driver heard at the door says so, and which driver. */
    via: b.via || null, via_driver_id: b.via_driver_id || null };
}

/* "They gave us names": record each as a lead on the referring order. Returns { added, already, refused }. */
export async function addLeads(db, { orderId, leads = [], actorId = null }) {
  const clean = [], refused = [];
  for (const l of Array.isArray(leads) ? leads : []) {
    const name = String((l && l.name) || '').trim().slice(0, 80);
    const phone = String((l && l.phone) || '').trim().slice(0, 40);
    const key = phoneKey(phone);
    if (!name || !key) { refused.push({ name, phone, why: !name ? 'A name is needed' : 'A 10-digit phone number is needed' }); continue; }
    clean.push({ name, phone, key });
  }
  const have = new Set((await leadsOn(db, [orderId])).map((x) => x.phone_key));
  const ts = nowIso();
  const stmts = [], added = [], already = [];
  for (const l of clean) {
    if (have.has(l.key)) { already.push(l.name); continue; }
    have.add(l.key);
    const id = newId('lead');
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
       VALUES (?, ?, ?, 'NONE', ?, 'OPERATOR', ?, ?, ?, ?, ?)`).bind(id, orderId, REFERRAL_LEAD,
      JSON.stringify({ name: l.name, phone: l.phone, phone_key: l.key }), actorId, LEAD_OPEN, ts, ts, 'rl:' + orderId + ':' + l.key));
    added.push({ id, name: l.name, phone: l.phone });
  }
  if (stmts.length) await db.batch(stmts);
  return { added, already, refused };
}

/* A FRIEND NAMED AT THE DOOR (review-ref-1, 2026-11-13). The driver's REFERRAL_ASK note can carry the friend's name and
   number (`who`, `friend_phone`). A yes with a name and a 10-digit number is the same lead Lyle would type ("They gave us
   names"): a REFERRAL_LEAD on the referring customer's order, OPEN, with the same idempotency key, so Lyle typing it
   again, or the phone replaying the note, adds nothing. The body also says which driver heard it (`via_driver_id`), so
   the lead stays tied to the customer who sent it AND the driver who asked. Returns a prepared statement for the
   event's own batch, or null when the note is not a lead. Nothing is texted. */
export function doorLeadStatement(db, { orderId, payload, driverId = null, ts = nowIso() }) {
  const p = payload || {};
  if (!orderId || String(p.kind || '').toUpperCase() !== 'REFERRAL_ASK' || String(p.answer || '').toUpperCase() !== 'YES') return null;
  const name = String(p.who || '').trim().slice(0, 80);
  const phone = String(p.friend_phone || '').trim().slice(0, 40);
  const key = phoneKey(phone);
  if (!name || !key) return null;
  return db.prepare(
    `INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at, idempotency_key)
     VALUES (?, ?, ?, 'NONE', ?, 'DRIVER', ?, ?, ?, ?, ?)`).bind(newId('lead'), orderId, REFERRAL_LEAD,
    JSON.stringify({ name, phone, phone_key: key, via: 'DOOR', via_driver_id: driverId || null }), driverId, LEAD_OPEN, ts, ts,
    'rl:' + orderId + ':' + key);
}

/* THE OPEN LEADS, each with who referred them and the first text drafted for whoever is looking. */
export async function openLeads(db, { actor = null } = {}) {
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.order_id, c.body_text, c.status, c.actor_id, c.occurred_at, o.customer_name, o.title,
            (SELECT d.display_name FROM drivers d WHERE d.id = CASE WHEN json_valid(c.body_text) THEN json_extract(c.body_text, '$.via_driver_id') END) AS via_driver_name
       FROM communication_events c JOIN orders o ON o.id = c.order_id
      WHERE c.type = ? AND c.status = ? AND o.archived_at IS NULL
        AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
      ORDER BY c.occurred_at`).bind(REFERRAL_LEAD, LEAD_OPEN).all().catch(() => ({ results: [] }));
  return results.map((r) => {
    const l = leadRow(r);
    const referrer = String(r.customer_name || '').trim();
    const heard = String(r.via_driver_name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0] || null;
    return { ...l, referred_by: referrer || null, referred_by_order_id: r.order_id,
      heard_by: l.via === 'DOOR' ? heard : null,
      draft: leadText({ leadName: l.name, referrerName: referrer, actor }) };
  });
}

/* I SENT IT / SKIP on a lead: the lead closes, for Lyle and Bray both, with the words and who sent them kept on it. */
export async function closeLead(db, { leadId, action, bodyText = null, actorId = null }) {
  const row = await db.prepare(`SELECT id, order_id, status, body_text, actor_id FROM communication_events WHERE id = ? AND type = ?`)
    .bind(leadId, REFERRAL_LEAD).first();
  if (!row) return { ok: false, why: 'No such lead' };
  const was = leadRow(row);
  if (row.status !== LEAD_OPEN) return { ok: true, already: true, status: row.status, by: was.texted_by || null };
  const ts = nowIso();
  const sent = action === 'SENT';
  let b = {};
  try { b = JSON.parse(row.body_text || '{}') || {}; } catch { b = {}; }
  const next = JSON.stringify(sent ? { ...b, text: bodyText || null, texted_at: ts, texted_by: actorId }
                                   : { ...b, skipped_at: ts, skipped_by: actorId });
  const res = await db.prepare(`UPDATE communication_events SET status = ?, body_text = ? WHERE id = ? AND status = ?`)
    .bind(sent ? LEAD_TEXTED : LEAD_SKIPPED, next, leadId, LEAD_OPEN).run();
  if (!(res && res.meta && res.meta.changes)) {
    const now = await db.prepare(`SELECT status FROM communication_events WHERE id = ?`).bind(leadId).first().catch(() => null);
    return { ok: true, already: true, status: now ? now.status : null };
  }
  return { ok: true, status: sent ? LEAD_TEXTED : LEAD_SKIPPED };
}
