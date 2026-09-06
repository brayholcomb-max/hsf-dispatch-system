/* WHAT TO SEND THE DRIVER, GENERATED FROM WHAT THE APP ACTUALLY RECORDED
   (5.0H.62, Phase 5).

   HSF now knows more about an unrecorded day than the driver does. For the
   5 September route the durable evidence says:

     customer 1  the phone reached the customer card at 09:34 and no preserved
                 checkpoint ever moved past it
     customer 2  arrival and navigation events, and no post-arrival checkpoint
                 at all
     both        no delivery outcome and no payment outcome

   That is enough to write him a precise, short message instead of asking Harlan
   to conduct an investigation and then a phone call.

   THE TONE IS THE DESIGN. This says the APP RECORD is incomplete. It does not
   say he failed to deliver, because nobody knows whether he delivered — that is
   the entire point. A message that accuses a teenager of not doing his job,
   when the app itself could not record one, would be both unfair and wrong.

   NOTHING HERE IS HARD-CODED TO ANYBODY. It is generated from the stops, the
   events and the checkpoints, so the next unrecorded day writes its own. */

import { businessClock } from './business-date.mjs';

const CUSTOMER_LABEL = (i) => (i === 0 ? 'the first stop' : i === 1 ? 'the second stop' : 'stop ' + (i + 1));

/* The shared policy, not a second one. Spelling the timezone out here would be
   a second answer to "what time is it in Georgia", and the business-date guard
   suite refuses that on purpose. */
const clock = (iso) => businessClock(iso);

/* One stop's worth of evidence, in a sentence. Returns null when there is
   nothing worth saying, so a message never pads itself out. */
function saysAboutStop(stop, index) {
  const label = CUSTOMER_LABEL(index);

  if (!stop.checkpoints || !stop.checkpoints.length) {
    return stop.arrived
      ? 'it recorded no app progress at all for ' + label
      : 'it has no record of you reaching ' + label;
  }

  const last = stop.checkpoints[stop.checkpoints.length - 1];

  /* WHEN HE GOT TO THAT SCREEN, NOT WHEN THE PHONE LAST SPOKE.
   *
   * The first version used the LAST checkpoint's time, and on the real
   * 5 September data that produced "reached the customer card at 2:38 PM" —
   * because the phone sat on that screen from 9:34 in the morning until 2:38 in
   * the afternoon and the last checkpoint was the one at the end.
   *
   * That reads as though he arrived at the customer in the afternoon, which is
   * false and would send him looking for a delivery he made in the morning. The
   * useful fact is when he FIRST reached the step he never left. */
  let firstAtStep = last;
  for (const c of stop.checkpoints) {
    if (c.step === last.step) { firstAtStep = c; break; }
  }
  const at = clock(firstAtStep.client_updated_at || firstAtStep.server_received_at);

  /* THE STEP IS THE USEFUL FACT. "Reached the customer card at 9:34 and never
     moved past it" tells him exactly where he stopped, which is a thing he can
     act on; "no progress recorded" is not. */
  if (last.step === 'card' || last.step === 'parked' || last.step === 'navigate') {
    const where = last.step === 'card' ? 'the customer card'
      : last.step === 'parked' ? 'the parked screen' : 'the drive-there screen';
    return at
      ? 'on ' + label + ' the app reached ' + where + ' at ' + at + ' and never moved past it'
      : 'on ' + label + ' the app never moved past ' + where;
  }
  return at
    ? 'on ' + label + ' the app stopped at the ' + String(last.step) + ' step at ' + at
    : 'on ' + label + ' the app stopped part way through';
}

/* THE MESSAGE. Short enough to send as an ordinary text, which is how it will
   actually be sent. */
export function driverReminder({ driverName, stops = [] } = {}) {
  const first = String(driverName || '').trim().split(/\s+/)[0] || 'there';
  const n = stops.length;
  if (!n) return null;

  const pieces = stops.map(saysAboutStop).filter(Boolean);

  /* "both of your Saturday deliveries" reads better than "2 stops", and the day
     is worth naming because he will remember the day, not the stop id. */
  const day = stops[0] && stops[0].route_date ? dayWord(stops[0].route_date) : 'that day';
  const which = n === 1 ? 'one of your ' + day + ' deliveries is'
    : n === 2 ? 'both of your ' + day + ' deliveries are'
    : 'all ' + n + ' of your ' + day + ' deliveries are';

  const evidence = pieces.length
    ? ' ' + joinSentences(pieces) + '.'
    : '';

  return 'Hey ' + first + ', HSF shows ' + which + ' still open.' + evidence +
    ' Please open HSF and tap Finish unresolved stops, then confirm whether each' +
    ' customer got the wood and how each paid. If you do not remember something,' +
    ' mark it unknown instead of guessing. Thanks.';
}

function joinSentences(parts) {
  if (parts.length === 1) return capitalise(parts[0]);
  const last = parts[parts.length - 1];
  return capitalise(parts.slice(0, -1).join(', ')) + ', and ' + last;
}
function capitalise(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function dayWord(iso) {
  try {
    return new Date(String(iso) + 'T12:00:00Z')
      .toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  } catch { return 'that day'; }
}

/* Gather the evidence one driver's unresolved stops carry. Kept here so the
   Operator endpoint and any test ask the same question the same way. */
export async function reminderFor(db, { driverId, stopIds = [] } = {}) {
  if (!driverId || !stopIds.length) return null;

  const driver = await db.prepare(
    `SELECT display_name FROM drivers WHERE id = ?`).bind(driverId).first();

  const ph = stopIds.map(() => '?').join(',');
  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.stop_sequence, r.route_date, r.id AS route_id
       FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.id IN (${ph}) ORDER BY r.route_date, s.stop_sequence`
  ).bind(...stopIds).all();
  if (!stops.length) return null;

  const { results: events = [] } = await db.prepare(
    `SELECT route_stop_id, event_type FROM completion_events
      WHERE route_stop_id IN (${ph})`
  ).bind(...stopIds).all();

  const { results: cks = [] } = await db.prepare(
    `SELECT route_stop_id, checkpoint_json, client_updated_at, server_received_at, sequence
       FROM driver_progress_checkpoints
      WHERE route_stop_id IN (${ph}) ORDER BY sequence`
  ).bind(...stopIds).all();

  const shaped = stops.map((s) => {
    const mine = cks.filter((c) => c.route_stop_id === s.id).map((c) => {
      let st = {};
      try { st = JSON.parse(c.checkpoint_json || '{}'); } catch { st = {}; }
      return { step: st.step, present: st.present,
               client_updated_at: c.client_updated_at,
               server_received_at: c.server_received_at };
    });
    return {
      route_stop_id: s.id, route_date: s.route_date,
      arrived: events.some((e) => e.route_stop_id === s.id &&
        (e.event_type === 'PARKED' || e.event_type === 'ARRIVED')),
      checkpoints: mine
    };
  });

  return {
    driver_id: driverId,
    text: driverReminder({ driverName: driver && driver.display_name, stops: shaped }),
    /* The evidence the text was built from, so a reader can check it rather
       than trust it. */
    evidence: shaped.map((s) => ({
      route_stop_id: s.route_stop_id, route_date: s.route_date,
      arrived: s.arrived, checkpoints: s.checkpoints.length,
      last_step: s.checkpoints.length ? s.checkpoints[s.checkpoints.length - 1].step : null
    }))
  };
}
