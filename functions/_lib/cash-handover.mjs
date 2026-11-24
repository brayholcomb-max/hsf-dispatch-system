/* "SILAS HANDED ME $300" (day close-out, owner 2026-10-12).
 *
 * The owner paid his drivers out of a chat, and the first thing he needed was how much cash had come back. A driver collects
 * cash at the door, keeps any cash tip, and hands the rest to Lyle. Lyle says so with ONE tap on TODAY when the driver is
 * back ("Silas is back: cash he handed you? $300  CONFIRM / DIFFERENT AMOUNT"), or Bray types it on the close-out.
 *
 *   expected   what the driver collected in cash or check at the door, for HSF (the price part; tips are his and never in it).
 *              Read from moneyByDriver's priced stops, the same rows the close-out's Customers step lists.
 *   handed     the number a person said (driver_cash_handovers, one live row per driver and day; a DIFFERENT AMOUNT supersedes
 *              it and the old row is kept). With no row, the cash already counted in delivery by delivery on MONEY (custody
 *              RECEIVED) counts as handed, so the two doors never disagree.
 *   mismatch   handed is not expected: shown plainly, it holds the close until the numbers agree.
 *
 * WHEN THE NUMBERS AGREE, THE LEDGER FOLLOWS. Each delivery's cash is counted in through countInThePayment (the one writer the
 * I HAVE IT button on MONEY already used: recordPaymentTruth moves the driver's custody row to the house and verifies the payment),
 * so "cash with a driver" on MONEY and "cash with Lyle" here are one fact. A handover that is not the expected amount records
 * what was said and moves nothing in the ledger: HSF does not guess which delivery's cash is missing.
 */
import { moneyByDriver } from './money-by-driver.mjs';
import { recordPaymentTruth } from './money-truth.mjs';
import { newId, nowIso, audit } from './db.mjs';
import { addDays, businessToday } from './business-date.mjs';
import { countInSplitCash } from './split-pay.mjs';

const PHYSICAL = new Set(['CASH', 'CHECK']);

/* THE PAYMENT BEHIND CASH IN HAND, COUNTED IN ONCE (DP1). Through recordPaymentTruth, the one writer
   the typed confirmation uses, so the ledger line, the payment row, its obligation and any open
   problem all move together, and saying it again changes nothing. Only a payment that is cash or a
   check, and not already received, is touched; only a counted figure is used. (Moved here from the back-office
   endpoint so the close-out and I HAVE IT share one copy.) */
export async function countInThePayment(db, { stopId, orderId, paidCents, counted, who, method = null }) {
  if (!stopId || !orderId) return { verified: false, reason: 'NOT_A_DELIVERY' };
  const pay = await db.prepare(
    `SELECT method, custody_state FROM payment_status WHERE route_stop_id = ?`).bind(stopId).first().catch(() => null);
  const m = String(method || (pay && pay.method) || '').toUpperCase();
  /* split-pay-1: a delivery paid two ways counts in only its cash (or check) part; its Venmo or Zelle part is checked
     on its own. */
  if (pay && String(pay.method || '').toUpperCase() === 'SPLIT') {
    if (!counted || !(Number(paidCents) > 0)) return { verified: false, reason: 'AMOUNT_NEEDED' };
    const r = await countInSplitCash(db, { stopId, countedCents: Math.round(Number(paidCents)), who });
    if (!r.ok) return { verified: false, reason: r.code };
    return { verified: true, already: !!r.already, split: true, all_in: !!r.all_in,
      status: (r.ledger && r.ledger.status) || null, received_cents: (r.ledger && r.ledger.received_cents) ?? null };
  }
  if (!pay || !['CASH', 'CHECK'].includes(m)) return { verified: false, reason: 'NOT_CASH' };
  if (pay.custody_state === 'RECEIVED') return { verified: true, already: true };
  if (!counted || !(Number(paidCents) > 0)) return { verified: false, reason: 'AMOUNT_NEEDED' };
  const r = await recordPaymentTruth(db, { orderId, paidCents: Math.round(Number(paidCents)), method: m,
    source: m === 'CHECK' ? 'CHECK_IN_HAND' : 'CASH_COUNTED', actor: who,
    reason: 'I HAVE IT: the cash was handed over at the amount the driver reported.' });
  if (!r.ok) return { verified: false, reason: r.code };
  if (r.changed === false) {
    /* The ledger line already said so; the payment row is brought into line with it, once. */
    await db.prepare(
      `UPDATE payment_status SET custody_state = 'RECEIVED', custody_updated_at = ?, reconciliation_status = 'RECONCILED',
              updated_at = ?, verified_by = COALESCE(verified_by, ?), verified_at = COALESCE(verified_at, ?)
        WHERE route_stop_id = ? AND COALESCE(custody_state, '') <> 'RECEIVED'`
    ).bind(nowIso(), nowIso(), who, nowIso(), stopId).run();
  }
  return { verified: true, status: r.status || null, received_cents: r.received_cents ?? null,
    outstanding_cents: r.outstanding_cents ?? null, changed: r.changed !== false };
}

/* One driver's cash, from his priced stops (moneyByDriver's card). */
export function cashFacts(card) {
  /* split-pay-1: a delivery paid two ways is in his cash for its cash (or check) part only, and that part is what is
     counted in. Every other stop reads exactly as before. */
  const all = ((card && card.stops) || []).map((s) => String(s.method || '').toUpperCase() === 'SPLIT'
    ? { ...s, collected_cents: Number(s.physical_cents || 0), custody_state: s.physical_received ? 'RECEIVED' : null, split: true }
    : s);
  const stops = all.filter((s) => (s.split ? Number(s.collected_cents) > 0 : PHYSICAL.has(String(s.method || '').toUpperCase())) && !s.written_off);
  const collected = stops.reduce((n, s) => n + Number(s.collected_cents || 0), 0);
  const received = stops.filter((s) => String(s.custody_state || '') === 'RECEIVED').reduce((n, s) => n + Number(s.collected_cents || 0), 0);
  return {
    stops,
    collected_cents: collected,
    unknown_deliveries: stops.filter((s) => s.reported_cents === null && Number(s.collected_cents || 0) === 0).length,
    received_cents: received,
    to_count: stops.filter((s) => String(s.custody_state || '') !== 'RECEIVED' && Number(s.collected_cents || 0) > 0)
  };
}

export async function liveHandovers(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT * FROM driver_cash_handovers WHERE delivery_date = ? AND status = 'RECORDED'`).bind(date).all().catch(() => ({ results: [] }));
  return new Map(results.map((r) => [r.driver_id, r]));
}

/* Say what a driver handed over. `amountCents` null means "the expected amount" (the CONFIRM tap). Idempotent by write_key and by
   amount: saying the same number again changes nothing. */
export async function recordHandover(db, { date, driverId, amountCents = null, by = 'operator', source = 'BRAY_ENTRY', writeKey = null,
                                           byDriver = null, note = null } = {}) {
  const ts = nowIso();
  const given = amountCents !== null && amountCents !== undefined && amountCents !== '';
  const cents = given ? Math.round(Number(amountCents)) : null;
  if (given && (!Number.isFinite(cents) || cents < 0)) return { ok: false, code: 'BAD_AMOUNT', message: 'How much did he hand over? Type it like 300 or 295.50.' };
  const key = writeKey ? String(writeKey).slice(0, 80) : null;
  if (key) {
    const prior = await db.prepare(`SELECT * FROM driver_cash_handovers WHERE write_key = ?`).bind(key).first().catch(() => null);
    if (prior) return { ok: true, replay: true, already: true, handover: prior };
  }
  const mbd = byDriver || await moneyByDriver(db, date);
  const card = (mbd.drivers || []).find((d) => String(d.driver_id) === String(driverId));
  if (!card) return { ok: false, code: 'NO_SUCH_DRIVER_DAY', message: 'That driver has no deliveries on that day.' };
  const facts = cashFacts(card);
  const expected = facts.collected_cents;
  const amount = given ? cents : expected;
  if (!given && expected <= 0) return { ok: false, code: 'NOTHING_TO_CONFIRM', message: 'No cash amount is recorded for him. Type what he handed you.' };
  const live = await db.prepare(
    `SELECT * FROM driver_cash_handovers WHERE delivery_date = ? AND driver_id = ? AND status = 'RECORDED'`).bind(date, driverId).first();
  let row = live;
  if (!live || Number(live.amount_cents) !== amount) {
    const id = newId('hov');
    const stmts = [];
    if (live) stmts.push(db.prepare(`UPDATE driver_cash_handovers SET status = 'SUPERSEDED' WHERE id = ? AND status = 'RECORDED'`).bind(live.id));
    stmts.push(db.prepare(
      `INSERT INTO driver_cash_handovers (id, delivery_date, driver_id, amount_cents, expected_cents, source, entered_by, note, write_key,
                                          status, supersedes_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RECORDED', ?, ?)`
    ).bind(id, date, driverId, amount, expected, source === 'LYLE_TAP' ? 'LYLE_TAP' : 'BRAY_ENTRY', by, note, key, live ? live.id : null, ts));
    await db.batch(stmts);
    row = { id, delivery_date: date, driver_id: driverId, amount_cents: amount, expected_cents: expected };
    await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'CASH_HANDOVER_RECORDED', entityType: 'driver', entityId: driverId,
      before: live ? { amount_cents: Number(live.amount_cents) } : null,
      after: { delivery_date: date, amount_cents: amount, expected_cents: expected, source } }).catch(() => null);
  }
  /* THE LEDGER FOLLOWS ONLY WHEN THE NUMBERS AGREE. */
  const counted = [];
  if (amount === expected && expected > 0) {
    for (const s of facts.to_count) {
      const c = await countInThePayment(db, { stopId: s.route_stop_id, orderId: s.order_id, paidCents: s.collected_cents, counted: true, who: by, method: s.method });
      counted.push({ route_stop_id: s.route_stop_id, verified: !!c.verified, reason: c.reason || null });
    }
  }
  return { ok: true, handover: row, amount_cents: amount, expected_cents: expected, matches: amount === expected,
    short_cents: Math.max(0, expected - amount), over_cents: Math.max(0, amount - expected), counted };
}

/* THE CARDS ON LYLE'S TODAY: a driver whose day has ended and whose cash nobody has confirmed. */
export async function pendingHandovers(db, { today = businessToday(), lookbackDays = 7 } = {}) {
  const from = addDays(today, -lookbackDays);
  const { results: cand = [] } = await db.prepare(
    `SELECT r.route_date AS date, r.driver_id, d.display_name AS driver_name, MAX(c.closed_at) AS closed_at
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
       JOIN route_day_close c ON c.route_id = r.id
       JOIN route_stops s ON s.route_id = r.id AND s.status = 'COMPLETE'
       JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.route_date >= ? AND r.route_date <= ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND r.practice_session_id IS NULL
        AND ((UPPER(COALESCE(p.method, '')) IN ('CASH', 'CHECK') AND COALESCE(p.custody_state, '') <> 'RECEIVED')
             /* split-pay-1: a split whose cash part is still with him */
             OR (UPPER(COALESCE(p.method, '')) = 'SPLIT' AND COALESCE(p.custody_state, '') NOT IN ('RECEIVED', 'N/A')))
        AND NOT EXISTS (SELECT 1 FROM driver_cash_handovers h WHERE h.delivery_date = r.route_date AND h.driver_id = r.driver_id AND h.status = 'RECORDED')
        AND NOT EXISTS (SELECT 1 FROM day_closeouts k WHERE k.delivery_date = r.route_date)
      GROUP BY r.route_date, r.driver_id
      ORDER BY r.route_date DESC, d.display_name`).bind(from, today).all().catch(() => ({ results: [] }));
  if (!cand.length) return [];
  const out = [];
  const byDate = new Map();
  for (const c of cand) {
    if (!byDate.has(c.date)) byDate.set(c.date, await moneyByDriver(db, c.date).catch(() => null));
    const mbd = byDate.get(c.date);
    const card = mbd && (mbd.drivers || []).find((x) => String(x.driver_id) === String(c.driver_id));
    const f = card ? cashFacts(card) : null;
    const owed = f ? f.to_count.reduce((n, s) => n + Number(s.collected_cents || 0), 0) : 0;
    if (owed > 0) out.push({ date: c.date, driver_id: c.driver_id, driver_name: c.driver_name, expected_cents: f.collected_cents - f.received_cents, closed_at: c.closed_at });
  }
  return out;
}
