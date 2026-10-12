/* WHAT A CUSTOMER SAID ABOUT BEING TEXTED, AS RECORDED (customer-messaging-1).
   contact_consent_events (0078) holds STOP / wrong number (ALL_TEXT) and "not interested"
   (MARKETING_TEXT). Nothing here infers consent: the latest recorded event per phone and scope wins.
   Shared by the customer-message queue and the follow-up queue, so the TODAY card's count and the
   list it opens can never disagree about who is owed a text. */
import { normalizePhone } from './canonical.mjs';

/* Promotional messages: a "not interested" (MARKETING_TEXT opt-out) suppresses these and nothing
   else. A literal STOP or a wrong number (ALL_TEXT) suppresses every message. */
export const PROMOTIONAL = new Set(['REORDER', 'REORDER_FOLLOW_UP']);

/* CONSENT AS RECORDED, never inferred: the latest event per phone and scope wins. */
export function consentByPhone(rows) {
  const out = new Map();
  for (const r of (rows || []).slice().sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)))) {
    const k = r.phone_key;
    const cur = out.get(k) || { all: null, marketing: null };
    const action = String(r.action || '').toUpperCase();
    const scope = String(r.scope || '').toUpperCase();
    if (action === 'WRONG_NUMBER') { cur.all = 'WRONG_NUMBER'; cur.marketing = 'WRONG_NUMBER'; }
    else if (action === 'OPT_OUT') {
      if (scope === 'ALL_TEXT') { cur.all = 'STOP'; cur.marketing = 'STOP'; } else cur.marketing = 'NOT_INTERESTED';
    } else if (action === 'OPT_IN_WRITTEN') {
      if (scope === 'ALL_TEXT') { cur.all = null; cur.marketing = null; } else cur.marketing = null;
    }
    out.set(k, cur);
  }
  return out;
}
export function suppressionFor(consent, phone, type) {
  const k = normalizePhone(phone || '');
  const c = k && k.length === 10 ? consent.get(k) : null;
  if (!c) return null;
  if (c.all) return c.all === 'WRONG_NUMBER' ? 'WRONG NUMBER' : 'THEY SAID STOP';
  if (PROMOTIONAL.has(type) && c.marketing) return c.marketing === 'NOT_INTERESTED' ? 'NOT INTERESTED' : 'THEY SAID STOP';
  return null;
}


/* Every recorded consent event, for consentByPhone. */
export async function readConsent(db) {
  const { results = [] } = await db.prepare(
    `SELECT phone_key, scope, action, occurred_at FROM contact_consent_events
      WHERE data_mode = 'PRODUCTION'`).all().catch(() => ({ results: [] }));
  return consentByPhone(results);
}
