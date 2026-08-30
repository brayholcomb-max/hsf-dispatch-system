/* /api/operator/standards
     GET  — the active revision: the few numbers the operator may edit, plus
            every value DERIVED from them (Senior, custom curve, Better Value,
            dumped totals, recheck tolerance). Nothing derived is stored.
     POST — save a change. Creates a NEW revision; older revisions stay readable
            so stops approved under them keep pricing correctly. */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { getActiveStandards, deriveStandards, saveStandards } from '../../_lib/standards.mjs';
import { OPERATOR_ACTOR } from '../../_lib/auth.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const std = await getActiveStandards(db);
  const { results: history = [] } = await db.prepare(
    `SELECT rev, note, created_at, created_by, active FROM standards_revisions ORDER BY rev DESC LIMIT 20`
  ).all();
  return ok({ standards: deriveStandards(std), history });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  let std;
  try {
    std = await saveStandards(db, body, { type: OPERATOR_ACTOR, id: (actor && actor.identity) || 'operator' });
  } catch (err) {
    return badRequest(err.message);
  }
  return ok({ standards: deriveStandards(std) });
});
