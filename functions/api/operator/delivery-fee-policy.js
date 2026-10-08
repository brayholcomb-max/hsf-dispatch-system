/* /api/operator/delivery-fee-policy
 *
 *   GET        the one config object (operator_settings key delivery_fee_policy), defaults filled in.
 *   PUT {...}  change any of its settings. Checked strictly: a value out of range is refused, never
 *              quietly kept. policy_version goes up when something changes.
 *
 * Changing it never re-prices an order that was already measured, quoted or accepted: a quote keeps
 * the snapshot of the policy it was made under, and the money path reads only the figure a person
 * recorded. */
import { handler, ok, badRequest, requireDb, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { audit } from '../../_lib/db.mjs';
import { readPolicy, writePolicy, validatePolicyPatch, DEFAULT_POLICY } from '../../_lib/delivery-fee-policy.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  return ok({ policy: await readPolicy(db), defaults: DEFAULT_POLICY });
});

export const onRequestPut = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const patch = body.policy && typeof body.policy === 'object' ? body.policy : body;
  const problems = validatePolicyPatch(patch);
  if (problems.length) return badRequest(problems.join(' '));
  const { policy, changed, previous } = await writePolicy(db, patch, { actor: actor.identity });
  if (changed) {
    await audit(db, { actorType: 'OPERATOR', actorId: actor.identity, action: 'DELIVERY_FEE_POLICY_CHANGED',
      entityType: 'setting', entityId: 'delivery_fee_policy', before: previous, after: policy });
  }
  return ok({ policy, changed });
});
