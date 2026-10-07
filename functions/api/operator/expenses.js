/* /api/operator/expenses — what HSF spent.

     GET                                  → recent expenses + totals
     POST { amount, description }         → record one
     POST { id, correct: {...}, reason }  → fix a mistake, keeping the original
     POST { id, void: { reason } }        → it was not an expense at all

   TWO FIELDS ON THE NORMAL PATH. Amount and description. No category, no
   vendor, no payment method, no receipt — every one of those is a reason not to
   bother on a Saturday evening, and an expense that never gets entered is worth
   less than one filed under the wrong heading.

   Categories can come later, from real entries. Guessing the taxonomy first and
   asking Harlan to maintain it is how a simple thing stops being used.

   5.0H.72 KEPT THAT PROMISE AND ADDED A SECOND DOOR.
     POST { id, details: {...} }  → vendor, category, method, business date,
                                    receipt reference, notes.
   Every one of them is optional, none of them may be supplied to save an
   expense, and they are collected AFTER the save or behind MORE DETAILS. A $42
   tank of gas must never become a twelve-field form. They may also be passed
   on the first POST for a caller that already knows them — the importer does —
   but nothing asks a person for them up front.

   ONE CATEGORY IS REFUSED: employee compensation. It has its own ledger, with
   hours, a rate and a payment fact, and typing Conrad's $104 in here produces a
   number no work record explains and double-counts the moment the ledger pays
   it properly. */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_REFUSED, PAY_METHODS } from '../../_lib/back-office.mjs';
import { storedDaySql } from '../../_lib/business-date.mjs';

const OPERATOR_ACTOR = 'OPERATOR';

/* "46.72", "$46.72", "46" → cents, without ever touching a float: 46.72 * 100
   is 4671.999999999999 in binary, and a cent lost that way is a cent nobody
   can find later. */
export function expenseCents(raw) {
  if (raw === null || raw === undefined) return null;
  const t = String(raw).replace(/[$,\s]/g, '');
  if (!t || !/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
}

/* The optional half. Returns { ok } or { error } — never a partial write, so
   an unusable category cannot silently land next to a good vendor. */
function readDetails(d) {
  const out = {};
  if (d.vendor !== undefined) {
    const v = String(d.vendor || '').trim();
    out.vendor = v ? v.slice(0, 120) : null;
  }
  if (d.category !== undefined) {
    const c = String(d.category || '').trim().toUpperCase();
    if (c === EXPENSE_CATEGORY_REFUSED) {
      return { error: 'Employee pay is not an expense entry. It has its own ' +
        'record with hours and a rate, so it can be checked and cannot be paid twice.' };
    }
    if (c && !EXPENSE_CATEGORIES.includes(c)) {
      return { error: 'Unknown category. Use one of: ' + EXPENSE_CATEGORIES.join(', ') +
        ' — or leave it out, which is always allowed.' };
    }
    out.category = c || null;
  }
  if (d.payment_method !== undefined) {
    const m = String(d.payment_method || '').trim().toUpperCase();
    if (m && !PAY_METHODS.includes(m)) {
      return { error: 'Unknown payment method. Use one of: ' + PAY_METHODS.join(', ') + '.' };
    }
    out.payment_method = m || null;
  }
  if (d.business_date !== undefined) {
    const b = String(d.business_date || '').trim();
    if (b && !/^\d{4}-\d{2}-\d{2}$/.test(b)) {
      return { error: 'The business date should look like 2026-09-12.' };
    }
    out.business_date = b || null;
  }
  if (d.document_id !== undefined) out.document_id = String(d.document_id || '').trim() || null;
  if (d.notes !== undefined) {
    const n = String(d.notes || '').trim();
    out.notes = n ? n.slice(0, 1000) : null;
  }
  return { ok: out };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const year = (url.searchParams.get('year') || '').trim();

  /* Georgia's year: the stated business date when there is one, else the Georgia day of the instant
     (an expense typed after 7 PM on New Year's Eve is last year's, not next year's; ops-integrity-1). */
  const yearDays = /^\d{4}$/.test(year)
    ? storedDaySql({ dateCol: 'business_date', stampCol: 'occurred_at' }, year + '-01-01', year + '-12-31') : null;
  const where = year ? `WHERE data_mode = 'PRODUCTION' AND ${yearDays ? yearDays.sql : '0'}`
                     : `WHERE data_mode = 'PRODUCTION'`;
  const binds = yearDays ? yearDays.binds : [];

  const { results: rows = [] } = await db.prepare(
    `SELECT * FROM expenses ${where} ORDER BY occurred_at DESC LIMIT 200`
  ).bind(...binds).all();

  /* VOID rows are kept and shown as history; they are not spending. */
  const counted = rows.filter((r) => r.status !== 'VOID');
  const total = counted.reduce((n, r) => n + Number(r.amount_cents || 0), 0);

  return ok({
    expenses: rows.map((r) => ({
      id: r.id,
      amount_display: dollarStringFromCents(r.amount_cents),
      description: r.description,
      occurred_at: r.occurred_at,
      status: r.status,
      corrected: r.status === 'CORRECTED',
      was_display: r.original_amount_cents === null || r.original_amount_cents === undefined
        ? null : dollarStringFromCents(r.original_amount_cents),
      void_reason: r.void_reason,
      entered_by: r.created_by,
      /* Shown so a missing receipt is visible later. It never blocked the save
         and it does not block anything now. */
      business_date: r.business_date || null,
      vendor: r.vendor || null,
      category: r.category || null,
      payment_method: r.payment_method || null,
      document_id: r.document_id || null,
      has_document: !!r.document_id,
      notes: r.notes || null
    })),
    total_cents: total,
    total_display: dollarStringFromCents(total),
    /* NOT "profit". HSF does not capture every cost — no wood, no insurance,
       no fuel unless somebody types it — so subtracting what happens to have
       been entered from revenue would produce a confident, flattering, wrong
       number. It is named for exactly what it is. */
    label: 'Recorded expenses',
    basis: 'What has been entered. Not a complete cost of doing business.'
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = (await readJson(context.request)) || {};
  const ts = nowIso();
  const who = (actor && actor.identity) || 'operator';

  /* ---- add the optional half, after the fact ---- */
  if (body.id && body.details) {
    const row = await db.prepare(`SELECT * FROM expenses WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such expense');
    if (row.status === 'VOID') return badRequest('That expense was voided.');
    const parsed = readDetails(body.details === true ? {} : (body.details || {}));
    if (parsed.error) return badRequest(parsed.error);
    const d = parsed.ok;
    const keys = Object.keys(d);
    if (!keys.length) return badRequest('Nothing to add.');
    /* Detail is not a correction: the amount and the description are untouched,
       so `status` stays RECORDED and no original is stamped. */
    await db.prepare(
      `UPDATE expenses SET ` + keys.map((k) => k + ' = ?').join(', ') +
      `, updated_at = ? WHERE id = ?`
    ).bind(...keys.map((k) => d[k]), ts, body.id).run();
    await audit(db, { actorType: OPERATOR_ACTOR, actorId: who, action: 'EXPENSE_DETAILED',
      entityType: 'expense', entityId: body.id, after: d });
    return ok({ id: body.id, detailed: true, ...d });
  }

  /* ---- correct one ---- */
  if (body.id && body.correct) {
    const row = await db.prepare(`SELECT * FROM expenses WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such expense');
    if (row.status === 'VOID') return badRequest('That expense was voided; it cannot be corrected.');
    const c = body.correct === true ? {} : (body.correct || {});
    const reason = String(c.reason || body.reason || '').trim();
    if (!reason) return badRequest('Say what was wrong with it.');

    const amount = c.amount === undefined ? row.amount_cents : expenseCents(c.amount);
    if (amount === null || amount <= 0) return badRequest('An expense has to be a positive amount.');
    const description = c.description === undefined ? row.description : String(c.description).trim();
    if (!description) return badRequest('An expense needs a description.');

    /* The FIRST values are what get kept. Correcting twice must not overwrite
       the original with the previous correction. */
    await db.prepare(
      `UPDATE expenses
          SET amount_cents = ?, description = ?, status = 'CORRECTED',
              original_amount_cents = COALESCE(original_amount_cents, ?),
              original_description = COALESCE(original_description, ?),
              correction_reason = ?, updated_at = ?
        WHERE id = ?`
    ).bind(amount, description, row.amount_cents, row.description, reason, ts, body.id).run();

    await audit(db, { actorType: OPERATOR_ACTOR, actorId: who, action: 'EXPENSE_CORRECTED',
      entityType: 'expense', entityId: body.id,
      before: { amount_cents: row.amount_cents, description: row.description },
      after: { amount_cents: amount, description, reason } });

    return ok({ id: body.id, corrected: true,
      amount_display: dollarStringFromCents(amount), description,
      was_display: dollarStringFromCents(row.amount_cents) });
  }

  /* ---- void one ---- */
  if (body.id && body.void) {
    const row = await db.prepare(`SELECT * FROM expenses WHERE id = ?`).bind(body.id).first();
    if (!row) return notFound('No such expense');
    const v = body.void === true ? {} : (body.void || {});
    const reason = String(v.reason || body.reason || '').trim();
    if (!reason) return badRequest('Say why this was not an expense.');
    if (row.status === 'VOID') {
      return ok({ id: body.id, voided: true, already: true, reason: row.void_reason });
    }
    await db.prepare(
      `UPDATE expenses SET status = 'VOID', void_reason = ?, updated_at = ? WHERE id = ?`
    ).bind(reason, ts, body.id).run();
    await audit(db, { actorType: OPERATOR_ACTOR, actorId: who, action: 'EXPENSE_VOIDED',
      entityType: 'expense', entityId: body.id,
      before: { amount_cents: row.amount_cents, description: row.description, status: row.status },
      after: { status: 'VOID', reason } });
    return ok({ id: body.id, voided: true, reason,
      note: 'Kept as history. It no longer counts as money spent.' });
  }

  /* ---- record one ---- */
  const amount = expenseCents(body.amount);
  if (amount === null) {
    return badRequest('How much was it? A number like 46.72.');
  }
  if (amount <= 0) {
    return badRequest('An expense has to be a positive amount.');
  }
  const description = String(body.description || '').trim();
  if (!description) {
    return badRequest('What was it for? "$46.72" on its own will mean nothing in March.');
  }

  /* A DOUBLE TAP IS NOT TWO PURCHASES.

     Same amount, same description, same person, within a couple of minutes: it
     is the button being pressed twice on a bad connection, not two identical
     tanks of chainsaw gas. A genuinely repeated purchase minutes later is
     vanishingly rare and can be entered again after that window. */
  const recent = await db.prepare(
    `SELECT id, amount_cents FROM expenses
      WHERE amount_cents = ? AND description = ? AND created_by = ?
        AND status != 'VOID' AND created_at > ?
      LIMIT 1`
  ).bind(amount, description, who, new Date(Date.now() - 120000).toISOString()).first();
  if (recent) {
    return ok({ id: recent.id, saved: true, already: true,
      amount_display: dollarStringFromCents(amount), description,
      note: 'That one was just entered. It has not been counted twice.' });
  }

  /* Optional detail may ride along for a caller that already has it. Nothing
     asks a person for any of it before the save. */
  const parsed = readDetails(body);
  if (parsed.error) return badRequest(parsed.error);
  const extra = parsed.ok;

  const id = newId('exp');
  const occurred = String(body.occurred_at || '').trim() || ts;
  await db.prepare(
    `INSERT INTO expenses (id, amount_cents, description, occurred_at, source, status,
                           data_mode, created_by, created_at, updated_at,
                           business_date, vendor, category, payment_method, document_id, notes)
     VALUES (?, ?, ?, ?, 'OPERATOR', 'RECORDED', 'PRODUCTION', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(id, amount, description, occurred, who, ts, ts,
    extra.business_date ?? null, extra.vendor ?? null, extra.category ?? null,
    extra.payment_method ?? null, extra.document_id ?? null, extra.notes ?? null).run();

  await audit(db, { actorType: OPERATOR_ACTOR, actorId: who, action: 'EXPENSE_RECORDED',
    entityType: 'expense', entityId: id,
    after: { amount_cents: amount, description, occurred_at: occurred } });

  return ok({ id, saved: true, amount_display: dollarStringFromCents(amount),
    description, occurred_at: occurred, ...extra });
});
