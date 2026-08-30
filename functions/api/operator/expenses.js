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
   asking Harlan to maintain it is how a simple thing stops being used. */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit, dollarStringFromCents } from '../../_lib/db.mjs';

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

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);
  const year = (url.searchParams.get('year') || '').trim();

  const where = year ? `WHERE data_mode = 'PRODUCTION' AND substr(occurred_at,1,4) = ?`
                     : `WHERE data_mode = 'PRODUCTION'`;
  const binds = year ? [year] : [];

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
      entered_by: r.created_by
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

  const id = newId('exp');
  const occurred = String(body.occurred_at || '').trim() || ts;
  await db.prepare(
    `INSERT INTO expenses (id, amount_cents, description, occurred_at, source, status,
                           data_mode, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'OPERATOR', 'RECORDED', 'PRODUCTION', ?, ?, ?)`
  ).bind(id, amount, description, occurred, who, ts, ts).run();

  await audit(db, { actorType: OPERATOR_ACTOR, actorId: who, action: 'EXPENSE_RECORDED',
    entityType: 'expense', entityId: id,
    after: { amount_cents: amount, description, occurred_at: occurred } });

  return ok({ id, saved: true, amount_display: dollarStringFromCents(amount),
    description, occurred_at: occurred });
});
