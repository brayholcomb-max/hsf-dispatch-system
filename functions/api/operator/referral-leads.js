/* /api/operator/referral-leads — THE FRIENDS A CUSTOMER SENT US (referral-followup-1, owner 2026-10-20).

   A customer asked for referrals (step 3 of the follow-up, or by the driver at the door) answers with names. Lyle types
   them on the customer's card ("They gave us names", POST /api/operator/comms { referral_leads }); each is a lead tied
   to the customer who sent it. This is the list of leads still to text, with the first text drafted and signed by
   whoever is looking. HSF never sends it: Lyle texts from his phone and taps I sent it.

     GET                                         -> { count, leads: [{ id, name, phone, referred_by, draft, ... }] }
     POST { lead_id, action: 'SENT', body_text } -> the lead is texted (closed, for Lyle and Bray both)
     POST { lead_id, action: 'SKIP' }            -> passed over, nothing sent */

import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { openLeads, closeLead } from '../../_lib/referral-followup.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const leads = await openLeads(db, { actor: actor && actor.identity });
  return ok({ count: leads.length, leads, sending: 'HSF sends nothing. Text them from your phone, then tap I sent it.' });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  if (!body.lead_id) return badRequest('lead_id is required');
  const action = String(body.action || '').toUpperCase();
  if (action !== 'SENT' && action !== 'SKIP') return badRequest('action must be SENT or SKIP');
  if (action === 'SENT' && !body.confirm_sent) return badRequest('confirm_sent is required — only record a text that actually went out');
  const r = await closeLead(db, { leadId: body.lead_id, action, bodyText: body.body_text || null,
    actorId: (actor && actor.identity) || 'operator' });
  if (!r.ok) return notFound(r.why);
  return ok({ ...r, message_sent_by_hsf: false });
});
