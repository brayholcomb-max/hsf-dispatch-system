/* /api/operator/push-test — prove the notification pipeline, or say exactly where it stops.
 *
 * P4, 2026-09-20. THE REPORT THIS EXISTS FOR: the owner tried the notification flow and nothing
 * arrived. The pipeline was not missing — VAPID signing, the notifier Worker on its cron, the
 * dedupe ledger and the service worker were all built and correct. What was missing was any way
 * to find that out. Production held ZERO push subscriptions while the Operator screen, reading
 * `Notification.permission === 'granted'` and nothing else, said NOTIFICATIONS ARE ON FOR THIS
 * PHONE — and offered only a button to turn them off. A dead end that reported success.
 *
 *   GET   → the state of every link in the chain, for this identity, honestly
 *   POST  → send one real push through the real path to this identity's phones
 *
 * WHAT "HONESTLY" MEANS HERE, and it is the whole point of the endpoint: HSF knows whether a push
 * service ACCEPTED a message. It does not know whether a phone displayed it, and it must never
 * say DELIVERED when all it has is a 201 from Apple. The two are reported as different facts.
 *
 * The test push is the same bodiless message as every other: there is no payload, so there is
 * nothing in it to leak onto a lock screen. See _lib/web-push.mjs.
 */
import { handler, ok, badRequest, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, audit } from '../../_lib/db.mjs';
import { sendPush, VAPID_PUBLIC_KEY, NOTIFICATION_TEXT } from '../../_lib/web-push.mjs';
import { PUSH, pushSentence } from '../../_lib/operator-events.mjs';
import { sendingReadiness, readRules, NOTIFY_KINDS, recipientsFor, inQuiet } from '../../_lib/notify-rules.mjs';
import { phoneAnswers } from '../../_lib/push-health.mjs';

/* Everything the server can say about whether this phone could ever be buzzed. The browser half —
   permission, service worker, the subscription object itself — is only knowable on the device, so
   the app fills that in beside this. Neither half alone is an answer. */
async function serverState(db, identity, deviceId = null) {
  const { results: subs = [] } = await db.prepare(
    `SELECT id, identity, operator_device_id, categories_json, active, created_at, last_used_at, last_error
       FROM push_subscriptions ORDER BY created_at DESC`
  ).all();
  const mine = subs.filter((s) => !identity || s.identity === identity);
  const active = mine.filter((s) => Number(s.active) === 1);
  /* ACCEPTED IS NOT ANSWERED (order-notify-1, Lyle 11/23): Apple took every new-order push for three days while
     Lyle's phone showed none of them. Whether each phone has been asking HSF for its alerts is the one fact on the
     server that says a phone is really hearing them (push-health.mjs). */
  const health = await phoneAnswers(db, active).catch(() => new Map());
  const devices = active.map((s) => {
    const h = health.get(s.id) || {};
    return {
      subscription_id: s.id, device_id: s.operator_device_id || null,
      this_device: !!deviceId && s.operator_device_id === deviceId,
      created_at: s.created_at, last_used_at: s.last_used_at || null,
      last_error: s.last_error || null,
      answered_at: h.answered_at || null, unanswered: h.unanswered || 0,
      unanswered_since: h.unanswered_since || null, silent: !!h.silent
    };
  });
  const here = devices.filter((d) => d.this_device);
  return {
    registered_here: mine.length,
    active_here: active.length,
    silent_here: devices.filter((d) => d.silent).length,
    /* THIS phone (the device token that asked), when it holds a subscription: silent if any of its subscriptions is. */
    this_phone: here.length ? {
      subscriptions: here.length,
      silent: here.some((d) => d.silent),
      answered_at: here.map((d) => d.answered_at).filter(Boolean).sort().pop() || null,
      unanswered: here.reduce((n, d) => n + d.unanswered, 0),
      unanswered_since: here.map((d) => d.unanswered_since).filter(Boolean).sort()[0] || null
    } : null,
    registered_any_identity: subs.length,
    active_any_identity: subs.filter((s) => Number(s.active) === 1).length,
    /* Named rather than dumped: an endpoint is a credential for talking to somebody's phone. */
    devices,
    vapid_public_key_configured: !!VAPID_PUBLIC_KEY
  };
}

export const onRequestGet = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const identity = (actor && actor.identity) || null;

  const server = await serverState(db, identity, (actor && actor.deviceId) || null);
  /* CAN THIS APP SIGN A PUSH, AND IF NOT, EXACTLY WHICH SECRET (notify-lyle-1). A boolean, never a
     value. The notifier Worker's own key is not visible from here and is reported as unknown. */
  const sending = sendingReadiness(context.env);
  server.signing_key_present = sending.pages_signing_key;
  const rules = await readRules(db);
  const mine = identity && identity !== 'ADMIN'
    ? NOTIFY_KINDS.filter((k) => recipientsFor(rules, k.category, k.owner).includes(identity)).map((k) => k.category)
    : NOTIFY_KINDS.filter((k) => rules.kinds[k.category] && rules.kinds[k.category].on).map((k) => k.category);
  const { results: recent = [] } = await db.prepare(
    `SELECT category, subject_id, sent_at, attempted, delivered, last_error, last_attempt_at
       FROM notification_sends ORDER BY sent_at DESC LIMIT 5`
  ).all().catch(() => ({ results: [] }));

  return ok({
    identity,
    server,
    recent_sends: recent,
    /* The sentence that would appear. Stated so a person can see there is nothing private in it. */
    message_text: NOTIFICATION_TEXT,
    /* OCP1: every alert HSF can send, as the lock screen would show it. Nothing else is ever sent. */
    alert_texts: Object.keys(PUSH).map((c) => ({ category: c, says: pushSentence(c, { delivery_date: '2026-09-26' }) })),
    sending,
    /* What this person's phone will be buzzed for, by the owner's rules, and whether quiet hours
       are holding the ordinary ones right now. */
    kinds_for_me: mine,
    quiet_now: inQuiet(rules, Date.now()),
    quiet: rules.quiet,
    /* The first thing in the way, in the order a person fixes them. */
    blocking: server.active_here === 0
      ? 'NO_SUBSCRIPTION_REGISTERED_FOR_THIS_IDENTITY'
      : (!sending.pages_signing_key ? 'NO_SIGNING_KEY_ON_PAGES'
        : ((server.this_phone && server.this_phone.silent) ? 'THIS_PHONE_NOT_ANSWERING' : null))
  });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context);
  if (denied) return denied;
  const db = requireDb(context.env);
  const identity = (actor && actor.identity) || null;

  const priv = context.env && context.env.HSF_VAPID_PRIVATE_KEY;
  if (!priv) {
    /* Pages does not hold the signing key today — the notifier Worker does. Saying so precisely
       beats a 500, and beats pretending the phone is at fault. */
    /* FAIL HONESTLY (notify-lyle-1): name the secret and where it goes. Every alert still waits on
       TODAY; only the buzz is missing. */
    const sending = sendingReadiness(context.env);
    return badRequest(
      'HSF cannot send notifications from this app yet: the signing key HSF_VAPID_PRIVATE_KEY is not ' +
      'set on the Cloudflare Pages project. The owner sets it once; until then everything still shows ' +
      'on TODAY, it just does not buzz this phone.',
      { reason: 'NO_SIGNING_KEY_ON_PAGES', missing: sending.missing,
        fix: 'npx wrangler pages secret put HSF_VAPID_PRIVATE_KEY --project-name=sop' });
  }

  const { results: subs = [] } = await db.prepare(
    `SELECT id, endpoint, p256dh, auth, identity FROM push_subscriptions
      WHERE active = 1` + (identity ? ` AND identity = ?` : '')
  ).bind(...(identity ? [identity] : [])).all();

  if (!subs.length) {
    return badRequest(
      'No phone is registered for alerts under this login, so there is nothing to send to. ' +
      'Open MORE → Notifications on the phone you want buzzed and turn them on there.',
      { reason: 'NO_SUBSCRIPTION', registered: 0 });
  }

  const ts = nowIso();
  /* The phone asks HSF what a push was about (sw.js → /api/push/latest). Said here first, so the
     answer to this one is the test sentence and not the newest real alert. */
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('push_test_last', ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                                    updated_by = excluded.updated_by`
  ).bind(JSON.stringify({ identity, at: ts }), ts, 'PUSH_TEST').run().catch(() => null);
  const results = [];
  for (const s of subs) {
    let r = null;
    try {
      r = await sendPush({
        subscription: { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        /* The same public key every real alert is signed with: a rotated pair is a binding, not a
           deploy, and a test that signed with a different key would prove nothing about them. */
        privateKeyD: priv, publicKey: (context.env && context.env.HSF_VAPID_PUBLIC_KEY) || VAPID_PUBLIC_KEY,
        subject: (context.env && context.env.HSF_VAPID_SUBJECT) || 'mailto:highschool.firewood@gmail.com'
      });
    } catch (e) {
      r = { ok: false, status: 0, error: String((e && e.message) || e) };
    }
    /* A push service that says the subscription is gone is a fact worth keeping: that phone will
       never be buzzed again until it re-subscribes, and the screen should stop claiming it can. */
    if (r && r.dead) {
      await db.prepare(`UPDATE push_subscriptions SET active = 0, last_error = ? WHERE id = ?`)
        .bind('Push service says this subscription is gone (' + (r.status || r.reason) + ')', s.id).run().catch(() => null);
    } else if (r && !r.ok) {
      await db.prepare(`UPDATE push_subscriptions SET last_error = ? WHERE id = ?`)
        .bind(String(r.error || r.reason || ('HTTP ' + r.status)).slice(0, 200), s.id).run().catch(() => null);
    } else if (r && r.ok) {
      await db.prepare(`UPDATE push_subscriptions SET last_used_at = ?, last_error = NULL WHERE id = ?`)
        .bind(ts, s.id).run().catch(() => null);
    }
    results.push({ subscription_id: s.id, accepted: !!(r && r.ok), status: (r && r.status) || 0,
      gone: !!(r && r.dead),
      error: r && !r.ok ? String(r.error || r.reason || ('HTTP ' + r.status)).slice(0, 200) : null });
  }

  const accepted = results.filter((x) => x.accepted).length;
  await audit(db, {
    actorType: 'OPERATOR', actorId: identity || 'operator', action: 'PUSH_TEST_SENT',
    entityType: 'push_subscription', entityId: null,
    after: { phones: results.length, accepted }
  });

  return ok({
    phones: results.length,
    accepted,
    results,
    /* THE PRECISE WORD. A push service accepting a message is not a phone showing it, and this
       endpoint will not claim the second from evidence of the first. */
    says: accepted
      ? 'Sent to ' + accepted + ' phone' + (accepted === 1 ? '' : 's') +
        '. The push service accepted it — that is not the same as your phone showing it, so ' +
        'check the phone.'
      : 'Nothing was accepted. See the reason against each phone.',
    delivered_proof: false
  });
});
