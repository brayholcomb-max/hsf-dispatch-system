/* /api/operator/notify-rules — the owner's say in what buzzes a phone (notify-lyle-1).
 *
 *   GET   → the rules, the catalogue of kinds (with who each lands on and the lock-screen words),
 *           whether quiet hours are holding things right now, whether this app can sign a push
 *           (and if not, exactly which secret is missing), and the last few ledger rows
 *   POST  { kinds?: { CATEGORY: { on?, to?, through_quiet? } }, quiet?: { on?, start?, end? } }
 *           → saved as a patch over the current rules; unknown kinds and bad times are dropped
 *
 * Either Operator identity may change them; every change is audited. Recipients of the Operator kinds can only
 * ever be Lyle (OPERATOR) and/or Bray (BRAY): nothing here can point one at a customer or a driver. The driver
 * kinds (driver_kinds, driver-push-1) have no recipient choice at all: each goes to the driver whose route it is. */
import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit, nowIso } from '../../_lib/db.mjs';
import { readRules, writeRules, NOTIFY_KINDS, TO_CHOICES, inQuiet, quietEndAfter, recipientsFor, LYLE_ONLY_KINDS, lyleHears,
  sendingReadiness, DRIVER_NOTIFY_KINDS } from '../../_lib/notify-rules.mjs';
import { driverWords } from '../../_lib/driver-notify.mjs';
import { addDays } from '../../_lib/business-date.mjs';
import { pushSentence } from '../../_lib/operator-events.mjs';

const WHO = { OPERATOR: 'Lyle', BRAY: 'Bray' };

async function view(context, db, identity) {
  const rules = await readRules(db);
  const now = Date.now();
  const quietNow = inQuiet(rules, now);
  const { results: recent = [] } = await db.prepare(
    `SELECT category, subject_type, sent_at, attempted, delivered, last_error, rounds, last_attempt_at
       FROM notification_sends ORDER BY COALESCE(last_attempt_at, sent_at) DESC LIMIT 8`
  ).all().catch(() => ({ results: [] }));
  return {
    identity,
    rules,
    to_choices: TO_CHOICES,
    /* new-order-push-1 (Lyle, 2026-11-02): his phone hears new orders and nothing else. Said once, at the top of the screen. */
    lyle_hears: [...LYLE_ONLY_KINDS],
    lyle_line: 'Lyle\u2019s phone gets new orders only. Every other alert goes to Bray.',
    kinds: NOTIFY_KINDS.map((k) => {
      const r = rules.kinds[k.category];
      const to = recipientsFor(rules, k.category, k.owner);
      return { category: k.category, label: k.label, card_owner: k.owner, card_owner_name: k.shared ? 'Lyle and Bray' : WHO[k.owner],
        urgent: k.urgent, on: r.on, to: r.to, through_quiet: r.through_quiet, lyle_may_hear: lyleHears(k.category),
        goes_to: to, goes_to_names: to.map((x) => WHO[x]),
        says: pushSentence(k.category, { delivery_date: '2026-10-10' }) };
    }),
    /* THE DRIVERS' OWN ALERTS (driver-push-1). Their own list, because their recipient is not a choice: each goes to
       the driver whose route it is, and only him. The owner can switch each off or let it through quiet hours. */
    driver_kinds: DRIVER_NOTIFY_KINDS.map((k) => {
      const r = rules.kinds[k.category];
      const w = driverWords(k.category, { routeDate: '2026-10-25', barnBy: 6 * 60 + 30, today: addDays('2026-10-25', -1) });
      return { category: k.category, label: k.label, on: r.on, through_quiet: r.through_quiet,
        goes_to: 'DRIVER', goes_to_names: ['the driver whose route it is'], says: w ? w.title + '. ' + w.body : null };
    }),
    quiet_now: quietNow,
    quiet_until: quietNow ? new Date(quietEndAfter(rules, now)).toISOString() : null,
    sending: sendingReadiness(context.env),
    recent_sends: recent
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  return ok(await view(context, db, (actor && actor.identity) || null));
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null || typeof body !== 'object') return badRequest('Body is not valid JSON');
  if (body.quiet && body.quiet.start !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quiet.start))) {
    return badRequest('Quiet hours start must be HH:MM');
  }
  if (body.quiet && body.quiet.end !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quiet.end))) {
    return badRequest('Quiet hours end must be HH:MM');
  }
  const before = await readRules(db);
  const who = (actor && actor.identity) || 'OPERATOR';
  const after = await writeRules(db, { kinds: body.kinds || {}, quiet: body.quiet || {} }, { actor: who, now: nowIso() });
  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'NOTIFY_RULES_SAVED',
    entityType: 'operator_settings', entityId: 'notify_rules',
    before: { kinds: before.kinds, quiet: before.quiet }, after: { kinds: after.kinds, quiet: after.quiet } });
  return ok({ saved: true, ...(await view(context, db, who)) });
});
