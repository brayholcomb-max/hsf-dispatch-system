/* THE DAY PACKET'S MEMORY: WHICH DRAFT, FROM WHICH PLAN, AND WHETHER A PERSON SENT IT
 * (owner-review-train-3; migration 0094).
 *
 * THE LIFECYCLE, per kind (DRIVER_GROUP, LYLE), per delivery date:
 *
 *   1. APPROVE & SEND succeeds. plan.js calls ensureDayPackets(): the two drafts are built from the
 *      plan that was just committed and stored NOT_SENT with the plan version and generated_at. A draft
 *      that cannot be stored never fails the approval: the Operator builds the same draft on demand.
 *   2. COPY / OPEN MESSAGES change nothing here. A person sends the text from their own phone.
 *   3. I SENT IT (markSent) writes status SENT with sent_by, sent_at and the exact words. Written once
 *      per (date, kind, fingerprint): a second tap is a no-op that says so. Same semantics as the
 *      customer-message send log (communication_events): explicit only, honest time, body as sent.
 *   4. The plan changes in a way that changes the draft's words (a time, the order, a reload, a driver,
 *      an equipment exception). The stored SENT row is NOT rewritten: it is the record of what was
 *      sent. packetStates() reports STALE_NEW_PLAN beside it with the regenerated draft, NOT SENT.
 *      For the crew text "changes the words" means its material (a barn time, a stop, a reload, gear, not
 *      needed), never a drifting estimate, and the draft offered is only what changed (crew-text-1).
 *      Nothing is ever sent for the person, and the old text is never called current.
 *   5. While the day has changed since it was sent and the updated routes are not sent yet
 *      (repairSignals), the state is PLAN_CHANGING: no draft is offered, because it would describe
 *      routes the drivers will not drive.
 *
 * packetStates() is pure over (built packet, stored rows). The writers are small and each refuses
 * what it cannot stand behind. */
import { newId, nowIso, audit } from './db.mjs';
import { GAP, KINDS, KIND_WORDS, WEATHER_KEY, dayPacketFacts, buildDayPacket, crewUpdateText, isCrewText } from './day-packet.mjs';

export const STATES = Object.freeze({
  NO_ROUTES: 'NO_ROUTES',
  NOT_SENT: 'NOT_SENT',
  SENT: 'SENT',
  STALE_NEW_PLAN: 'STALE_NEW_PLAN',
  PLAN_CHANGING: 'PLAN_CHANGING'
});
export const STATE_WORDS = Object.freeze({
  NOT_SENT: 'NOT SENT',
  SENT: 'SENT',
  STALE_NEW_PLAN: 'STALE, NEW PLAN',
  PLAN_CHANGING: 'PLAN CHANGED, NOT SENT YET',
  NO_ROUTES: 'NO ROUTES SENT YET'
});

export async function readPacketRows(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT id, delivery_date, kind, plan_version, fingerprint, text, generated_at, generated_by, status,
            sent_at, sent_by, sent_text, superseded_at
       FROM day_packets
      WHERE delivery_date = ? AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION'
      ORDER BY generated_at ASC, rowid ASC`
  ).bind(date).all().catch(() => ({ results: [] }));
  return results;
}

const sentView = (r) => r ? { id: r.id, plan_version: r.plan_version, fingerprint: r.fingerprint, sent_at: r.sent_at, sent_by: r.sent_by,
  text: r.sent_text || r.text, generated_at: r.generated_at } : null;

/* PURE. One state per kind from what is built now and what is stored.
 *   SENT            the latest sent row has the day's current fingerprint: those words are still true.
 *   STALE_NEW_PLAN  something was sent, the day's words have changed since: the old record is kept as
 *                   `previous_sent`, the draft is the regenerated one and is NOT SENT.
 *   PLAN_CHANGING   the day moved after it was sent and the new routes are not sent yet: no draft.
 *   NOT_SENT        nothing for these words was ever sent. `persisted` says whether the draft is stored. */
export function packetStates(built, rows) {
  if (!built || built.status === 'NO_ROUTES') return { date: built && built.date, state: STATES.NO_ROUTES, kinds: {}, all_sent: false };
  const changing = built.status === 'PLAN_CHANGED';
  const kinds = {};
  for (const kind of KINDS) {
    const t = built.texts[kind];
    const mine = rows.filter((r) => r.kind === kind);
    const sentRows = mine.filter((r) => r.status === 'SENT');
    const latestSent = sentRows[sentRows.length - 1] || null;
    const matching = mine.find((r) => r.fingerprint === t.fingerprint) || null;
    const persistedDraft = mine.filter((r) => r.status === 'NOT_SENT' && r.fingerprint === t.fingerprint && !r.superseded_at).pop() || null;
    let state, draft = null, sent = null, previous = null;
    if (changing) {
      state = STATES.PLAN_CHANGING;
      previous = sentView(latestSent);
    } else if (sentRows.some((r) => r.fingerprint === t.fingerprint)) {
      /* Words that were sent and are the day's words again (a change undone) are still true. */
      state = STATES.SENT; sent = sentView(sentRows.filter((r) => r.fingerprint === t.fingerprint).pop());
    } else if (kind === 'DRIVER_GROUP' && latestSent && !isCrewText(latestSent.text) && latestSent.plan_version === built.plan_version) {
      /* A crew text sent in the older format (before crew-text-1) has a fingerprint over different words. For the
         same plan version it is still what the drivers were told; re-asking for it would be one more needless text. */
      state = STATES.SENT; sent = sentView(latestSent);
    } else if (latestSent) {
      state = STATES.STALE_NEW_PLAN; previous = sentView(latestSent);
      /* The crew hears only what changed (crew-text-1): the drivers whose barn time or stops moved, and anyone
         who is not needed any more. `text` on the row is the full draft that was sent, whatever was edited. */
      const words = kind === 'DRIVER_GROUP' ? crewUpdateText(built.date, latestSent.text, t.text) : t.text;
      draft = { text: words, fingerprint: t.fingerprint, changes_only: words !== t.text, plan_version: built.plan_version, generated_at: persistedDraft ? persistedDraft.generated_at : null,
        persisted: !!persistedDraft, gaps: t.gaps };
    } else {
      state = STATES.NOT_SENT;
      draft = { text: t.text, fingerprint: t.fingerprint, plan_version: built.plan_version, generated_at: persistedDraft ? persistedDraft.generated_at : (matching ? matching.generated_at : null),
        persisted: !!persistedDraft, gaps: t.gaps };
    }
    kinds[kind] = { kind, words: KIND_WORDS[kind], state, state_words: STATE_WORDS[state], fingerprint: t.fingerprint,
      draft, sent, previous_sent: previous, gaps: t.gaps, extra: kind === 'LYLE' ? { owner_out: t.owner_out || null, staged: t.staged || [] } : null };
  }
  const all = KINDS.every((k) => kinds[k].state === STATES.SENT);
  const anyStale = KINDS.some((k) => kinds[k].state === STATES.STALE_NEW_PLAN);
  return { date: built.date, state: changing ? STATES.PLAN_CHANGING : (all ? STATES.SENT : (anyStale ? STATES.STALE_NEW_PLAN : STATES.NOT_SENT)),
    kinds, all_sent: all && !changing, plan_version: built.plan_version };
}

/* Build the packet and its states for one date: the single read path for the endpoint, the cycle and plan.js. */
export async function loadDayPacket(db, date, opts = {}) {
  /* The stored packet rows are asked beside the facts (today-speed-2); a day with no routes ignores them, as before. */
  const rowsP = readPacketRows(db, date);
  rowsP.catch(() => {});
  const facts = await dayPacketFacts(db, date, opts);
  const built = buildDayPacket(facts);
  const rows = built.status === 'NO_ROUTES' ? [] : await rowsP;
  return { built, rows, states: packetStates(built, rows) };
}

/* Store the drafts that are not stored yet. Idempotent: a draft whose words are already on file (sent or
   not) is left alone; an older unsent draft of the same kind is marked superseded. Never throws into a
   caller that must not fail (plan.js wraps it anyway). */
export async function ensureDayPackets(db, date, { actor = null, opts = {}, loaded = null } = {}) {
  const { built, rows } = loaded || await loadDayPacket(db, date, opts);
  if (built.status !== 'CURRENT') return { stored: 0, reason: built.status };
  const by = (actor && actor.identity) || 'operator';
  const ts = nowIso();
  let stored = 0;
  for (const kind of KINDS) {
    const t = built.texts[kind];
    if (rows.some((r) => r.kind === kind && r.fingerprint === t.fingerprint)) continue;
    const stmts = [db.prepare(
      `UPDATE day_packets SET superseded_at = ? WHERE delivery_date = ? AND kind = ? AND status = 'NOT_SENT' AND superseded_at IS NULL`
    ).bind(ts, date, kind),
    db.prepare(
      `INSERT INTO day_packets (id, delivery_date, kind, plan_version, fingerprint, text, generated_at, generated_by, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NOT_SENT')`
    ).bind(newId('dpk'), date, kind, built.plan_version, t.fingerprint, t.text, ts, by)];
    await db.batch(stmts);
    stored += 1;
  }
  return { stored };
}

/* I SENT IT. The person says they sent this draft; HSF records it and nothing else happens.
 * Refuses (with a reason a screen can show) when:
 *   NO_ROUTES / PLAN_CHANGING   there is no current draft to have sent;
 *   STALE_DRAFT                 the words changed since the person opened the sheet (fingerprint differs);
 *   GAPS_REMAIN                 the text still says "(not in the plan yet)": it was not sent as is. */
export async function markSent(db, date, { kind, fingerprint, text = null, actor, opts = {} }) {
  if (!KINDS.includes(kind)) return { ok: false, code: 'BAD_KIND', says: 'kind must be ' + KINDS.join(' or ') };
  const loaded = await loadDayPacket(db, date, opts);
  const { built, rows } = loaded;
  if (built.status === 'NO_ROUTES') return { ok: false, code: 'NO_ROUTES', says: built.says };
  if (built.status === 'PLAN_CHANGED') return { ok: false, code: 'PLAN_CHANGING', says: built.says };
  const t = built.texts[kind];
  if (String(fingerprint || '') !== t.fingerprint) {
    return { ok: false, code: 'STALE_DRAFT', says: 'The plan changed since you opened this. Here is the new draft; nothing was recorded.', states: packetStates(built, rows) };
  }
  /* No words from the screen: what was offered (for a stale crew text, only what changed). */
  const offered = (packetStates(built, rows).kinds[kind] || {}).draft;
  const words = String(text === null || text === undefined || text === '' ? (offered ? offered.text : t.text) : text).trim();
  if (!words) return { ok: false, code: 'EMPTY', says: 'There is no text to record.' };
  if (words.includes(GAP)) {
    return { ok: false, code: 'GAPS_REMAIN', says: 'The text still says ' + GAP + '. Fix the plan, or take that part out of the text, then tell HSF you sent it.' };
  }
  const already = rows.find((r) => r.kind === kind && r.status === 'SENT' && r.fingerprint === t.fingerprint);
  if (already) return { ok: true, already: true, sent: sentView(already), states: packetStates(built, rows) };
  const by = (actor && actor.identity) || 'operator';
  const ts = nowIso();
  const draft = rows.filter((r) => r.kind === kind && r.status === 'NOT_SENT' && r.fingerprint === t.fingerprint).pop() || null;
  try {
    if (draft) {
      await db.prepare(`UPDATE day_packets SET status = 'SENT', sent_at = ?, sent_by = ?, sent_text = ?, superseded_at = NULL WHERE id = ? AND status = 'NOT_SENT'`)
        .bind(ts, by, words, draft.id).run();
    } else {
      await db.prepare(
        `INSERT INTO day_packets (id, delivery_date, kind, plan_version, fingerprint, text, generated_at, generated_by, status, sent_at, sent_by, sent_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SENT', ?, ?, ?)`
      ).bind(newId('dpk'), date, kind, built.plan_version, t.fingerprint, t.text, ts, by, ts, by, words).run();
    }
  } catch (e) {
    /* The unique index: another phone recorded the same words first. That is the same fact. */
    if (!/UNIQUE|constraint/i.test(String((e && e.message) || e))) throw e;
  }
  await audit(db, { actorType: 'OPERATOR', actorId: by, action: 'DAY_PACKET_SENT', entityType: 'day_packet', entityId: date + ':' + kind,
    after: { kind, plan_version: built.plan_version, fingerprint: t.fingerprint } }).catch(() => null);
  const fresh = await readPacketRows(db, date);
  return { ok: true, already: false, sent: sentView(fresh.filter((r) => r.kind === kind && r.status === 'SENT').pop()), states: packetStates(built, fresh) };
}

/* THE EQUIPMENT EXCEPTION: "this driver has HSF's wheelbarrow / strap on this date". Both off and no
   note removes it. Returns the stored row (or null). */
export async function setEquipment(db, date, { driverId, wheelbarrow = false, strap = false, note = null, actor }) {
  const d = await db.prepare(`SELECT id FROM drivers WHERE id = ?`).bind(driverId).first().catch(() => null);
  if (!d) return { ok: false, code: 'NO_DRIVER', says: 'That driver is not on file.' };
  const n = note === null || note === undefined ? null : String(note).replace(/[—–]/g, ',').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
  const by = (actor && actor.identity) || 'operator';
  if (!wheelbarrow && !strap) {
    await db.prepare(`DELETE FROM day_packet_equipment WHERE delivery_date = ? AND driver_id = ?`).bind(date, driverId).run();
    return { ok: true, equipment: null };
  }
  await db.prepare(
    `INSERT INTO day_packet_equipment (id, delivery_date, driver_id, hsf_wheelbarrow, hsf_strap, note, updated_at, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(delivery_date, driver_id) DO UPDATE SET hsf_wheelbarrow = excluded.hsf_wheelbarrow, hsf_strap = excluded.hsf_strap,
       note = excluded.note, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(newId('dpe'), date, driverId, wheelbarrow ? 1 : 0, strap ? 1 : 0, n, nowIso(), by).run();
  return { ok: true, equipment: { driver_id: driverId, hsf_wheelbarrow: !!wheelbarrow, hsf_strap: !!strap, note: n } };
}

/* THE WEATHER LINE: optional, editable, owned by the person. HSF has no reliable weather source in code, so it
   never fetches one. An empty line removes it. Never blocks anything. */
export async function setWeather(db, date, { line, actor }) {
  const l = String(line === null || line === undefined ? '' : line).replace(/[—–]/g, ',').replace(/\s+/g, ' ').trim().slice(0, 160);
  const by = (actor && actor.identity) || 'operator';
  if (!l) { await db.prepare(`DELETE FROM operator_settings WHERE key = ?`).bind(WEATHER_KEY(date)).run(); return { ok: true, line: null }; }
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
  ).bind(WEATHER_KEY(date), JSON.stringify({ line: l }), nowIso(), by).run();
  return { ok: true, line: l };
}
