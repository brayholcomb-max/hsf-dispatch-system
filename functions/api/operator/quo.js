/* /api/operator/quo — SENDING THROUGH QUO, AND WHAT CAME BACK (quo-send-1, owner 2026-10-29).
 *
 *   GET                                   { status: connected?, the HSF inbox, replies on? } and nothing secret
 *   GET ?view=inbox                       + unread replies and undelivered sends (TODAY's cards open this)
 *   POST { action: 'send', key, text | parts, draft_version, client_send_id, override_hours?, resolve_unknown? }
 *        ONE owed customer message, exactly these words, through Quo; then recorded as sent by the endpoint I SENT IT
 *        uses (quo-send.mjs). SEND ALL on the phone is this, once per message, one at a time, after the owner has read
 *        every text and confirmed once.
 *   POST { action: 'retry', retry_of, client_send_id, override_hours? }   send an undelivered text again
 *   POST { action: 'put_away', id }                                      an undelivered text nobody will resend
 *   POST { action: 'group', date, scope: TEAM|EVERYONE, text, client_send_id, override_hours? }
 *        the ONE driver group text as a Quo group message (Quo takes at most 10 numbers), then recorded exactly as
 *        I SENT IT records it (outreach group_sent)
 *   POST { action: 'read', ids: [...] }                                  replies read
 *   POST { action: 'test_setup', connected, fail, unknown }             test controls only: the stub's switches
 *
 * NEVER AUTOMATIC. Every send here is a person's tap after seeing the words. Nothing in HSF calls this on its own. */

import { handler, ok, fail, badRequest, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso } from '../../_lib/db.mjs';
import { quoStatus, quoSendText, toE164, lintText, outsideHours, hoursCheck, HOURS_WORDS, MAX_GROUP, TEST_FROM } from '../../_lib/quo.mjs';
import { quoSendMessage, quoRetry, wordsRefusal } from '../../_lib/quo-send.mjs';
import { unreadReplies, undeliveredSends, markRead, putAway } from '../../_lib/quo-inbox.mjs';
import { outreachView, recordOutreach } from '../../_lib/outreach.mjs';
import { newId } from '../../_lib/db.mjs';

const answer = (r) => (r && r.refused ? fail(409, r.code, r.words, r) : ok(r));

export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;
  const status = await quoStatus(context.env, db);
  const view = new URL(context.request.url).searchParams.get('view');
  if (view !== 'inbox') return ok({ status });
  const [replies, undelivered] = await Promise.all([unreadReplies(db), undeliveredSends(db)]);
  return ok({ status, replies, undelivered });
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  const by = (actor && actor.identity) || 'OPERATOR';
  const action = String(body.action || 'send');

  if (action === 'test_setup') {
    if (!testControlsEnabled(context.env)) return new Response('Not found', { status: 404 });
    const value = { connected: !!body.connected, fail: body.fail || [], unknown: body.unknown || [], outbox: body.keep_outbox ? undefined : [] };
    const cur = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'quo_test'`).first().catch(() => null);
    if (body.keep_outbox && cur) { try { value.outbox = JSON.parse(cur.value_json).outbox || []; } catch { value.outbox = []; } }
    await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('quo_test', ?, ?, 'TEST')
                       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .bind(JSON.stringify(value), nowIso()).run();
    return ok({ quo_test: value, from: TEST_FROM });
  }
  if (action === 'send') return answer(await quoSendMessage(context, db, actor, body));
  if (action === 'retry') return answer(await quoRetry(context, db, actor, body));
  if (action === 'read') return ok({ read: await markRead(db, body.ids, by) });
  if (action === 'put_away') return ok({ put_away: await putAway(db, body.id, by) });
  if (action === 'lint') {
    /* What the screen shows before SEND: the words' problems, the plain-character version, the split. Sends nothing. */
    const l = lintText(String(body.text || ''), actor);
    /* `clean`, never `ok`: the envelope's own ok must stay true for an answer that is not an error. */
    return ok({ clean: l.ok, problems: l.problems, plain: l.plain, split: l.split });
  }
  if (action === 'group') return answer(await groupSend(context, db, actor, body));
  return badRequest('action must be send, retry, put_away, read, lint or group');
});

/* THE DRIVER GROUP TEXT THROUGH QUO. One message to everyone on the list the server builds (outreach.mjs groupRound),
   never a client's list, then the same record I SENT IT makes. */
async function groupSend(context, db, actor, body) {
  const refuse = (code, words, extra = {}) => ({ refused: true, code, words, ...extra });
  const status = await quoStatus(context.env, db);
  if (!status.connected) return refuse('NOT_CONNECTED', status.why_not || 'Quo not connected yet');
  const date = String(body.date || '');
  const scope = String(body.scope || '').toUpperCase();
  const clientId = String(body.client_send_id || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !['TEAM', 'EVERYONE'].includes(scope)) return refuse('BAD_REQUEST', 'date and scope (TEAM or EVERYONE) are required');
  if (!/^[A-Za-z0-9_\-:.]{8,80}$/.test(clientId)) return refuse('BAD_KEY', 'client_send_id is required');
  const prior = await db.prepare(`SELECT * FROM quo_sends WHERE client_send_id = ?`).bind(clientId).first().catch(() => null);
  if (prior && prior.state === 'SENT') return { sent: true, recorded: true, already: true, quo_ids: [prior.quo_message_id] };

  const gv = await outreachView(db, date);
  const g = gv.group_round && gv.group_round[scope.toLowerCase()];
  if (!g || !g.recipients || !g.recipients.length) return refuse('NOBODY', 'There is nobody on that list.');
  if (g.sent) return refuse('ALREADY_SENT', 'This group text is already recorded as sent.');
  if (scope === 'EVERYONE' && !g.offered) return refuse('NOT_SHORT', 'Everyone else is asked only when the team has been asked and the day is still short.');
  const text = String(body.text || '').trim();
  if (text !== String(g.message || '').trim()) {
    return refuse('FACTS_CHANGED', 'The group text changed since you opened it. Look at the new words, then send.', { message: g.message });
  }
  const noNumber = g.recipients.filter((r) => !toE164(r.phone));
  if (noNumber.length) {
    return refuse('NO_PHONE', 'No number HSF can text for ' + noNumber.map((r) => r.name).join(', ') + '. Add it, or use TEXT THE ' + scope + '.');
  }
  if (g.recipients.length > MAX_GROUP) {
    return refuse('GROUP_TOO_BIG', 'Quo sends a group text to at most ' + MAX_GROUP + ' numbers, and this list has ' + g.recipients.length +
      '. Use TEXT THE ' + (scope === 'TEAM' ? 'TEAM' : 'REST') + ' and send it from your phone.');
  }
  const words = wordsRefusal([text], actor);
  if (words) return words;
  const hours = hoursCheck(context.env, context.request);
  if (hours.judge && outsideHours(hours.now) && body.override_hours !== true) {
    return refuse('OUTSIDE_HOURS', HOURS_WORDS + '. It is too early or too late to text the drivers.', { can_override: true });
  }
  const to = g.recipients.map((r) => toE164(r.phone));
  const guard = 'GROUP:' + date + ':' + scope;
  const live = await db.prepare(`SELECT * FROM quo_sends WHERE guard_key = ? AND state IN ('PENDING','SENT_UNRECORDED','UNKNOWN')`).bind(guard).first();
  const id = newId('qs'), ts = nowIso();
  let quoId = live ? live.quo_message_id : null;
  let wentOut = !!(live && live.state === 'SENT_UNRECORDED');
  let rowId = live ? live.id : id;
  if (live && live.state !== 'SENT_UNRECORDED') {
    if (body.resolve_unknown === 'NOT_SENT') {
      await db.prepare(`UPDATE quo_sends SET state = 'FAILED', error_code = 'OWNER_SAID_NOT_SENT', updated_at = ? WHERE id = ?`).bind(ts, live.id).run();
    } else if (body.resolve_unknown === 'SENT') {
      await db.prepare(`UPDATE quo_sends SET state = 'SENT_UNRECORDED', updated_at = ? WHERE id = ?`).bind(ts, live.id).run();
      wentOut = true;
    } else {
      return refuse(live.state === 'PENDING' ? 'IN_PROGRESS' : 'SEND_UNKNOWN', live.state === 'PENDING'
        ? 'This group text is being sent right now.' : 'HSF could not tell whether Quo sent the group text. Look in Quo, then say whether it went.');
    }
    rowId = body.resolve_unknown === 'SENT' ? live.id : id;
  }
  if (!wentOut) {
    try {
      await db.prepare(`INSERT INTO quo_sends (id, client_send_id, guard_key, message_key, type, part_index, parts_total, to_json, from_number,
                          body_text, state, actor_id, created_at, updated_at) VALUES (?,?,?,?, 'DRIVER_GROUP', 0, 1, ?,?,?, 'PENDING', ?,?,?)`)
        .bind(id, clientId, guard, guard, JSON.stringify(to), status.from, text, (actor && actor.identity) || 'OPERATOR', ts, ts).run();
    } catch (e) {
      if (/UNIQUE|constraint/i.test(String(e && e.message))) return refuse('IN_PROGRESS', 'This group text is already being sent.');
      throw e;
    }
    rowId = id;
    const r = await quoSendText(context.env, db, { to, content: text, from: status.from });
    if (!r.ok) {
      await db.prepare(`UPDATE quo_sends SET state = ?, error_code = ?, error_text = ?, updated_at = ? WHERE id = ?`)
        .bind(r.unknown ? 'UNKNOWN' : 'FAILED', r.code || null, r.error || null, nowIso(), id).run();
      return refuse(r.unknown ? 'SEND_UNKNOWN' : 'QUO_REFUSED', r.unknown ? r.error + '. Look in Quo before sending again.' : 'Quo did not send it: ' + r.error);
    }
    quoId = r.id;
    await db.prepare(`UPDATE quo_sends SET state = 'SENT_UNRECORDED', quo_message_id = ?, updated_at = ? WHERE id = ?`).bind(r.id, nowIso(), id).run();
  }
  try {
    await recordOutreach(db, { date, action: 'group_sent', scope, actor: (actor && actor.identity) || 'operator' });
  } catch (e) {
    return { sent: true, recorded: false, code: 'NOT_RECORDED', quo_ids: [quoId],
      words: 'Sent with Quo, but HSF could not record it: ' + String(e && e.message || e) + '. Tap I SENT IT.' };
  }
  await db.prepare(`UPDATE quo_sends SET state = 'SENT', updated_at = ? WHERE id = ?`).bind(nowIso(), rowId).run();
  return { sent: true, recorded: true, quo_ids: [quoId], recipients: to.length };
}
