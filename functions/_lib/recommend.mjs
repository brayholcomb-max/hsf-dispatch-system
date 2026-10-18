/* TOP THREE DRIVER RECOMMENDATIONS.

   Ranked by evidence, not by a made-up score. Where HSF has no history yet the
   driver is labelled LIMITED HISTORY and never given invented certainty.

   Signals used, all from real rows:
     · accepted availability for the day (a NO is disqualifying, PENDING is a risk)
     · truck capacity vs the day's load — the reload the bigger truck avoids
     · observed service speed from completed stops
     · qualifying five-star reviews matched to their deliveries
     · problems attributable to them (complaints, damage, unpaid, mismatches)
     · training status
     · response timeliness on availability requests
   The plan-level delta (paid minutes, reloads) comes from the optimizer itself
   and is preferred over any of these when it is available. */

import { DRIVES_SQL } from './roles.mjs';

export async function driverEvidence(db, deliveryDate) {
  /* Delivery drivers only. Someone who splits wood and does not drive should
     never be ranked for a route, however good their history looks. */
  const { results: drivers = [] } = await db.prepare(
    `SELECT d.*,
            (SELECT COUNT(*) FROM driver_devices dv WHERE dv.driver_id = d.id AND dv.active = 1) AS device_count
       FROM drivers d WHERE d.active = 1 AND d.practice_session_id IS NULL AND ${DRIVES_SQL}
      ORDER BY d.driver_tier, d.display_name`
  ).all();

  const { results: avail = [] } = await db.prepare(
    `SELECT * FROM driver_availability WHERE delivery_date = ?`
  ).bind(deliveryDate).all();
  const availByDriver = new Map(avail.map((a) => [a.driver_id, a]));

  const { results: trucks = [] } = await db.prepare(
    /* Practice trucks belong to a tutorial sandbox, not to the business. They
       leaked into the recommendation and into the "estimated capacity" warning,
       which is how "PRACTICE — Blue truck" ended up in a production plan. */
    `SELECT * FROM trucks WHERE active = 1 AND practice_session_id IS NULL`
  ).all();
  const truckByDriver = new Map();
  trucks.forEach((t) => { if (t.driver_id && !truckByDriver.has(t.driver_id)) truckByDriver.set(t.driver_id, t); });

  /* Observed service performance: completed stops with a measured duration.

     Supervised TRAINING deliveries are excluded. Someone learning, with the
     Operator standing next to them, is slower than they will be — folding that
     into the baseline would quietly teach the planner the wrong service time.
     The rows are kept and can be read explicitly; they just are not the norm. */
  const { results: perf = [] } = await db.prepare(
    `SELECT r.driver_id,
            COUNT(*) AS completed_stops,
            SUM(CASE WHEN p.reconciliation_status = 'RECONCILED' THEN 1 ELSE 0 END) AS clean_money
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE s.status = 'COMPLETE' AND COALESCE(s.supervised_training, 0) = 0
      GROUP BY r.driver_id`
  ).all();

  /* Counted separately so the roster can still show the work was done. */
  const { results: trained = [] } = await db.prepare(
    `SELECT r.driver_id, COUNT(*) AS training_stops
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
      WHERE s.status = 'COMPLETE' AND COALESCE(s.supervised_training, 0) = 1
      GROUP BY r.driver_id`
  ).all();
  const trainingByDriver = new Map(trained.map((t) => [t.driver_id, Number(t.training_stops)]));
  const perfByDriver = new Map(perf.map((p) => [p.driver_id, p]));

  const { results: reviews = [] } = await db.prepare(
    `SELECT m.driver_id, COUNT(*) AS five_star
       FROM review_matches m
       JOIN review_events e ON e.id = m.review_event_id
      WHERE m.status = 'MATCHED' AND e.rating >= 5
      GROUP BY m.driver_id`
  ).all();
  const reviewsByDriver = new Map(reviews.map((r) => [r.driver_id, r.five_star]));

  const { results: probs = [] } = await db.prepare(
    `SELECT r.driver_id, COUNT(*) AS problem_count
       FROM exceptions e
       JOIN route_stops s ON s.id = e.route_stop_id
       JOIN routes r ON r.id = s.route_id
      WHERE e.type IN ('COMPLAINT','DAMAGE','UNPAID','PAYMENT_MISMATCH')
      GROUP BY r.driver_id`
  ).all();
  const probsByDriver = new Map(probs.map((p) => [p.driver_id, p.problem_count]));

  return drivers.map((d) => {
    const av = availByDriver.get(d.id) || null;
    const truck = truckByDriver.get(d.id) || null;
    const p = perfByDriver.get(d.id) || null;
    const completed = p ? Number(p.completed_stops) : 0;
    return {
      driver_id: d.id,
      driver_name: d.display_name,
      training_status: d.training_status,
      driver_tier: d.driver_tier,
      device_count: d.device_count,
      availability: av ? {
        response: av.response, requested_start: av.requested_start,
        estimated_end: av.estimated_end, responded_at: av.responded_at,
        alt_status: av.alt_status
      } : null,
      truck: truck ? { id: truck.id, name: truck.name, capacity_juniors: Number(truck.capacity_juniors), capacity_source: truck.capacity_source } : null,
      history: {
        completed_stops: completed,
        supervised_training_stops: trainingByDriver.get(d.id) || 0,
        clean_money_stops: p ? Number(p.clean_money) : 0,
        five_star_reviews: Number(reviewsByDriver.get(d.id) || 0),
        problems: Number(probsByDriver.get(d.id) || 0),
        /* Say so rather than pretending. */
        confidence: completed >= 10 ? 'GOOD_HISTORY' : (completed >= 3 ? 'SOME_HISTORY' : 'LIMITED_HISTORY')
      }
    };
  });
}

/* Rank for one staffing decision. `planDeltas` is optional: when the optimizer
   has told us what each driver actually does to the objective, that beats every
   heuristic here and is used as the primary key. */
export function rankDrivers(evidence, { planDeltas = null, dayJuniorEquivalents = null, limit = 3 } = {}) {
  const scored = evidence.map((e) => {
    const reasons = [];
    let rank = 0;                      // lower is better

    /* Availability is a real constraint, not a preference. */
    const resp = e.availability && e.availability.response;
    if (resp === 'NO') { rank += 1000; reasons.push('said NO for this day'); }
    else if (resp === 'YES') { rank -= 40; reasons.push('available'); }
    else { rank += 25; reasons.push('has not answered yet'); }

    if (e.availability && e.availability.alt_status === 'PROPOSED') {
      rank += 15; reasons.push('a different window is proposed but not accepted');
    }

    /* Capacity: the concrete, explainable win is a reload avoided. */
    if (e.truck) {
      const cap = e.truck.capacity_juniors;
      if (dayJuniorEquivalents !== null && cap >= dayJuniorEquivalents && dayJuniorEquivalents > 0) {
        rank -= 30;
        reasons.push('larger truck (' + cap + ' Junior-equivalents) likely avoids a reload');
      } else if (cap >= 2) {
        /* Juniors, not "JE". This sentence is read by a person: the app's
           standing rule is that the optimizer's internal load unit never
           reaches the Operator, and this line was the one place a
           server-generated reason broke it — the line just above already says
           it the right way. */
        rank -= 15; reasons.push('larger truck (holds ' + cap + ' Juniors)');
      }
      if (e.truck.capacity_source !== 'OBSERVED') reasons.push('capacity is an estimate, not measured');
    } else {
      rank += 20; reasons.push('no truck on file');
    }

    if (!e.device_count) { rank += 30; reasons.push('no registered phone — cannot receive a route'); }

    /* Training and history. */
    /* TRAINING IS A PREFERENCE, NEVER AN EXCLUSION (owner 2026-10-17). This used to add 900 to anybody
       not marked trained, which took a new driver out of the list on exactly the morning he was the one
       who said yes. Now the trained driver wins between equals and nothing more; a driver who has never
       finished a delivery is said first, so Lyle knows to ride along. */
    if (e.training_status === 'READY') { rank -= 10; reasons.push('trained and ready'); }
    if (!e.history.completed_stops && !e.history.supervised_training_stops) {
      reasons.unshift('first routes: ride-along with Lyle');
    }

    if (e.history.confidence === 'LIMITED_HISTORY') {
      reasons.push('LIMITED HISTORY — ' + e.history.completed_stops + ' completed stop(s) on record');
    } else {
      rank -= Math.min(20, e.history.completed_stops / 2);
      reasons.push(e.history.completed_stops + ' completed stops');
    }
    if (e.history.five_star_reviews) {
      rank -= Math.min(25, e.history.five_star_reviews * 5);
      reasons.push(e.history.five_star_reviews + ' matched five-star review(s)');
    }
    if (e.history.problems) {
      rank += e.history.problems * 12;
      reasons.push(e.history.problems + ' past problem(s)');
    }
    rank += Number(e.driver_tier || 3) * 2;

    /* The optimizer's own verdict outranks all of the above. */
    const delta = planDeltas ? planDeltas[e.driver_id] : null;
    return {
      ...e,
      rank_key: delta && typeof delta.paid_minutes === 'number' ? delta.paid_minutes : null,
      heuristic_rank: rank,
      plan_delta: delta || null,
      reasons
    };
  });

  scored.sort((a, b) => {
    if (a.rank_key !== null && b.rank_key !== null && a.rank_key !== b.rank_key) return a.rank_key - b.rank_key;
    return a.heuristic_rank - b.heuristic_rank;
  });

  return scored.slice(0, limit).map((s, i) => ({
    position: i + 1,
    driver_id: s.driver_id,
    driver_name: s.driver_name,
    /* One short sentence, in the owner's requested shape. */
    reason: '#' + (i + 1) + ' ' + s.driver_name + ' — ' + s.reasons.slice(0, 3).join(', ') + '.',
    evidence_basis: s.plan_delta ? 'OPTIMIZER_DELTA' : 'HISTORY_AND_AVAILABILITY',
    data_confidence: s.history.confidence,
    plan_delta: s.plan_delta,
    availability: s.availability,
    truck: s.truck,
    history: s.history,
    all_reasons: s.reasons
  }));
}

/* The group-chat availability message.
   5.0C: the owner changed this rule — a driver who cannot make the proposed
   window should send the times that DO work, rather than being forced into a
   YES/NO answer. */
export function availabilityMessage({ dayLabel, startTime, estimatedEnd }) {
  return 'Can you be at the barn ' + dayLabel + ' at ' + startTime + '? ' +
    'We expect you to be done around ' + estimatedEnd + '. ' +
    'If those times do not work, please send me the times that do work.';
}

/* The one-tap alternate-window draft, used only when the optimizer finds a
   materially better plan needing a different window. Never assumes acceptance. */
export function alternateWindowMessage({ startTime, estimatedEnd }) {
  return 'Could you instead be at the barn at ' + startTime + '? ' +
    'We expect you to be done around ' + estimatedEnd + '. Would that work?';
}
