/* WHAT WILL THE DRIVE COST THIS CUSTOMER? (trip-charge-1, owner Bray 2026-11-13)
 *
 *   "In my app, the operator can enter an address and see what the trip charge is. This makes it really easy for him when
 *    he's talking to somebody on the phone: he's able to say 'Okay, yeah, it's actually going to be this much.'"
 *
 * NOTHING HERE PRICES ANYTHING ITSELF. The road is roadFromBarn (long-distance.mjs), the same one-way road minutes from
 * the Ball Ground barn that /api/operator/distance measures an order with, through the same cached road matrix
 * (geo-adapter computeTravelMatrix: travel_matrix_cache by normalised address, the monthly element ceiling, the usage
 * meter). The fee is recommendDeliveryFee (delivery-fee-policy.mjs) under the live policy, trips by tripsForLines (a
 * Senior is its three deliveries), the wood by priceStop on the ACTIVE standards revision with the business wood
 * (secondary by default). The customer sentence is feeQuoteSentence, word for word the fee text Lyle already sends.
 *
 * NOTHING IS WRITTEN about the address or the customer: no order, no quote, no audit row. The only writes are the ones
 * the road lookup already makes (the cached leg and its usage-meter row, which holds no address).
 *
 * TWO WAYS OF NOT KNOWING ARE NEVER SHOWN AS FREE. A map that is off, over budget, busy or cannot find the address
 * answers with no fee and no totals, and says so; the screen never prints $0 for an address nobody measured. */

import { feeQuoteSentence, driveWords, roadFailureState, STORAGE_TOWN } from './long-distance.mjs';
import { recommendDeliveryFee, tripsForLines } from './delivery-fee-policy.mjs';
import { priceStop } from './standards.mjs';
import { parseAddress, judgeAddress } from './address-truth.mjs';

export const TRIP_SCREEN = 'trip-charge';
export const TRIP_PACKAGES = [
  { key: 'JUNIOR', label: 'Junior' },
  { key: 'SOPHOMORE', label: 'Sophomore' },
  { key: 'FRESHMAN', label: 'Freshman' },
  { key: 'SENIOR', label: 'Senior' }
];
export const MAX_ADDRESS_LENGTH = 200;

/* GOOGLE IS PAID BY THE LOOKUP (memory hsf-google-maps-billing: the $25 alert hit 100% on 11/6). An address already
   looked up is free for as long as its cached leg lasts; a NEW address costs two matrix elements. This screen may buy
   at most this many new addresses an hour and a day (HSF_TRIP_CHARGE_PER_HOUR / _PER_DAY override them, no deploy):
   a phone call is one address, so the limit only ever stops a loop or a stuck key. */
export const TRIP_LOOKUPS_PER_HOUR = 30;
export const TRIP_LOOKUPS_PER_DAY = 100;
const BOUGHT = ['FETCHED', 'PARTIAL', 'FAILED'];

export function tripLookupLimits(env) {
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : d; };
  return {
    hour: num(env && env.HSF_TRIP_CHARGE_PER_HOUR, TRIP_LOOKUPS_PER_HOUR),
    day: num(env && env.HSF_TRIP_CHARGE_PER_DAY, TRIP_LOOKUPS_PER_DAY)
  };
}

/* How many NEW addresses this screen has asked Google for, read from the meter the road lookup already writes. */
export async function tripLookupsSince(db, sinceIso) {
  try {
    const row = await db.prepare(
      `SELECT COUNT(*) AS n FROM travel_matrix_usage
        WHERE screen = ? AND created_at >= ? AND outcome IN (${BOUGHT.map(() => '?').join(',')})`
    ).bind(TRIP_SCREEN, sinceIso, ...BOUGHT).first();
    return row ? Number(row.n) || 0 : 0;
  } catch { return 0; }
}

export async function tripLookupBusy(env, db, now = new Date()) {
  const lim = tripLookupLimits(env);
  const hour = await tripLookupsSince(db, new Date(now.getTime() - 3600e3).toISOString());
  if (hour >= lim.hour) return { busy: true, window: 'hour', used: hour, limit: lim.hour };
  const day = await tripLookupsSince(db, new Date(now.getTime() - 86400e3).toISOString());
  if (day >= lim.day) return { busy: true, window: 'day', used: day, limit: lim.day };
  return { busy: false };
}

/* The exact one-way minutes, for Lyle (the customer's text rounds them: driveWords). 52 -> "52 minutes", 80 -> "1 hour 20 minutes". */
export function minutesSaid(m) {
  const n = Math.round(Number(m));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n < 60) return n + ' minutes';
  const h = Math.floor(n / 60), r = n % 60;
  return h + (h === 1 ? ' hour' : ' hours') + (r ? ' ' + r + (r === 1 ? ' minute' : ' minutes') : '');
}

const money = (c) => '$' + (Math.round(Number(c)) / 100).toFixed(2).replace(/\.00$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/* Things about the TYPED text worth a second look while the customer is still on the phone. Free: no map. */
export function addressWarnings(address) {
  const p = parseAddress(address);
  const out = [];
  const j = judgeAddress(address, null);
  const mm = (j.reasons || []).find((r) => r.code === 'TOWN_ZIP_MISMATCH');
  if (mm) out.push(mm.says + (j.suggested ? ' Did they mean ' + j.suggested + '?' : ''));
  if (!p.number) out.push('There is no house number, so this is the drive to the street, not the house.');
  if (!p.town && !p.zip) out.push('There is no town or ZIP. Add one so the map finds the right place.');
  return out;
}

/* THE ANSWER, from a road (roadFromBarn's shape, or { available:false, reason }), the live policy, the active
   standards and the business wood. Pure. */
export function tripChargeAnswer({ address, road, policy, std, woodType = null }) {
  const warnings = addressWarnings(address);
  const base = { address, warnings, free_minutes: policy.free_minutes, storage_town: STORAGE_TOWN,
    standards_rev: std ? std.rev : null };

  if (!road || !road.available) {
    const reason = String((road && road.reason) || 'ERROR').toUpperCase();
    const kind = reason === 'RATE_LIMITED' ? 'BUSY'
      : reason === 'BUDGET_CEILING' ? 'MAP_BUDGET'
        : (roadFailureState(reason) === 'UNCHECKED' ? 'MAP_OFF' : 'NOT_FOUND');
    const words = {
      BUSY: ['Too many new addresses just now',
        'The app has checked a lot of new addresses in the last ' + ((road && road.window) || 'hour') +
        ', so it is waiting before it asks the map again (Google charges for every new one). Addresses already ' +
        'checked still work. Try this one again in a little while, or tell them you will call back with the charge.'],
      MAP_BUDGET: ['The map is not answering this month',
        'HSF has used this month’s map budget, so a new address cannot be measured. Do not tell them delivery is ' +
        'free: tell them you will check and call back.'],
      MAP_OFF: ['The map is not answering right now',
        'The trip charge for this address cannot be checked at the moment. Do not tell them delivery is free: tell ' +
        'them you will check and call back.'],
      NOT_FOUND: ['The map could not find this address',
        'Check the street, the town and the ZIP with them and try again. If the map cannot find it, a driver may not ' +
        'find it either.']
    }[kind];
    return { ...base, state: kind, known: false, headline: words[0], says: words[1], minutes: null, miles: null,
      drive_words: null, fee_cents: null, outside_area: false, packages: [], copy_text: null,
      reason };
  }

  const one = recommendDeliveryFee({ minutes: road.minutes, miles: road.miles, trips: 1, policy });
  const free = !!one.free;
  const outside = !!one.custom_quote_allowed;
  const packages = TRIP_PACKAGES.map((p) => {
    const trips = tripsForLines([{ package: p.key, quantity: 1 }], std, policy.trip_capacity_je);
    const rec = trips === 1 ? one : recommendDeliveryFee({ minutes: road.minutes, miles: road.miles, trips, policy });
    const priced = std ? priceStop(std, { pkg: p.key, service: 'STACKED', woodType }) : null;
    const price = priced && priced.amount_due_cents !== null && priced.amount_due_cents !== undefined
      ? Number(priced.amount_due_cents) : null;
    const fee = rec.free ? 0 : rec.fee_cents;
    return { package: p.key, label: p.label, trips, price_cents: price, fee_cents: fee,
      total_cents: price === null || fee === null ? null : price + fee,
      price_display: price === null ? null : money(price), fee_display: fee === null ? null : money(fee),
      total_display: price === null || fee === null ? null : money(price + fee) };
  });

  const drive = driveWords(one.minutes);
  const said = minutesSaid(one.minutes);
  /* The drive itself is its own line on the screen (drive_display); this says what it means. */
  const says = free
    ? 'Inside the ' + policy.free_minutes + ' free minutes.'
    : (one.minutes - policy.free_minutes) + ' minutes past the free ' + policy.free_minutes + '.' +
      (packages.some((p) => p.trips > 1 && p.fee_cents !== one.fee_cents)
        ? ' A Senior is ' + packages.find((p) => p.package === 'SENIOR').trips +
          ' deliveries, so its trip charge is higher.' : '');

  return {
    ...base,
    state: free ? 'FREE' : 'CHARGE',
    known: true,
    headline: free ? 'Free delivery' : 'Trip charge: ' + money(one.fee_cents),
    says,
    outside_area: outside,
    outside_words: outside
      ? 'This is past ' + policy.custom_quote_minutes + ' minutes, outside our normal area. The charge is the usual ' +
        'rule; Bray may want to quote it by hand or say no.'
      : null,
    minutes: one.minutes,
    miles: one.miles,
    drive_words: drive,
    drive_display: said + (one.miles ? ' (about ' + Math.round(one.miles) + ' miles)' : ''),
    fee_cents: free ? 0 : one.fee_cents,
    fee_display: free ? '$0' : money(one.fee_cents),
    packages,
    copy_text: tripChargeText({ free, feeCents: one.fee_cents, minutes: one.minutes, freeMinutes: policy.free_minutes }),
    basis: road.basis || 'REAL_ROAD_DATA',
    policy_version: policy.policy_version
  };
}

/* THE SENTENCE LYLE READS OR TEXTS. A charge is the fee text HSF already sends (feeQuoteSentence: the drive from where
   the wood is stored, the free 45 minutes, the fee, "Does that work for you?"), never a second wording. Free says so
   without the minutes. No name (nobody is known yet), no sign-off, no "barn". */
export function tripChargeText({ free, feeCents, minutes, freeMinutes = 45 }) {
  if (free) {
    return 'Good news, delivery to your address is free! We deliver free within ' + freeMinutes +
      ' minutes of where we store your firewood in ' + STORAGE_TOWN + '.';
  }
  return feeQuoteSentence({ feeCents, minutes });
}
