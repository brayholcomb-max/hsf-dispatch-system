/* /api/operator/wood-type — WHICH WOOD IS GOING OUT (wood-type-1, owner 2026-10-24 9 AM).
 *
 * HSF sells normal wood and "Mexican wood" (bigger pieces: a Junior is 160 of them since rev 7, owner 11/1, 180 before; not 210; a
 * Sophomore 60, not 70; a Freshman 20 either way; the same prices). Most of the first day's orders
 * were Mexican. The owner sets which wood is going out on a day, once, and every order on that day
 * follows it unless the order sheet says otherwise for that one order (see _lib/wood-type.mjs).
 *
 *   GET  ?date=YYYY-MM-DD  -> { date, day: { wood_type, label, source }, default_wood_type,
 *                              wood_types: [{ wood_type, label, counts }], orders: { NORMAL: n, MEXICAN: n },
 *                              set_on_order: n }
 *   POST { date, wood_type: 'NORMAL' | 'MEXICAN' | null }   the day's wood (null = follow the default)
 *   POST { default_wood_type: 'NORMAL' | 'MEXICAN' }       the business default for days not set
 *
 * NOTHING HERE SENDS ANYTHING OR MOVES A SENT STOP. A day's wood is planner input (it changes a custom
 * order's share of a truck and every counted load's target), so an open plan goes stale and is worked
 * out again. A stop already sent keeps the wood it was approved with until the day is approved again,
 * and on a custom stop the driver can still say at the door which wood it is.
 */
import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { getActiveStandards, packagesFor, WOOD_TYPES, WOOD_LABELS } from '../../_lib/standards.mjs';
import { woodContext, setDayWood, setDefaultWood } from '../../_lib/wood-type.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function dayView(db, date) {
  const wood = await woodContext(db);
  const std = await getActiveStandards(db);
  const { results: orders = [] } = await db.prepare(
    `SELECT id, wood_type, planned_date, requested_date FROM orders
      WHERE COALESCE(planned_date, requested_date) = ? AND archived_at IS NULL
        AND order_status IN ('NEW','ACKNOWLEDGED','ASSIGNED')
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'`
  ).bind(date).all().catch(() => ({ results: [] }));
  const counts = { NORMAL: 0, MEXICAN: 0 };
  let setOnOrder = 0;
  for (const o of orders) {
    counts[wood.of(o)] += 1;
    if (wood.sourceOf(o) === 'ORDER') setOnOrder += 1;
  }
  const info = wood.dayInfo(date);
  return {
    date,
    day: { ...info, label: WOOD_LABELS[info.wood_type] },
    default_wood_type: wood.defaultWood,
    wood_types: WOOD_TYPES.map((w) => {
      const p = packagesFor(std, w);
      return { wood_type: w, label: WOOD_LABELS[w],
        counts: { FRESHMAN: p.FRESHMAN.count, SOPHOMORE: p.SOPHOMORE.count, JUNIOR: p.JUNIOR.count } };
    }),
    orders: counts,
    set_on_order: setOnOrder
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date');
  if (!DATE_RE.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');
  return ok(await dayView(db, date));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (!body || typeof body !== 'object') return badRequest('Body is not valid JSON');
  const who = (actor && actor.identity) || 'operator';
  if (body.default_wood_type !== undefined) {
    const r = await setDefaultWood(db, body.default_wood_type, who);
    if (!r.ok) return badRequest(r.error, { field: 'default_wood_type' });
    if (!body.date) return ok({ default_wood_type: r.default_wood_type });
  }
  const date = String(body.date || '');
  if (!DATE_RE.test(date)) return badRequest('date=YYYY-MM-DD is required');
  if (body.wood_type !== undefined) {
    const r = await setDayWood(db, date, body.wood_type, who);
    if (!r.ok) return badRequest(r.error, { field: 'wood_type' });
  }
  return ok({ ...(await dayView(db, date)),
    note: 'Stops already sent keep their wood until the day is approved again. A driver can still choose the wood at the door on a custom order.' });
});
