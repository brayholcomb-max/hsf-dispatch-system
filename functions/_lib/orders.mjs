/* Order intake: raw row in, canonical order out.

   This module is the ONLY place that creates `orders` rows, so the duplicate
   rules live in exactly one place. The operator endpoint calls it; a future
   website/Sheet importer will call the same function with a different
   source_type. */

import { newId, nowIso, audit, centsFromDollarString, auditStatement } from './db.mjs';
import { classifyIncoming, canonicalKeyFor, rawFingerprint, daysBetween, SAME_SUBMISSION_MINUTES, MERGE_WINDOW_DAYS,
         CLOSED_ORDER_STATUSES } from './canonical.mjs';
import { itemsSummary, isFillMySpace, readItems, itemsFingerprint } from './order-items.mjs';
import { intakeCheckStatements } from './obligations.mjs';
import { getActiveStandards, priceStop, normalizeWoodType } from './standards.mjs';
import { woodContext } from './wood-type.mjs';
import { validateDeliveryWindow } from './delivery-window.mjs';
import { commitmentInterval } from './commitments.mjs';
import { storableTitle } from './customer-name.mjs';
import { carriedTitle } from './title-carryover.mjs';

/* THE DELIVERY WINDOW ON A PAYLOAD, CHECKED ONCE (5.0H.58, Phase 2).

   Both `time_commitment` — the field the planner reads — and `time_window`
   carry the same clock sentence since 5.0H.57A, so both are checked. A
   contradiction in either is a refusal rather than a value that gets stored
   and then silently dropped by the parser downstream. */
export function windowVerdictFor(p) {
  const opts = { items: p.items, package: p.package, service: p.service };
  for (const field of ['time_commitment', 'time_window']) {
    const raw = p[field];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const v = validateDeliveryWindow(raw, opts);
    if (!v.ok) return { ...v, on: field };
  }
  return null;
}

/* Candidate window for duplicate comparison.
   Deliberately fetched and filtered in JS rather than matched in SQL: HSF does
   dozens of orders a week, not millions, and normalization (phone/address/
   surname) then has ONE implementation — canonical.mjs — instead of a second,
   drifting copy expressed as SQL. If volume ever makes this expensive, add
   normalized columns + indexes and keep canonical.mjs as the writer. */
const CANDIDATE_WINDOW_DAYS = 60;

function fieldsFromPayload(p) {
  const amountCents = (p.amount_due_cents !== undefined && p.amount_due_cents !== null && p.amount_due_cents !== '')
    ? Math.round(Number(p.amount_due_cents))
    : centsFromDollarString(p.amount_due);
  return {
    customer_name: String(p.customer_name || '').trim(),
    phone: p.phone ? String(p.phone).trim() : null,
    email: p.email ? String(p.email).trim() : null,
    address: p.address ? String(p.address).trim() : null,
    package: p.package ? String(p.package).toUpperCase().trim() : null,
    service: p.service ? String(p.service).toUpperCase().trim() : null,
    amount_due_cents: (amountCents === null || isNaN(amountCents)) ? null : amountCents,
    expected_home: p.expected_home ? String(p.expected_home).toUpperCase().trim() : 'UNKNOWN',
    review_status: p.review_status ? String(p.review_status).toUpperCase().trim() : 'ASK',
    placement_access: p.placement_access || null,
    time_window: p.time_window ? String(p.time_window).toUpperCase().trim() : null,
    time_commitment: p.time_commitment || null,
    notes: p.notes || null,
    /* 5.0C first-class fields. */
    custom_pieces: (p.custom_pieces === undefined || p.custom_pieces === null || p.custom_pieces === '')
      ? null : Math.round(Number(p.custom_pieces)),
    /* Mr., Ms. or nothing (owner rule 2026-10-06); anything else is not a title HSF stores. */
    title: storableTitle(p.title).value,
    requested_date: p.requested_date || null,
    planned_date: p.planned_date || null,
    payment_preference: p.payment_preference ? String(p.payment_preference).toUpperCase().trim() : null,
    burn_by_context: p.burn_by_context || null,
    amount_override_cents: (p.amount_override_cents === undefined || p.amount_override_cents === null || p.amount_override_cents === '')
      ? null : Math.round(Number(p.amount_override_cents)),
    amount_override_reason: p.amount_override_reason || null,
    source_timestamp: p.source_timestamp || null,
    /* What the customer was actually shown, and by whom. Evidence about the
       past, not an instruction about the price — see migration 0037. */
    quoted_amount_cents: (p.quoted_amount_cents === undefined || p.quoted_amount_cents === null ||
                          p.quoted_amount_cents === '')
      ? null : Math.round(Number(p.quoted_amount_cents)),
    quoted_amount_source: p.quoted_amount_source || null,
    /* wood-type-1: NORMAL | MEXICAN when the order says; NULL = the day's wood (the usual case). */
    wood_type: normalizeWoodType(p.wood_type)
  };
}

/* The packages an order row may name. MIXED is the projection the item write path stores for several lines. */
export const KNOWN_PACKAGES = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM', 'MIXED'];

/* "Sat 10/24" for a card. Local so this module does not reach into the message modules. */
function shortDay(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return String(iso || '');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' ' + Number(m[2]) + '/' + Number(m[3]);
}

/* WHAT A MERGED ROW BRINGS THAT THE ORDER DOES NOT ALREADY SAY (intake-hardening-1, 2026-10-17).

   A merge used to be COALESCE and nothing else: it filled blanks and dropped the rest. Right for the website's
   twin rows, which say the same thing twice. Wrong for a customer who comes back inside the merge window with a
   new date, a bigger order or a fill-my-space note: all of it vanished, and nothing on any screen said a second
   order had arrived (real case 10/17: a re-order's fill-my-space notes were lost).

   Now, for the order the row is attaching to:
     - THE NOTES are kept: a note the order does not already contain is APPENDED (twin or not), never dropped.
     - A CONFLICT is said to Lyle every time (a different date, different package lines, a different promised time).
       Nothing is changed: the order may already be confirmed or on a route, and which one is right is the
       customer's answer, not intake's guess.
     - WHAT A LATER ORDER FILLED IN (a date or package lines the order lacked, a new note) is said to Lyle too,
       unless the row is the same submission (SAME_SUBMISSION_MINUTES of a row already on the order), where filling
       blanks quietly is exactly the twin behaviour this file has always had.
   Returns { append, lines, twin } or null. `lines` become the ORDER_INTAKE_CHECK card. */
async function mergeNews(db, orderId, fields, { items = null, at = null } = {}) {
  const o = await db.prepare(
    `SELECT id, notes, requested_date, planned_date, time_commitment, created_at FROM orders WHERE id = ?`
  ).bind(orderId).first().catch(() => null);
  if (!o) return null;
  const { results: raws = [] } = await db.prepare(
    `SELECT source_timestamp FROM raw_order_sources WHERE canonical_order_id = ?`
  ).bind(orderId).all().catch(() => ({ results: [] }));
  const near = (iso) => daysBetween(iso, at) * 1440 <= SAME_SUBMISSION_MINUTES;
  const twin = near(o.created_at) || raws.some((r) => near(r.source_timestamp));

  const flat = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const said = String(fields.notes || '').trim();
  const newNote = !!said && !flat(o.notes).includes(flat(said));
  const append = newNote && flat(o.notes) ? said : null;

  const conflicts = [], filled = [];
  const dayNow = o.planned_date || o.requested_date || null;
  if (fields.requested_date && dayNow && fields.requested_date !== dayNow) {
    conflicts.push('It asks for ' + shortDay(fields.requested_date) + '; the order is set for ' + shortDay(dayNow) +
      ' (not changed). Ask which day they want.');
  } else if (fields.requested_date && !dayNow) {
    filled.push('Its day, ' + shortDay(fields.requested_date) + ', came from this later order.');
  }
  if (Array.isArray(items) && items.length) {
    const onFile = await readItems(db, orderId).catch(() => []);
    if (onFile.length && itemsFingerprint(onFile) !== itemsFingerprint(items)) {
      conflicts.push('It asks for ' + itemsSummary(items) + '; the order has ' + itemsSummary(onFile) +
        ' (not changed). Ask whether this changes the order or is a second delivery.');
    } else if (!onFile.length) {
      filled.push('Its packages (' + itemsSummary(items) + ') came from this later order.');
    }
  }
  if (fields.time_commitment && String(o.time_commitment || '').trim() && fields.time_commitment !== o.time_commitment) {
    conflicts.push('It asks for ' + fields.time_commitment + '; the order says ' + o.time_commitment + ' (not changed).');
  }
  if (newNote) filled.push('Its note, added to the order: "' + said + '"');

  const lines = conflicts.concat(twin ? [] : filled);
  if (lines.length) {
    lines.unshift(twin
      ? 'A second row for this same order does not match it.'
      : 'The same customer ordered again within ' + MERGE_WINDOW_DAYS + ' days, and it was folded into this order.');
  }
  return { append, lines, twin };
}

export function validateOrderPayload(p) {
  if (!p || typeof p !== 'object') return 'Body must be a JSON object';
  if (!String(p.customer_name || '').trim()) return 'customer_name is required';

  /* 5.0G — a real order can arrive before the details do.

     A phone or address is how duplicates are detected, so the website feed
     still requires one. But a phone call genuinely produces "Wayne wants two
     Juniors, $590, Saturday" before anyone has an address, and the alternatives
     were both bad: refuse to record a real job, or invent an address to satisfy
     a validator. So an operator typing it in by hand may say explicitly that
     the contact details are still to come. The order is flagged for review, and
     duplicate detection for it is weaker until someone fills them in. */
  const manual = ['MANUAL', 'PHONE', 'TEXT'].indexOf(String(p.source_type || '').toUpperCase()) !== -1;
  const acknowledged = p.contact_details_pending === true;
  if (!String(p.phone || '').trim() && !String(p.address || '').trim()) {
    if (manual && acknowledged) return null;
    return 'A phone or an address is required — one of them is how duplicates are detected';
  }
  return null;
}

/* A SERVICE NOBODY STATED (2026-10-16, migration 0104): the order's STACKED is the intake default and no Operator
   has changed the service since (order_changes records every Operator service change). Read on `orders`. */
const UNSTATED_SERVICE_SQL = `(orders.service_defaulted = 1 AND NOT EXISTS (
  SELECT 1 FROM order_changes c WHERE c.order_id = orders.id AND c.field = 'service'))`;

/* A CANDIDATE'S PACKAGE LINES, for the comparison (intake-dup-1, 2026-10-29). A mixed order's `package` is the
   projection MIXED, which no incoming row ever says, so the classifier is given the lines themselves
   (canonical.mjs lineSet). One read for the whole candidate list; an order without lines keeps `items` unset
   and compares by package, as before. */
async function attachLines(db, rows) {
  const ids = rows.map((r) => r.id).filter(Boolean);
  if (!ids.length) return rows;
  const byOrder = new Map();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const { results = [] } = await db.prepare(
      `SELECT order_id, package, quantity, custom_pieces FROM order_items
        WHERE order_id IN (${chunk.map(() => '?').join(', ')}) ORDER BY order_id, seq`
    ).bind(...chunk).all();
    for (const it of results) {
      if (!byOrder.has(it.order_id)) byOrder.set(it.order_id, []);
      byOrder.get(it.order_id).push(it);
    }
  }
  for (const r of rows) if (byOrder.has(r.id)) r.items = byOrder.get(r.id);
  return rows;
}

/* The canonical-order INSERT as a statement, so it can join the import batch. */
function orderInsertStatement(db, id, key, fields, ts) {
  return db.prepare(
    `INSERT INTO orders
       (id, canonical_key, customer_name, title, phone, email, address, package, service, service_defaulted,
        custom_pieces, amount_due_cents, amount_override_cents, amount_override_reason,
        expected_home, review_status, placement_access, time_window, time_commitment,
        notes, requested_date, planned_date, payment_preference, burn_by_context,
        quoted_amount_cents, quoted_amount_source, wood_type,
        order_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?)`
  ).bind(
    id, key, fields.customer_name, fields.title, fields.phone, fields.email, fields.address,
    fields.package, fields.service, fields.service_defaulted ? 1 : 0, fields.custom_pieces,
    fields.amount_due_cents, fields.amount_override_cents, fields.amount_override_reason,
    fields.expected_home, fields.review_status, fields.placement_access, fields.time_window,
    fields.time_commitment, fields.notes, fields.requested_date, fields.planned_date,
    fields.payment_preference, fields.burn_by_context,
    fields.quoted_amount_cents, fields.quoted_amount_source, fields.wood_type || null, ts, ts);
}

/* `insertOrder()` used to live here: a standalone writer that inserted a
   canonical order on its own, with no raw source row, no audit and no package
   lines. 5.0H.10 replaced it with the batch above but LEFT IT IN THE FILE —
   dead, and one careless import away from recreating exactly the partial-order
   state that pass was written to eliminate. A bypass that nothing calls is
   still a bypass, so it is gone. `orderInsertStatement()` above is the only way
   an `orders` row is created, and it is only ever reachable inside the import
   batch. */

/* The one entry point. Returns a decision object describing what happened. */
/* `opts` (intake-hardening-1):
     items   the incoming row's normalized package lines, when the caller has them (the bridge does), so a merge
             can say that a later order asked for different lines
     checks  sentences the caller wants Lyle to read about this row (the old form's add-on request); they go on
             the order's ORDER_INTAKE_CHECK card in this import's own batch
     checkSummary  'phone' when the only check is a phone that did not come through (phone-plain-text-1), so the
             card's title says that instead of "asked for something HSF did not add" */
export async function importRawOrder(db, payload, actor = { type: 'OPERATOR', id: null },
                                     buildExtraStatements = null, opts = {}) {
  const fields = fieldsFromPayload(payload);

  /* A PACKAGE NOBODY SELLS IS NOT A PACKAGE (intake-hardening-1, 2026-10-17).
     "TWO JUNIORS PLEASE" was stored as the package: no price, no NO PACKAGE card (the column was not blank), and
     the planner sized it as half a Junior. The words go to the notes, where Lyle reads them, and the package is
     left blank so the order arrives asking (no-package.mjs). The bridge already does this for the sheets
     (mapRow); this is the same rule for every other door. */
  if (fields.package && KNOWN_PACKAGES.indexOf(fields.package) === -1) {
    const carried = 'Package as written: "' + String(payload.package).trim() + '" (not a package name, so nothing was priced).';
    fields.notes = fields.notes ? fields.notes + ' \u00b7 ' + carried : carried;
    fields.package = null;
  }

  /* THE WINDOW IS SETTLED BEFORE ANYTHING IS WRITTEN (5.0H.58, Phase 2).

     A window this validator accepts is stored in the one shape parseCommitment
     reads exactly as written — so "1-9pm" from a sheet becomes "1:00pm-9:00pm"
     and the planner honours it, rather than the planner and the card reading
     the same cell two different ways. One it refuses is not stored at all; see
     the review flag below. */
  const windowRefusedFor = windowVerdictFor({
    time_commitment: fields.time_commitment, time_window: fields.time_window,
    items: payload.items, package: fields.package, service: fields.service
  });
  if (windowRefusedFor) {
    const words = String(windowRefusedFor.text || '').trim();
    fields.time_commitment = null;
    fields.time_window = null;
    const carried = 'Customer\'s delivery time as it arrived: "' + words + '" (needs checking).';
    fields.notes = fields.notes ? fields.notes + ' · ' + carried : carried;
  } else {
    for (const f of ['time_commitment', 'time_window']) {
      if (fields[f] === null || fields[f] === undefined || String(fields[f]).trim() === '') continue;
      const v = validateDeliveryWindow(fields[f],
        { items: payload.items, package: fields.package, service: fields.service });
      if (v.ok && v.canonical) fields[f] = v.canonical;
    }
    /* A CLOCK WINDOW THE CUSTOMER CHOSE IS A PROMISE (Saturday hotfix, 2026-09-16).
       The website's "Time Window" arrives as `time_window`, which the planner scores softly;
       only `time_commitment` is kept. The Operator's own order form copies one into the other
       on every save ("a time typed here is a promise"), so orders Lyle had opened were planned
       inside the customer's hours and orders he had not were planned at any time — a 1:00–6:00
       customer sat at 12:13 with nothing saying so. The same rule now applies at the door, and
       only to a real clock window: MORNING, AFTERNOON and other preferences parse to nothing and
       stay preferences. */
    if (!String(fields.time_commitment || '').trim() && String(fields.time_window || '').trim()) {
      const iv = commitmentInterval(fields.time_window);
      if (iv && iv.kind === 'WINDOW') fields.time_commitment = fields.time_window;
    }
  }

  /* A WEBSITE ORDER ARRIVES WITH NO PRICE ON IT (5.0H.23, Part 6).

     Customers do not type a price into a form, so the payload carries none and
     `amount_due_cents` was left NULL. Screens that build a price view showed a
     figure anyway, which is what hid this — but the stored column was empty, so
     anything reading it directly counted that customer as worth nothing: the
     day's booked revenue, the money screens, the mirror export.

     Priced here, once, from the active standards — the same pricer the Operator
     screens and the approval use, so the number Harlan sees on an imported order
     is the number he would have got by typing it in himself.

     An explicit amount in the payload still wins: a legacy import that carries
     its own historical price must not be silently repriced at today's rates. */
  /* STACKED UNLESS THE ORDER SAYS OTHERWISE (owner 2026-10-16, release C).

     Every new order that does not state its service is STACKED: the website, the old Google form, a by-hand
     Operator order, any import. The Driver and the Operator switch it to DUMPED when that is what happens.
     Money does not move: a blank service was already priced as stacked (the no-stacking discount applies only
     to DUMPED), and a stated DUMPED is never replaced by the default.

     The order REMEMBERS that it was a default (orders.service_defaulted, migration 0104), because one
     submission arrives as several rows: the website's sparse row and its complete twin, and the old form
     (which asks nothing about stacking) beside the website row. So:
       - duplicate detection reads a defaulted service as not stated (UNSTATED_SERVICE_SQL), so the default
         never turns a twin into a "different service" conflict or a second delivery;
       - the canonical key is built from the row as it arrived, exactly as before;
       - a later row of the same submission that states a service replaces the default, with the price that
         row was quoted at (the replay below). */
  const writtenService = fields.service || 'STACKED';
  const serviceDefaulted = !fields.service;

  if ((fields.amount_due_cents === null || fields.amount_due_cents === undefined) &&
      fields.package) {
    try {
      const std = await getActiveStandards(db);
      /* In the order's wood (wood-type-1): its own, else its day's, else the default, else NORMAL. */
      const woodType = (await woodContext(db)).of(fields);
      const priced = priceStop(std, {
        pkg: fields.package,
        service: writtenService,
        customPieces: fields.custom_pieces,
        amountOverrideCents: null,
        atDoorDump: false,
        woodType
      });
      if (priced && priced.amount_due_cents !== null && priced.amount_due_cents !== undefined) {
        fields.amount_due_cents = priced.amount_due_cents;
        fields.standards_rev = std.rev;
      }
    } catch {
      /* An unrecognised package is left unpriced rather than guessed. The order
         still arrives, and the Operator screen asks for the missing piece —
         which is the right failure: a customer nobody can price is better than
         a customer priced wrongly. */
    }
  }
  const sourceType = String(payload.source_type || 'MANUAL').toUpperCase().trim();
  const sourceTimestamp = fields.source_timestamp || nowIso();

  /* THE IDEMPOTENCY CONTRACT FOR SUBMISSIONS THAT CARRY NO SOURCE KEY.

     A Sheet row arrives with its own key, so replays are already settled. A
     manual submission — an Operator typing a phone order, or a double-tapped
     SAVE, or a retried request after a flaky connection — used to carry
     nothing, so two of them both classified NEW and the canonical-key suffix
     dutifully minted a SECOND order for one real event (finding 11).

     The settled rule, in priority order:

       1. `source_key`     — the provider's own row id. Authoritative.
       2. `submission_id`  — a client-generated id for one attempt. The Operator
                             UI mints one per open form, so every retry of that
                             form is the same submission.
       3. otherwise        — the canonical key itself is the tie-breaker, in the
                             collision handler far below.

     An earlier draft of this pass derived a third key from the content
     fingerprint plus the calendar day. It closed the race, and it also made a
     genuine second identical order later the same day impossible without an
     explicit flag — a rule nobody had agreed to, which showed up immediately as
     four unrelated suites failing on their second run. Rule 3 is now handled
     where the race actually surfaces (a canonical-key UNIQUE violation), so the
     race is closed without inventing a new global semantic. */
  const explicitKey = payload.source_key ? String(payload.source_key).trim() : null;
  const submissionId = payload.submission_id ? String(payload.submission_id).trim() : null;
  const sourceKey = explicitKey || (submissionId ? 'sub:' + submissionId : null);

  /* 1. The same provider row must never import twice. */
  if (sourceKey) {
    const already = await db.prepare(
      `SELECT id, canonical_order_id FROM raw_order_sources
        WHERE source_type = ? AND source_key = ?`
    ).bind(sourceType, sourceKey).first();
    if (already) {
      return {
        decision: 'SOURCE_ALREADY_IMPORTED',
        order_id: already.canonical_order_id,
        raw_id: already.id,
        review_flag: 0,
        reason: 'This exact source row was already imported'
      };
    }
  }

  /* 2. Compare against recent canonical orders. */
  const cutoff = new Date(Date.now() - CANDIDATE_WINDOW_DAYS * 86400000).toISOString();
  /* Never a closed order (intake-hardening-1): a delivery that happened, or one the customer called off, is not
     something a new submission can be folded into. See canonical.mjs CLOSED_ORDER_STATUSES. */
  const { results: candidates = [] } = await db.prepare(
    `SELECT id, customer_name, phone, address, package, order_status,
            CASE WHEN ${UNSTATED_SERVICE_SQL} THEN NULL ELSE service END AS service, amount_due_cents, created_at
       FROM orders
      WHERE UPPER(COALESCE(order_status, '')) NOT IN (${CLOSED_ORDER_STATUSES.map(() => '?').join(', ')})
        AND created_at >= ?`
  ).bind(...CLOSED_ORDER_STATUSES, cutoff).all();
  await attachLines(db, candidates);

  const incoming = { ...fields, source_timestamp: sourceTimestamp };
  /* The row's package lines go to the comparison only (canonical.mjs lineSet). The canonical key and the raw
     fingerprint stay built from the row as it arrived, exactly as before. */
  const classified = Array.isArray(opts.items) && opts.items.length ? { ...incoming, items: opts.items } : incoming;

  /* A MAKE-GOOD IS NEVER A DUPLICATE OF THE DELIVERY IT MAKES GOOD (5.0H.74).
   *
   * `classifyIncoming` merges a same-customer, compatible order arriving within
   * a few days, which is right for a resubmitted website form and exactly wrong
   * here: a make-up delivery is a SECOND, deliberate delivery to a customer who
   * has already had one. Left to the classifier it silently attached itself to
   * the original order and no new delivery existed — which is the same shape as
   * the complaint that started 5.0H.73, "still NOT showing".
   *
   * The exemption is narrow on purpose. It applies only when a caller has
   * already resolved a service_recovery row and is deliberately creating its
   * fulfilment, never to an order arriving from a sheet or typed by hand. */
  const verdict = payload.service_recovery_id
    ? { decision: 'NEW',
        reason: 'Fulfilment of a recorded make-up delivery, which is a second ' +
                'delivery to this customer rather than a resubmission of the first' }
    : classifyIncoming(classified, candidates);

  let orderId = verdict.orderId || null;
  let reviewFlag = verdict.decision === 'AMBIGUOUS' ? 1 : 0;
  /* An order taken without contact details is flagged so it surfaces for
     review rather than sitting quietly incomplete. */
  let reviewReasonExtra = null;

  /* A CONTRADICTORY WINDOW ON AN IMPORTED ROW (5.0H.58, Phase 2).

     An Operator typing a reversed window gets it back to fix. A row arriving
     from a website form has nobody standing at the screen, and dropping the
     whole customer over a bad time would lose real money. So the customer is
     imported, the contradiction is NOT stored as a promise the planner would
     have silently ignored anyway, the words are kept in the notes where a
     person can read them, and the order is flagged for review. */
  if (windowRefusedFor) {
    reviewFlag = 1;
    reviewReasonExtra = [reviewReasonExtra,
      'The delivery time on this row does not make sense: "' + windowRefusedFor.text + '". ' +
      windowRefusedFor.says + ' It was not saved as a promise — set the times on the order.']
      .filter(Boolean).join(' · ');
  }
  if (payload.contact_details_pending === true &&
      !String(payload.phone || '').trim() && !String(payload.address || '').trim()) {
    reviewFlag = 1;
    reviewReasonExtra = 'Taken without contact details — waiting on the customer. ' +
      'Duplicate detection is weaker for this order until a phone or address is added.';
  }

  /* 3–5. ONE TRANSACTION FOR THE WHOLE DECISION (5.0H.10, audit finding 5).

     This used to be three separate writes — insertOrder(), the raw-source row,
     then audit() — with the caller's item/price batch as a fourth. A failure
     after the first left a canonical order with no source attachment, no
     audit, and (from the caller) no package lines, and the endpoint said so
     out loud: ITEMS_NOT_WRITTEN. A partial canonical order is worse than no
     order, because the next import dedups against it.

     Now every statement for one import decision — the order, the raw source,
     the audit, and whatever the caller needs to add (item lines, the additive
     amount, a conflict obligation) — goes into a single D1 batch.

     The canonical key still has to survive a genuine collision, and a batch
     cannot retry one statement mid-flight. So the WHOLE batch is retried with
     the next candidate key: each attempt is atomic, and a UNIQUE violation
     rolls the entire attempt back before the next one starts. */
  const rawId = newId('raw');
  const baseKey = canonicalKeyFor(incoming);
  const ts = nowIso();
  const extra = typeof buildExtraStatements === 'function' ? buildExtraStatements : null;

  /* The extras are awaited ONCE, before the retry loop.

     A caller's extras can need a read of its own — the replay-conflict check
     has to know what package lines are already on file. That read must not
     happen after the batch (finding 10) and must not be re-issued per retry.
     For a replay the order id is already known and fixed, so one call is
     correct. A NEW import mints a fresh id per attempt, so its extras are
     rebuilt inside the loop from a pure builder. */
  /* Mr./Ms. CARRIES OVER (owner 2026-10-16, title-carryover.mjs): a NEW order with no title of its own takes
     the one recorded for the same person (same phone, same first name) on an earlier order or through their
     confirmed identity, the Operator's latest edit winning; conflicting titles carry nothing. A stated title
     always wins. The audit row says where it came from. */
  let titleCarry = null;
  if (verdict.decision === 'NEW' && !fields.title) {
    titleCarry = await carriedTitle(db, fields).catch(() => null);
    if (titleCarry && titleCarry.title) fields.title = titleCarry.title;
  }

  /* A STATED SERVICE THE REPLAY MAY NOT APPLY IS SAID, NOT DROPPED (2026-10-16). The default gives way to a
     stated service only before the order is on a route; after that the frozen stop holds STACKED, so the row
     is flagged for a person instead. */
  if (verdict.decision === 'DUPLICATE' && fields.service && orderId) {
    const cur = await db.prepare(
      `SELECT service, ${UNSTATED_SERVICE_SQL} AS unstated,
              EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = orders.id) AS routed
         FROM orders WHERE id = ?`).bind(orderId).first().catch(() => null);
    if (cur && Number(cur.unstated) && Number(cur.routed) && cur.service !== fields.service) {
      reviewFlag = 1;
      reviewReasonExtra = [reviewReasonExtra, 'This row says ' + fields.service + ', but the order is already on a route as ' +
        cur.service + ' (the default: nobody had said). Check with the customer and change it on the order.']
        .filter(Boolean).join(' · ');
    }
  }

  /* What a merge brings, and what Lyle is told about this row (intake-hardening-1). Read once, before the batch. */
  const merge = (verdict.decision !== 'NEW' && orderId)
    ? await mergeNews(db, orderId, fields, { items: opts.items || null, at: sourceTimestamp }) : null;
  const checkLines = [
    ...(merge && verdict.decision === 'DUPLICATE' ? merge.lines : []),
    ...((opts.checks || []).filter(Boolean))
  ];

  const replayExtras = (extra && verdict.decision !== 'NEW')
    ? await extra({ orderId, decision: verdict.decision })
    : null;

  for (let attempt = 1; attempt <= 8; attempt++) {
    const statements = [];
    let candidateOrderId = orderId;

    if (verdict.decision === 'NEW') {
      const key = attempt === 1 ? baseKey
        : (attempt <= 5 ? baseKey + '-' + attempt
          : baseKey + '-' + Math.random().toString(36).slice(2, 8));
      candidateOrderId = newId('ord');
      statements.push(orderInsertStatement(db, candidateOrderId, key,
        { ...fields, service: writtenService, service_defaulted: serviceDefaulted ? 1 : 0 }, ts));
    } else if (candidateOrderId) {
      /* A SECOND ROW FOR THE SAME ORDER FILLS IN WHAT THE FIRST ONE LACKED.

         The website writes one submission as TWO rows: a complete one and a
         sparser one. Whichever reaches HSF first creates the order and the
         other is recognised as a duplicate — correct, and until now the end of
         it. When the sparse row won the race, the order was created without a
         package, so it had no price: a real $287.63 Junior sitting in the
         queue worth nothing, with the row that knew the package already stored
         and ignored. Verified on 2026-08-29 with a live order.

         COALESCE, so this only ever fills BLANKS. It cannot overwrite a value
         a customer already gave, and it cannot overwrite a correction someone
         has since made by hand — which is the whole reason it is safe to run
         on every duplicate rather than only the ones that look sparse.

         The amount rides along: `fields.amount_due_cents` was priced from THIS
         row's package against the active standards further up, so an order
         that gains a package here gains the matching price in the same
         statement, and never a package without one.

         ONE EXCEPTION, THE STACKED DEFAULT (2026-10-16). A service this order only has because nobody
         stated one (service_defaulted, and no Operator change since) gives way to a DUPLICATE row of the
         same submission that states one, and the amount follows from that row's own price in the same
         statement, so the service and the money always agree. Never once the order is on a route (a stop
         holds its frozen copy), and never without a price unless the order has none either. A row that
         states no service changes nothing: the default is only ever WRITTEN for a new order. */
      const stated = fields.service || null;
      const priceOfRow = fields.amount_due_cents === undefined ? null : fields.amount_due_cents;
      const replaceDefault = `(? = 1 AND ${UNSTATED_SERVICE_SQL} AND ? IS NOT NULL AND ? IS NOT service
          AND (? IS NOT NULL OR amount_due_cents IS NULL)
          AND NOT EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = orders.id))`;
      const rArgs = [verdict.decision === 'DUPLICATE' ? 1 : 0, stated, stated, priceOfRow];
      statements.push(db.prepare(
        `UPDATE orders SET
            package            = COALESCE(package, ?),
            service            = CASE WHEN ${replaceDefault} THEN ? ELSE COALESCE(service, ?) END,
            custom_pieces      = COALESCE(custom_pieces, ?),
            amount_due_cents   = CASE WHEN ${replaceDefault} THEN COALESCE(?, amount_due_cents)
                                      ELSE COALESCE(amount_due_cents, ?) END,
            service_defaulted  = CASE WHEN ${replaceDefault} OR (? IS NOT NULL AND ? = service) THEN 0
                                      ELSE service_defaulted END,
            standards_rev      = COALESCE(standards_rev, ?),
            phone              = COALESCE(NULLIF(TRIM(phone), ''), ?),
            email              = COALESCE(NULLIF(TRIM(email), ''), ?),
            address            = COALESCE(NULLIF(TRIM(address), ''), ?),
            requested_date     = COALESCE(requested_date, ?),
            time_window        = COALESCE(time_window, ?),
            time_commitment    = COALESCE(time_commitment, ?),
            notes              = CASE WHEN ? IS NOT NULL THEN notes || ' \u00b7 ' || ?
                                      ELSE COALESCE(NULLIF(TRIM(notes), ''), ?) END,
            placement_access   = COALESCE(NULLIF(TRIM(placement_access), ''), ?),
            payment_preference = COALESCE(payment_preference, ?),
            quoted_amount_cents  = COALESCE(quoted_amount_cents, ?),
            quoted_amount_source = COALESCE(quoted_amount_source, ?),
            updated_at         = ?
          WHERE id = ?`
      ).bind(
        /* D1 refuses `undefined` outright, and normalizeOrderPayload leaves
           several of these undefined rather than null when the payload did not
           mention them — standards_rev in particular, which only exists once
           something has been priced. An unmentioned field must bind as NULL so
           the COALESCE keeps whatever is already stored. */
        ...[fields.package,
            ...rArgs, stated, stated,
            fields.custom_pieces,
            ...rArgs, priceOfRow, priceOfRow,
            ...rArgs, stated, stated,
            fields.standards_rev,
            fields.phone, fields.email, fields.address,
            fields.requested_date, fields.time_window, fields.time_commitment,
            merge ? merge.append : null, merge ? merge.append : null, fields.notes,
            fields.placement_access, fields.payment_preference,
            fields.quoted_amount_cents, fields.quoted_amount_source,
            ts, candidateOrderId].map((v) => (v === undefined ? null : v))
      ));
    }

    statements.push(db.prepare(
      `INSERT INTO raw_order_sources
         (id, source_type, source_key, source_timestamp, raw_fingerprint, imported_at,
          raw_payload_json, canonical_order_id, review_flag, review_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      rawId, sourceType, sourceKey, sourceTimestamp, rawFingerprint(incoming), nowIso(),
      JSON.stringify(payload), candidateOrderId, reviewFlag,
      reviewFlag ? [verdict.reason, reviewReasonExtra].filter(Boolean).join(' · ') : null
    ));

    statements.push(auditStatement(db, {
      actorType: actor.type, actorId: actor.id,
      action: 'ORDER_IMPORT_' + verdict.decision,
      entityType: 'order', entityId: candidateOrderId,
      after: { raw_id: rawId, source_type: sourceType, source_key: sourceKey, reason: verdict.reason,
        ...(titleCarry && titleCarry.title ? { title_carried: titleCarry.title, title_from_identity: titleCarry.identity_id,
          title_carry: { why: titleCarry.why, from_orders: titleCarry.from_orders } } : {}),
        ...(verdict.decision === 'NEW' && serviceDefaulted ? { service_defaulted: 'STACKED' } : {}),
        ...(merge && (merge.append || merge.lines.length) ? { merge: { twin: merge.twin, note_appended: !!merge.append } } : {}),
        ...(checkLines.length ? { intake_check: checkLines } : {}) }
    }));

    /* The card, in the same transaction as the order it is about. */
    statements.push(...intakeCheckStatements(db, {
      orderId: candidateOrderId, customerName: fields.customer_name, lines: checkLines,
      kind: opts.checkSummary || null }));

    if (extra) {
      const more = replayExtras !== null
        ? replayExtras
        : await extra({ orderId: candidateOrderId, decision: verdict.decision });
      if (Array.isArray(more)) statements.push(...more);
    }

    try {
      await db.batch(statements);
      orderId = candidateOrderId;
      break;
    } catch (err) {
      const msg = String((err && err.message) || err);

      /* WHICH uniqueness failed decides what to do — the 5.0H.10 retry treated
         every UNIQUE alike (finding 11).

         A source-key collision means another request imported this exact
         provider row microseconds ago. Retrying with a new canonical key would
         create the SECOND order for one real event, which is the bug. The
         right answer is the one the winner already produced, so re-read and
         return it. Idempotent, no duplicate, no error for the caller. */
      if (sourceKey && /UNIQUE/i.test(msg) && /source_key|idx_raw_source_key_unique/i.test(msg)) {
        const winner = await db.prepare(
          `SELECT id, canonical_order_id FROM raw_order_sources
            WHERE source_type = ? AND source_key = ?`
        ).bind(sourceType, sourceKey).first();
        if (winner) {
          return {
            decision: 'SOURCE_ALREADY_IMPORTED',
            order_id: winner.canonical_order_id,
            raw_id: winner.id,
            review_flag: 0,
            raced: true,
            reason: 'Another import of this exact source row committed first'
          };
        }
      }

      /* A CANONICAL-KEY COLLISION IS USUALLY A RACE, NOT A SECOND ORDER
         (5.0H.11, finding 11).

         The key is derived from identity + content + day, so a collision means
         another writer just created an order for the same customer, the same
         packages and the same day. `classifyIncoming` would have called that a
         duplicate if it had been able to see it — it could not, because that
         row did not exist when this request read the candidate window.

         The old code suffixed the key and inserted anyway, which turned one
         double-tapped SAVE into two deliveries. The right answer is the one
         the winner already produced. The suffix survives only for the case it
         was actually written for: someone deliberately entering a second
         identical order, who says so with `allow_duplicate`. */
      if (verdict.decision === 'NEW' && /UNIQUE/i.test(msg) && /canonical_key/i.test(msg)) {
        /* THE COLLIDING ROW DECIDES, USING THE ONE CANONICAL COMPARISON.

           The key is identity + content + day, and identity does NOT include
           the address — deliberately, because a customer who moves is still
           the same customer. So a collision has two possible meanings, and
           guessing either one is a defect:

             * the same submission arriving twice at once — attaching is right,
               suffixing creates a second delivery for one order;
             * the same person ordering to a SECOND address on the same day —
               suffixing is right, attaching loses a real delivery.

           An earlier version of this fix attached on every collision, and four
           suites said so immediately: an order to a different address came
           back DUPLICATE. So the row that won is re-read and put through
           `classifyIncoming`, the same function that would have judged it had
           it existed when this request read the candidate window. No second
           opinion, no new rule. */
        const key = attempt === 1 ? baseKey
          : (attempt <= 5 ? baseKey + '-' + attempt : null);
        const winner = key ? await db.prepare(
          `SELECT id, customer_name, phone, address, package, order_status,
                  CASE WHEN ${UNSTATED_SERVICE_SQL} THEN NULL ELSE service END AS service, amount_due_cents, created_at
             FROM orders WHERE canonical_key = ?`).bind(key).first() : null;
        if (winner) await attachLines(db, [winner]);

        /* AND THE SAME EXEMPTION APPLIES HERE (5.0H.74).

           This branch re-runs `classifyIncoming` on the row that won the key,
           which is right for a race and wrong for a make-good: the fulfilment
           of a recorded make-up delivery IS a second delivery to that customer,
           so attaching it to the original is losing it. Without this the
           exemption above was defeated one line later by the collision
           handler, and the make-good silently became the order it was making
           good — the same disappearance, by a different route. */
        if (winner && payload.allow_duplicate !== true && !payload.service_recovery_id) {
          const recheck = classifyIncoming(classified, [winner]);
          if (recheck.decision !== 'NEW') {
            return {
              decision: recheck.decision,
              order_id: winner.id,
              raw_id: null,
              review_flag: recheck.decision === 'AMBIGUOUS' ? 1 : 0,
              raced: true,
              reason: 'An order for this customer was created at the same moment — ' +
                'this attached to it instead of creating a second delivery'
            };
          }
        }
        if (attempt < 8) continue;
      }

      /* Nothing landed: the batch is transactional, so the caller sees a clean
         failure with no order, no source row, no audit and no items. */
      throw err;
    }
  }

  return {
    decision: verdict.decision,
    order_id: orderId,
    raw_id: rawId,
    review_flag: reviewFlag,
    reason: verdict.reason,
    ...(checkLines.length ? { intake_check: checkLines } : {})
  };
}

/* The frozen view of an order that a driver's phone receives. Field names match
   the Driver app's own stop model so the sync adapter is a rename-free copy —
   see sync/driver-sync.mjs. */
export function operationalSnapshot(order, items) {
  /* MIXED ORDERS REACH THE PHONE (5.0H.11, finding 12).

     `pkg` is the legacy single-package projection, and for a mixed order the
     database stores the literal string MIXED in it. A driver's phone showing
     "MIXED" as the thing to deliver is worse than showing nothing: it looks
     like data. So the frozen snapshot now also carries the actual lines and a
     readable summary, and every Driver surface prefers those.

     `pkg` stays for one reason — a route downloaded before this release is
     still on a phone somewhere, and its snapshot has no `items`. Old phones
     keep reading `pkg`; new ones read `items` when present. */
  const lines = Array.isArray(items) ? items : (Array.isArray(order.items) ? order.items : null);
  return {
    order_id: order.id,
    name: order.customer_name || '',
    title: order.title || '',
    phone: order.phone || '',
    address: order.address || '',
    items: lines ? lines.map((i) => ({
      package: i.package, quantity: Number(i.quantity) || 1,
      custom_pieces: i.custom_pieces === undefined ? null : i.custom_pieces
    })) : null,
    items_summary: lines && lines.length
      ? itemsSummary(lines, { fillMySpace: isFillMySpace(order, lines) }) : null,
    /* FILL MY SPACE (0082): the target is the customer's space, and the CUSTOM line's count is
       the planning estimate only. The Driver reads this; the route endpoint refreshes it live. */
    fill_mode: isFillMySpace(order, lines) ? 'FILL_SPACE' : null,
    /* 5.0H.16 Gate 3: the revision this route was frozen from, so a driver's
       correction can prove it is editing the order it was shown. Without it
       the phone has no token to compare and the stale check cannot fire. */
    order_revision: order.revision === undefined || order.revision === null
      ? null : Number(order.revision),
    pkg: order.package || '',
    service: order.service || '',
    amount_due_cents: order.amount_due_cents === null ? null : Number(order.amount_due_cents),
    expected_home: order.expected_home || 'UNKNOWN',
    review_status: order.review_status || 'ASK',
    placement_access: order.placement_access || '',
    time_window: order.time_window || '',
    time_commitment: order.time_commitment || '',
    notes: order.notes || ''
  };
}
