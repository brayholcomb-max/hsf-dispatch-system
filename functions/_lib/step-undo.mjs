/* A DRIVER CAN TAKE BACK A ONE-WAY TAP (driver-undo-1, owner Bray, Sun 2026-11-22 12:25 PM).

   "Ansel is at the Sudbury's house... nobody is answering. He didn't get the chance to send a text to him because he
   accidentally hit that he sent it, and he wasn't able to go back." Several stop taps moved the phone on with no way
   back: "I sent it. Start driving", "I'm parked", "Start unloading". On the phone each now has a way back; HERE the
   take-back is recorded as what it is.

   THE HISTORY IS NEVER REWRITTEN. completion_events is append-only evidence. A take-back is one more event, UNDO, whose
   payload names the tap it takes back ({ undoes: 'ETA_SENT', undoes_event_id: '<that event's id>' }). The tap it names
   stays in the table, exactly as it arrived; a reader that cares ("what was the customer told?") skips an event an UNDO
   names (notUndoneSql below). Readers that only ask "did anyone touch this stop" keep counting it: somebody did.

   ONLY UNTIL THE WOOD IS DELIVERED. Once a DELIVERED or COMPLETE is recorded for the stop (or the stop is COMPLETE),
   an UNDO is refused with retry:false (UNDO_TOO_LATE). The phone never offers one by then; this is the guard for a
   phone that does anyway. Money, the count and the delivery have their own correction paths (CORRECTION, the
   Operator's balance tools); UNDO never touches them, and it has no side effects at all. */

/* The taps that can be taken back. Each is a coaching / customer-contact fact with no side effects of its own. */
export const UNDOABLE_TYPES = ['ETA_SENT', 'STARTED_DRIVING', 'PARKED', 'ARRIVED', 'UNLOAD_STARTED'];

/* After these, the stop's taps stand. */
export const UNDO_CLOSING_TYPES = ['DELIVERED', 'COMPLETE'];

/* What the phone sent, read once. { error } when it cannot be an UNDO. */
export function readUndo(payload) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const undoes = String(p.undoes || '').toUpperCase().trim();
  if (!UNDOABLE_TYPES.includes(undoes)) {
    return { error: 'UNDO_NOT_ALLOWED', message: 'That step cannot be undone from the phone. Call the office.' };
  }
  const id = p.undoes_event_id === null || p.undoes_event_id === undefined ? '' : String(p.undoes_event_id).trim();
  return { undoes, undoesEventId: id || null };
}

/* True when the stop is past the point a tap can be taken back. */
export async function undoTooLate(db, stopId, stopStatus) {
  if (String(stopStatus || '').toUpperCase() === 'COMPLETE') return true;
  const row = await db.prepare(
    `SELECT 1 AS x FROM completion_events WHERE route_stop_id = ? AND event_type IN (${UNDO_CLOSING_TYPES.map(() => '?').join(', ')}) LIMIT 1`
  ).bind(stopId, ...UNDO_CLOSING_TYPES).first();
  return !!row;
}

/* SQL: "this completion_events row (alias) has not been taken back". For readers of what a tap SAID (the told ETA). */
export function notUndoneSql(alias = 'e') {
  return `NOT EXISTS (SELECT 1 FROM completion_events u
                       WHERE u.route_stop_id = ${alias}.route_stop_id AND u.event_type = 'UNDO'
                         AND json_extract(u.event_payload_json, '$.undoes_event_id') = ${alias}.event_id)`;
}
