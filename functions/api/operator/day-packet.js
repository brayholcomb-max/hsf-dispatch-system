/* /api/operator/day-packet: THE DAY'S DRIVER GROUP TEXT AND LYLE'S TEXT, AS DRAFTS (owner-review-train-3).
 *
 *   GET  ?date=YYYY-MM-DD
 *        The packet for the day as sent: the two drafts (DRIVER_GROUP, LYLE), each with its message
 *        truth: plan_version, generated_at, state NOT_SENT | SENT | STALE_NEW_PLAN | PLAN_CHANGING,
 *        sent_by / sent_at, the previous sent text when the plan has changed since; each driver's line
 *        (times, equipment exception, readiness gaps); the optional weather line; the timeline.
 *        Reads only. HSF sends nothing.
 *
 *   POST { action: 'GENERATE', date }
 *        Store the drafts for the plan as sent (idempotent). plan.js does this after APPROVE & SEND; the
 *        Operator asks again when it finds no stored draft.
 *   POST { action: 'SENT', date, kind, fingerprint, text? }
 *        I SENT IT: the person says they sent this draft. COPY and OPEN MESSAGES never call this.
 *        Refused when the words changed since the sheet opened (STALE_DRAFT), when the text still says
 *        "(not in the plan yet)" (GAPS_REMAIN), or when the day changed and is not re-sent (PLAN_CHANGING).
 *   POST { action: 'EQUIPMENT', date, driver_id, hsf_wheelbarrow, hsf_strap, note? }
 *        "This driver has HSF's wheelbarrow / strap on this date." Changes the draft's words.
 *   POST { action: 'WEATHER', date, line }
 *        The optional weather line. Never blocks anything. */
import { handler, ok, badRequest, requireDb, readJson, fail } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { loadDayPacket, ensureDayPackets, markSent, setEquipment, setWeather } from '../../_lib/day-packet-store.mjs';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function packetResponse({ built, states }) {
  return {
    date: built.date, status: built.status, says: built.says || null, changes: built.changes || [],
    plan_version: built.plan_version, plan_kind: built.plan_kind || null, plan_kind_label: built.plan_kind_label || null,
    times_are_estimates: !!built.times_are_estimates,
    drivers: built.drivers || [], timeline: built.timeline || [], weather_line: built.weather_line || null,
    packets: states.kinds || {}, state: states.state, all_sent: !!states.all_sent,
    sends: 'NOTHING: these are drafts. HSF sends no text. COPY does not mean sent; I SENT IT does.'
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date');
  if (!DATE.test(String(date || ''))) return badRequest('date=YYYY-MM-DD is required');
  const loaded = await loadDayPacket(db, date, { env: context.env, requestUrl: context.request.url });
  return ok(packetResponse(loaded));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  const date = String(body.date || '');
  if (!DATE.test(date)) return badRequest('date=YYYY-MM-DD is required');
  const action = String(body.action || '').toUpperCase();
  const opts = { env: context.env, requestUrl: context.request.url };

  if (action === 'GENERATE') {
    const loaded = await loadDayPacket(db, date, opts);
    const res = await ensureDayPackets(db, date, { actor, loaded });
    const fresh = res.stored ? await loadDayPacket(db, date, opts) : loaded;
    return ok({ ...packetResponse(fresh), stored: res.stored });
  }
  if (action === 'SENT') {
    const r = await markSent(db, date, { kind: String(body.kind || '').toUpperCase(), fingerprint: body.fingerprint,
      text: typeof body.text === 'string' ? body.text : null, actor, opts });
    if (!r.ok) {
      const status = r.code === 'BAD_KIND' ? 400 : 409;
      return fail(status, r.code, r.says, r.states ? { states: r.states.kinds } : {});
    }
    return ok({ recorded: !r.already, already: !!r.already, sent: r.sent, packets: r.states.kinds, state: r.states.state, all_sent: !!r.states.all_sent });
  }
  if (action === 'EQUIPMENT') {
    const r = await setEquipment(db, date, { driverId: String(body.driver_id || ''), wheelbarrow: !!body.hsf_wheelbarrow,
      strap: !!body.hsf_strap, note: body.note, actor });
    if (!r.ok) return fail(404, r.code, r.says);
    return ok({ equipment: r.equipment, ...packetResponse(await loadDayPacket(db, date, opts)) });
  }
  if (action === 'WEATHER') {
    const r = await setWeather(db, date, { line: body.line, actor });
    return ok({ weather_line: r.line, ...packetResponse(await loadDayPacket(db, date, opts)) });
  }
  return badRequest('action must be GENERATE, SENT, EQUIPMENT or WEATHER');
});
