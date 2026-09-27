/* /api/operator/day-money — ONE DAY'S MONEY, AND THE ONE THING THAT MOVES IT (MB1, 2026-09-22).
 *
 *   GET  ?date=YYYY-MM-DD
 *        What the day's money looks like: what is still open and in which of the three ways,
 *        what each driver is carrying and owed, the cash in the house waiting to be deposited,
 *        and the costs HSF can actually prove. Nothing is solved or written here.
 *
 *   POST { date, action: 'deposit', ids?: [custody ids], reference?: 'slip 12' }
 *        The owner banked the cash in the house. Depositing twice is not possible: only an open
 *        owner-held row can be settled, so a second tap moves nothing and says so.
 *
 * Paying a driver is NOT here — that is the pay ledger's own door (/api/operator/back-office),
 * where the triggers that make a payment final already live. One money truth means one writer. */
import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { dayMoney } from '../../_lib/day-money.mjs';
import { depositStatement } from '../../_lib/cash-custody.mjs';

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const date = new URL(context.request.url).searchParams.get('date');
  if (!isDate(date)) return badRequest('date=YYYY-MM-DD is required');
  /* The pay texts are signed by whoever is reading them (sender-identity), never a fixed name. */
  return ok(await dayMoney(db, date, { sender: (actor && actor.identity) || 'BRAY' }));
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  if (!isDate(body.date)) return badRequest('date=YYYY-MM-DD is required');
  if (String(body.action || '') !== 'deposit') return badRequest('action=deposit is the only action here');
  const who = (actor && actor.identity) || 'operator';
  const ts = nowIso();

  const view = await dayMoney(db, body.date);
  const queued = view.cash.to_deposit.map((d) => d.id);
  const ids = Array.isArray(body.ids) && body.ids.length
    ? queued.filter((id) => body.ids.includes(id))
    : queued;
  if (!ids.length) return ok({ deposited: 0, amount_cents: 0, already: true, ...await after(db, body.date) });

  const amount = view.cash.to_deposit
    .filter((d) => ids.includes(d.id)).reduce((n, d) => n + Number(d.amount_cents || 0), 0);
  const stmt = depositStatement(db, { ids, ts, who, reference: String(body.reference || '').trim() || null });
  const res = await stmt.run();
  const moved = Number((res && res.meta && res.meta.changes) || 0);
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'CASH_DEPOSITED',
    entityType: 'cash_custody', entityId: ids[0] || newId('csh'),
    before: { open_rows: ids.length }, after: { deposited: moved, amount_cents: amount,
      reference: String(body.reference || '').trim() || null } }).catch(() => null);
  return ok({ deposited: moved, amount_cents: amount, already: moved === 0, ...await after(db, body.date) });
});

const after = async (db, date) => ({ day: await dayMoney(db, date) });
