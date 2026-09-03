/* WHERE A RELOAD HAPPENS, WHEN IT IS NOT THE BARN (5.0H.49).
 *
 * The barn is the default and stays the default. Nobody chooses a reload point
 * on an ordinary Saturday, and nothing here runs unless somebody deliberately
 * said "I'll bring the wood to him instead".
 *
 * THREE RULES THIS FILE EXISTS TO KEEP.
 *
 * 1. A CHOICE IS SCOPED TO ONE LOAD. One driver, one load, one day. Changing
 *    load 2 says nothing about load 3, about another driver, or about next
 *    Saturday. There is no global override, because the thing being expressed is
 *    "bring the wood to Cole at the Whitfield place this once".
 *
 * 2. A RELOAD POINT MUST BE SOMEWHERE A TRUCK CAN GET TO. An address nobody can
 *    route to is not a plan, it is a hole in one — so it is refused at the door
 *    with the repair named, rather than accepted and discovered on Saturday
 *    morning. What the owner typed is kept exactly as typed beside whatever the
 *    geocoder made of it.
 *
 * 3. NOBODY CLAIMS THIS SAVES MONEY. Choosing to meet a driver across town moves
 *    paid driver minutes, and this file will say by how much. It does NOT move
 *    Harlan's own time and fuel, because HSF has never modelled those — so a
 *    remote reload that looks cheaper in driver wages may cost the business
 *    more, and the software has no way to know. It reports the driver's side and
 *    says plainly that it is only the driver's side. The decision is the
 *    owner's, and it is made for reasons the software cannot see.
 */

import { routeGeometry } from './route-geometry.mjs';
import { homeBasePoint } from './home-base.mjs';

/** One leg from the barn to the typed address, through the same Routes call
 *  the map uses. Routable means real; the leg's end is where it is. */
async function resolveByRoads(env, db, address) {
  const barn = await homeBasePoint(db);
  if (!barn) return { status: 'ERROR', reason: 'no home base on file' };
  const origin = typeof barn.latitude === 'number'
    ? { kind: 'BARN', lat: barn.latitude, lng: barn.longitude }
    : { kind: 'BARN', address: barn.address };
  const r = await routeGeometry(env, db, {
    planId: 'probe', routeVersion: null, driverId: 'probe', date: '-',
    waypoints: [origin, { kind: 'RELOAD', address }], force: true
  });
  if (r.status === 'NOT_CONFIGURED') return { status: 'NOT_CONFIGURED' };
  if (r.status === 'NO_GEOMETRY') return { status: 'NOT_FOUND' };
  if (!r.ok) return { status: 'ERROR', reason: r.why };
  const end = Array.isArray(r.resolved) ? r.resolved[1] : null;
  if (!end || typeof end.lat !== 'number') return { status: 'NOT_FOUND' };
  return { status: 'OK', latitude: end.lat, longitude: end.lng, place_id: null, formatted: address };
}

export const DEFAULT_RELOAD = 'THE BARN';

/** Owner-facing, and deliberately not a saving claim. */
export const COST_BASIS =
  'Driver paid time only. Your own trip out there is not counted — HSF does ' +
  'not track it, so nothing here can say what the change costs the business.';

const nowIso = () => new Date().toISOString();

/* Deterministic, and deliberately in one small area so a fabricated reload
   point lands a plausible distance from fabricated customers rather than in
   another state. Test controls only. */
function syntheticPoint(address) {
  let h = 0;
  for (let i = 0; i < address.length; i++) h = ((h * 31) + address.charCodeAt(i)) >>> 0;
  return {
    status: 'OK',
    latitude: 34.17 + ((h % 900) / 10000),
    longitude: -84.52 - (((h >> 9) % 900) / 10000),
    place_id: null,
    formatted: address
  };
}
const id = (p) => p + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);

/** "8:30" / "08:30" / "1130" → minutes past midnight. Anything else is null. */
export function readyByMinutes(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const m = t.match(/^(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const ap = (m[3] || '').toLowerCase();
  if (h > 23 || min > 59) return null;
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + min;
}

/**
 * Turn what the owner typed into a place a truck can be routed to.
 *
 * Returns `{ ok: true, point }` or `{ ok: false, problem, fix }` — never a
 * half-resolved point. A route containing a reload nobody can drive to must not
 * reach approval, and the cheapest place to stop that is here.
 */
export async function resolveReloadPoint(env, db, { address, label, actor, syntheticGeocode }) {
  const raw = String(address || '').trim();
  if (raw.length < 6) {
    return { ok: false, problem: 'That is not enough of an address to find.',
             fix: 'Give the street and the town, as you would to a driver.' };
  }

  /* A LAPTOP HAS NO MAPS KEY, AND THE ROUTE MATH STILL HAS TO BE PROVABLE.

     The same seam and the same gate as the road matrix: test controls only,
     absent in production, so this branch does not exist there. It fabricates a
     stable coordinate from the address so a suite can move a reload across town
     and measure what the scheduler does about it. It is never a claim about
     where anything really is — which is why it is reachable only through a
     header the deployment cannot set. */
  /* RESOLVED BY THE ROADS, NOT BY A GEOCODER (5.0H.49C).

     The Geocoding API was never enabled on HSF's project, and adding it would
     mean widening a key that is deliberately narrow. Compute Routes resolves a
     street address on its own, and asking it for the one leg barn → here
     answers both questions at once: does this place exist on the road network,
     and where exactly is it. A place a truck cannot be routed to fails here,
     which is the only test that matters for a reload point. */
  const geo = syntheticGeocode
    ? syntheticPoint(raw)
    : await resolveByRoads(env, db, raw);

  if (geo.status === 'NOT_CONFIGURED') {
    return { ok: false, problem: 'HSF cannot look addresses up on this machine.',
             fix: 'Road data is off here. Keep the barn for this reload.' };
  }
  if (!geo || geo.status === 'ERROR') {
    return { ok: false, problem: 'HSF could not look that address up right now.',
             fix: 'Try again in a moment, or keep the barn for this reload.' };
  }
  if (geo.status === 'NOT_FOUND') {
    return { ok: false, problem: 'No such address could be found.',
             fix: 'Check the spelling and the town, then try again.' };
  }
  if (geo.status === 'AMBIGUOUS') {
    return { ok: false, problem: 'That address matches more than one place.',
             fix: 'Add the town or the ZIP so there is only one of it.' };
  }
  if (typeof geo.latitude !== 'number' || typeof geo.longitude !== 'number') {
    /* NOT a "close enough". A point with no coordinates cannot be measured
       against anything, so a route through it would be a schedule built on a
       number nobody has. */
    return { ok: false, problem: 'That address was found but has no map location.',
             fix: 'Try a nearby street address, or keep the barn for this reload.' };
  }

  const pointId = id('lp');
  await db.prepare(
    `INSERT INTO load_points (id, label, street, city, state, zip, latitude, longitude,
                              place_id, geocode_status, is_home_base, active, kind, one_off,
                              source, created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, NULL, ?, ?, ?, 'OK', 0, 1, 'STAGING', 1, 'OWNER', ?, ?)`
  ).bind(pointId, label || (geo.formatted || raw).slice(0, 60), geo.formatted || raw,
         geo.latitude, geo.longitude, geo.place_id || null, nowIso(), nowIso()).run();

  return { ok: true, point: {
    id: pointId, name: label || (geo.formatted || raw).slice(0, 60),
    address: geo.formatted || raw, raw_input: raw,
    latitude: geo.latitude, longitude: geo.longitude, place_id: geo.place_id || null,
    chosen_by: actor || null
  } };
}

/** Every live choice for a day, ready for the planner. */
export async function reloadChoicesFor(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT c.id, c.driver_id, c.load_index, c.load_point_id, c.raw_input,
            c.ready_by_minutes, c.chosen_by, c.created_at,
            p.label, p.street AS address, p.latitude, p.longitude, p.place_id
       FROM reload_point_choices c
       JOIN load_points p ON p.id = c.load_point_id
      WHERE c.delivery_date = ? AND c.cleared_at IS NULL
      ORDER BY c.driver_id, c.load_index`
  ).bind(date).all();
  return results;
}

/**
 * The two things the planner needs: the extra places, and which load uses which.
 * Point indices continue past the customers, which is the contract
 * buildOptInput and the travel matrix both rely on.
 */
export function planningShape(choices, firstFreeIndex) {
  const points = [];
  const seen = new Map();
  for (const c of choices) {
    if (seen.has(c.load_point_id)) continue;
    seen.set(c.load_point_id, firstFreeIndex + seen.size);
    points.push({
      id: c.load_point_id,
      pointIndex: seen.get(c.load_point_id),
      name: c.label || c.address || 'Reload point',
      address: c.address || null,
      latitude: c.latitude, longitude: c.longitude, place_id: c.place_id || null,
      /* An owner-stated readiness is a real constraint; the absence of one is
         NOT a constraint, and must never be filled in with a plausible time. */
      availableFrom: Number.isFinite(c.ready_by_minutes) ? c.ready_by_minutes : null,
      availableTo: null,
      /* One place, one driver at a time by default (Part 23). Two trucks cannot
         both be loaded off the back of one trailer just because the software
         forgot to ask. */
      allowedDriverIds: null
    });
  }
  const pins = choices.map((c) => ({
    driverId: c.driver_id,
    loadIndex: Number(c.load_index),
    loadPointId: c.load_point_id
  }));
  return { points, pins };
}

/**
 * WHAT CHANGED, TRUTHFULLY.
 *
 * Compares the day as planned with the day as it would be at the barn. Reports
 * the driver's paid minutes and whether every promise still fits — and refuses,
 * by construction, to add the two together into a saving.
 */
export function effectOfChoice(withChoice, atBarn) {
  const a = (withChoice && withChoice.objective) || {};
  const b = (atBarn && atBarn.objective) || {};
  const delta = Number.isFinite(a.paid_minutes) && Number.isFinite(b.paid_minutes)
    ? Math.round(a.paid_minutes - b.paid_minutes) : null;
  return {
    driver_paid_minutes_change: delta,
    /* Said in the direction a person thinks in. */
    driver_paid_time_says: delta === null ? null
      : delta === 0 ? 'The driver’s paid time is unchanged.'
      : delta < 0 ? 'The driver spends ' + Math.abs(delta) + ' fewer paid minutes.'
      : 'The driver spends ' + delta + ' more paid minutes.',
    still_fits: a.feasible === true,
    was_feasible_at_barn: b.feasible === true,
    cost_basis: COST_BASIS,
    /* THE REFUSAL, as a field, so a screen cannot quietly imply otherwise. */
    business_saving_known: false
  };
}
