/* ONE SOURCE OF TRUTH for package standards.

   The operator edits piece counts and prices for Freshman / Sophomore / Junior
   and nothing else. Every other number in the business is DERIVED from those,
   at read time, by the same `pricing.js` the Driver app uses:

     Senior count and price · custom-order segment boundaries · custom
     per-piece rates · custom totals · Better Value thresholds, added pieces and
     added dollars · dumped totals · miscount recheck tolerance.

   Nothing derived is ever stored, so nothing can drift out of sync. The only
   place a derived number is frozen is inside an approved stop's snapshot, on
   purpose, for historical determinism.

   Revisions are append-only. Exactly one row is active. A stop approved under
   revision 3 keeps quoting revision 3 until the operator deliberately moves it. */

import Pricing from '../../pricing.js';
import { newId, nowIso, audit } from './db.mjs';

/* Production's revision 1 (2026-08-12), seeded as revision 1 the first time the API is asked for standards on a
   database that has none: a fresh local or test database starts where production started, and every suite's
   fixtures are priced from it. It is NOT the current price list. Production's prices are its ACTIVE revision
   (POST /api/operator/standards); from 2026-11-09 (price-change-1, owner Bray) that is $49 / $145 / $345, set by
   a new revision, and the phone's own fallback list (sop-data.js HSF.PACKAGE_DEFAULTS) says the same. A revision
   is never edited, so every stop stamped with an older one keeps its prices. */
export const DEFAULT_PACKAGES = {
  FRESHMAN: { label: 'Freshman', count: 20, price: 39, exact: true },
  SOPHOMORE: { label: 'Sophomore', count: 70, price: 109, exact: false },
  JUNIOR: { label: 'Junior', count: 210, price: 295, exact: false }
};

/* THE MEXICAN WOOD (wood-type-1, owner 2026-10-24). Counts only: a Mexican Junior is 160 bigger
   pieces (wood-160-1, owner 2026-11-01, standards rev 7; it was 180 under rev 6, 10/25, and 190 on
   10/24 morning), the Sophomore 53 (a third of 160, owner 2026-11-06, production rev 8; it was 60 on
   revs 6-7) and the Freshman 20. The prices are the revision's own, for every wood
   (pricing.js packagesForWood), unchanged. Stored per revision in standards_revisions.wood_counts_json
   (0111); a revision without it has one list for all wood. These defaults seed a FRESH database and
   the phone's sop-data.js WOOD_COUNT_DEFAULTS must equal them; production's numbers are its active
   revision (POST /api/operator/standards), not this constant. */
export const DEFAULT_WOOD_COUNTS = {
  MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } }
};
export const WOOD_TYPES = Pricing.WOOD_TYPES;
/* Never "Mexican" on any screen or text (pay-wood-1, owner 2026-10-25): the stored value stays MEXICAN, the words are these. */
export const WOOD_LABELS = { NORMAL: 'Normal wood', MEXICAN: 'Secondary wood' };
export const normalizeWoodType = Pricing.normalizeWoodType;
/* No wood given = SECONDARY (price-calc-1, owner 2026-11-08 / 11-13). pricing.js holds the one value. */
export const DEFAULT_WOOD_TYPE = Pricing.DEFAULT_WOOD_TYPE;

const BP = 10000;

export async function getActiveStandards(db) {
  let row = await db.prepare(
    `SELECT * FROM standards_revisions WHERE active = 1 ORDER BY rev DESC LIMIT 1`
  ).first();
  if (!row) row = await seedInitialStandards(db);
  return hydrate(row);
}

export async function getStandardsByRev(db, rev) {
  if (rev === null || rev === undefined) return getActiveStandards(db);
  const row = await db.prepare(`SELECT * FROM standards_revisions WHERE rev = ?`).bind(rev).first();
  if (!row) return getActiveStandards(db);   // 5.0A rows predate standards
  return hydrate(row);
}

async function seedInitialStandards(db) {
  const id = newId('std');
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO standards_revisions
       (id, rev, packages_json, dump_discount_bp, better_value_bp, senior_sections,
        recheck_tolerance_bp, note, created_at, created_by, active, wood_counts_json)
     VALUES (?, 1, ?, 250, 8500, 3, 1500, 'Seeded from the shipped Driver defaults', ?, 'SYSTEM', 1, ?)`
  ).bind(id, JSON.stringify(DEFAULT_PACKAGES), ts, JSON.stringify(DEFAULT_WOOD_COUNTS)).run();
  return await db.prepare(`SELECT * FROM standards_revisions WHERE id = ?`).bind(id).first();
}

function hydrate(row) {
  let packages;
  try { packages = JSON.parse(row.packages_json); } catch { packages = { ...DEFAULT_PACKAGES }; }
  /* NULL (rev 1, the 10/24 stopgap rev 2, any revision before 0111) = one list for every wood. */
  let woodCounts = null;
  if (row.wood_counts_json) { try { woodCounts = JSON.parse(row.wood_counts_json) || null; } catch { woodCounts = null; } }
  /* pricing.js expects { FRESHMAN: {count, price}, ... }. Labels ride along. */
  return {
    id: row.id,
    rev: Number(row.rev),
    packages,
    woodCounts,
    dumpDiscount: Number(row.dump_discount_bp) / BP,
    betterValueThreshold: Number(row.better_value_bp) / BP,
    seniorSections: Number(row.senior_sections),
    recheckTolerance: Number(row.recheck_tolerance_bp) / BP,
    note: row.note || '',
    createdAt: row.created_at,
    active: !!row.active
  };
}

/* ---------------------------------------------------------------------------
   AN ORDER PRICED ON THE LIST IT WAS PLACED UNDER (price-change-1, owner Bray 2026-11-09).

   "Customers who already ordered keep the price they were quoted." A package order keeps a fixed quote
   (amount_override_cents). A CUSTOM / fill-my-space order has no total until the driver counts, so what it keeps is
   the CURVE: its orders.standards_rev names the revision it was quoted under, and the stop is priced and stamped with
   that revision, so the phone (route/current wood_pricing by the stop's revision) and the server (events.js, by the
   stop's revision) price the count on the old curve.

   Only a PRICE pin counts: the order's revision is used only while its three prices differ from the active
   revision's. A revision with the same prices (a counts-only change, a website twin that stamped the revision it was
   priced under) changes nothing, so piece counts keep following the active revision for everybody else. An unknown
   revision is ignored. A pinned order's counts are its revision's (rev 8 and rev 9 have the same counts on 11/9).
   --------------------------------------------------------------------------- */
const priceKey = (std) => std && std.packages ? ['FRESHMAN', 'SOPHOMORE', 'JUNIOR']
  .map((k) => Number(std.packages[k] && std.packages[k].price)).join('/') : '';
export async function pricingStandardsFor(db, order, active, cache = null) {
  const rev = order && order.standards_rev !== null && order.standards_rev !== undefined && order.standards_rev !== ''
    ? Number(order.standards_rev) : null;
  if (rev === null || !Number.isFinite(rev) || !active || rev === Number(active.rev)) return active;
  let pinned = cache ? cache.get(rev) : undefined;
  if (pinned === undefined) {
    const row = await db.prepare(`SELECT * FROM standards_revisions WHERE rev = ?`).bind(rev).first().catch(() => null);
    pinned = row ? hydrate(row) : null;
    if (cache) cache.set(rev, pinned);
  }
  if (!pinned || priceKey(pinned) === priceKey(active)) return active;
  return pinned;
}
/* Whether a revision exists (the order sheet may pin one). */
export async function standardsRevExists(db, rev) {
  const n = Math.round(Number(rev));
  if (!Number.isFinite(n) || n <= 0) return false;
  return !!(await db.prepare(`SELECT 1 AS x FROM standards_revisions WHERE rev = ?`).bind(n).first().catch(() => null));
}

/* ---------------------------------------------------------------------------
   ONE WOOD'S VIEW OF A REVISION (wood-type-1).

   Everything downstream of the standards — pricing, junior-equivalents, load counts, Better Value,
   the planner — reads `std.packages`. So the wood is applied HERE, once, by handing those callers a
   revision whose packages are that wood's: forWood(std, 'MEXICAN').packages.JUNIOR.count is 160 on
   a revision that knows Mexican wood (rev 7; 180 on rev 6), and 210 (or whatever the one list says) on one that does not.

   A Mexican Junior is still ONE Junior of truck: juniorEquivalent() treats Junior, Sophomore and
   Senior as physical sizes, so they do not move. A CUSTOM count divides by the Junior count of ITS
   wood: 110 Mexican pieces is 110/160 JE (rev 7), not 110/210, because the pieces are bigger. A plain
   standards object with no woodCounts (tests, old callers) comes back untouched.
   --------------------------------------------------------------------------- */
export function packagesFor(std, woodType) {
  if (!std) return std;
  return Pricing.packagesForWood(std.packages, std.woodCounts || null, woodType);
}
export function forWood(std, woodType) {
  if (!std || !std.woodCounts) return std;
  const t = Pricing.woodOrDefault(woodType);
  if (t === 'NORMAL') return std;
  const packages = packagesFor(std, t);
  return packages === std.packages ? std : { ...std, packages, woodType: t };
}
/* Whether choosing a wood changes any count on this revision (false for a one-list revision). */
export function woodMatters(std) {
  return !!(std && std.woodCounts && Pricing.woodMatters(std.packages, std.woodCounts));
}
/* What a phone needs to price a stop of this revision in EITHER wood, offline: the revision's own
   packages and wood counts, which it hands to the same Pricing.packagesForWood the server calls. */
export function woodPricingFor(std) {
  if (!std) return null;
  return { rev: std.rev, packages: std.packages, wood_counts: std.woodCounts || null,
    wood_matters: woodMatters(std) };
}

/* ---------------------------------------------------------------------------
   DERIVATION. Every number below is computed, never stored.
   --------------------------------------------------------------------------- */

export function deriveStandards(std) {
  const p = std.packages;
  const seniorCount = Pricing.seniorTotalCount(p);
  const seniorPriceCents = Pricing.seniorPriceCents(p);

  const pkg = (key, count, priceCents) => ({
    key,
    label: (p[key] && p[key].label) || key,
    count,
    price_cents: priceCents,
    price_display: money(priceCents),
    /* Pre-selected DUMPED total, from the one discount setting. */
    dumped_cents: dumpedCents(priceCents, std.dumpDiscount),
    dumped_display: money(dumpedCents(priceCents, std.dumpDiscount))
  });

  const packages = [
    pkg('FRESHMAN', p.FRESHMAN.count, toCents(p.FRESHMAN.price)),
    pkg('SOPHOMORE', p.SOPHOMORE.count, toCents(p.SOPHOMORE.price)),
    pkg('JUNIOR', p.JUNIOR.count, toCents(p.JUNIOR.price)),
    /* A fixed package price, never derived from the Junior (pricing-authority-1). The count is
       all the deliveries together: a little more than three Juniors (3.1, senior-3-1, owner
       2026-11-02), brought in three deliveries of a little more than a Junior each. */
    { ...pkg('SENIOR', seniorCount, seniorPriceCents),
      derived_from: 'Fixed package price · ' + Pricing.seniorJe(p) + ' Juniors in ' + Pricing.SENIOR_LOADS + ' deliveries',
      loads: Pricing.SENIOR_LOADS, load_count: Pricing.seniorLoadCount(p),
      junior_equivalents: Pricing.seniorJe(p) }
  ];

  /* Custom-order pricing: the segment boundaries and per-piece rates move
     automatically with the counts and prices above. */
  const boundaries = [p.FRESHMAN.count, p.SOPHOMORE.count, p.JUNIOR.count];
  const sampleCounts = [
    1, Math.max(1, Math.round(p.FRESHMAN.count / 2)), p.FRESHMAN.count,
    Math.round((p.FRESHMAN.count + p.SOPHOMORE.count) / 2), p.SOPHOMORE.count,
    Math.round((p.SOPHOMORE.count + p.JUNIOR.count) / 2), p.JUNIOR.count,
    p.JUNIOR.count + 25
  ];
  const customCurve = sampleCounts.map((c) => ({
    count: c,
    segment: Pricing.customSegmentLabel(c, p),
    rate_cents_per_piece: Pricing.customRateCents(c, p),
    total_cents: Pricing.customTotalCents(c, p),
    total_display: money(Pricing.customTotalCents(c, p))
  }));

  /* Better Value: the threshold, the pieces to add, and the dollars to add are
     all derived — the operator never types them. */
  const betterValue = [];
  ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach((key) => {
    const target = p[key].count;
    const trigger = Math.ceil(target * std.betterValueThreshold);
    const bv = Pricing.betterValue(trigger, p);
    betterValue.push({
      package: key,
      target_count: target,
      triggers_at_count: trigger,
      threshold_percent: Math.round(std.betterValueThreshold * 100),
      suggestion: bv ? {
        upgrade_to: bv.pkg || bv.package || key,
        add_pieces: bv.addPieces !== undefined ? bv.addPieces : null,
        add_cents: bv.addCents !== undefined ? bv.addCents : null,
        add_display: bv.addCents !== undefined ? money(bv.addCents) : null
      } : null
    });
  });

  /* EACH WOOD'S COUNTS AND ITS CUSTOM CURVE (wood-type-1). The prices are the same for both. */
  const woodTypes = WOOD_TYPES.map((wt) => {
    const wp = packagesFor(std, wt);
    const ends = [1, wp.FRESHMAN.count, wp.SOPHOMORE.count, Math.round((wp.SOPHOMORE.count + wp.JUNIOR.count) / 2),
      wp.JUNIOR.count];
    return {
      wood_type: wt, label: WOOD_LABELS[wt],
      counts: { FRESHMAN: wp.FRESHMAN.count, SOPHOMORE: wp.SOPHOMORE.count, JUNIOR: wp.JUNIOR.count },
      custom_curve: ends.map((c) => ({ count: c, total_cents: Pricing.customTotalCents(c, wp),
        total_display: money(Pricing.customTotalCents(c, wp)) }))
    };
  });

  return {
    rev: std.rev,
    active: std.active,
    created_at: std.createdAt,
    note: std.note,
    wood_matters: woodMatters(std),
    wood_types: woodTypes,
    /* editable inputs — the ONLY things the operator sets */
    inputs: {
      FRESHMAN: { count: p.FRESHMAN.count, price: p.FRESHMAN.price },
      SOPHOMORE: { count: p.SOPHOMORE.count, price: p.SOPHOMORE.price },
      JUNIOR: { count: p.JUNIOR.count, price: p.JUNIOR.price },
      /* Mexican wood: counts only (its prices are the ones above). */
      MEXICAN: std.woodCounts && std.woodCounts.MEXICAN ? {
        FRESHMAN: { count: packagesFor(std, 'MEXICAN').FRESHMAN.count },
        SOPHOMORE: { count: packagesFor(std, 'MEXICAN').SOPHOMORE.count },
        JUNIOR: { count: packagesFor(std, 'MEXICAN').JUNIOR.count } } : null,
      dump_discount_percent: round2(std.dumpDiscount * 100),
      better_value_percent: Math.round(std.betterValueThreshold * 100),
      senior_sections: std.seniorSections,
      senior_junior_equivalents: Pricing.seniorJe(p),
      recheck_tolerance_percent: Math.round(std.recheckTolerance * 100)
    },
    /* everything below is DERIVED — never entered, never stored */
    derived: {
      packages,
      senior: {
        sections: std.seniorSections,
        loads: Pricing.SENIOR_LOADS,
        junior_equivalents: Pricing.seniorJe(p),
        load_count: Pricing.seniorLoadCount(p),
        price_fixed: true,
        total_count: seniorCount,
        price_cents: seniorPriceCents,
        price_display: money(seniorPriceCents)
      },
      custom_boundaries: boundaries,
      custom_curve: customCurve,
      better_value: betterValue,
      recheck: {
        tolerance_percent: Math.round(std.recheckTolerance * 100),
        example_sophomore_low: Math.floor(p.SOPHOMORE.count * (1 - std.recheckTolerance)),
        example_sophomore_high: Math.ceil(p.SOPHOMORE.count * (1 + std.recheckTolerance))
      }
    }
  };
}

/* Price one stop from ITS stamped revision. Used by route snapshots, money
   math, and the driver's custom final-count edit — one implementation, so a
   changed count can never reprice one place and not another. */
export function priceStop(std, { pkg, service, customPieces, amountOverrideCents, atDoorDump, woodType }) {
  /* The stop's wood picks the counts (wood-type-1); a one-list revision ignores it. No wood = secondary (price-calc-1). */
  const wood = Pricing.woodOrDefault(woodType);
  const p = packagesFor(std, wood);
  const key = String(pkg || '').toUpperCase();
  let baseCents = null;
  let basis = 'STANDARD';

  if (key === 'CUSTOM') {
    const pieces = Number(customPieces) || 0;
    baseCents = pieces > 0 ? Pricing.customTotalCents(pieces, p) : 0;
    basis = 'CUSTOM_FORMULA';
  } else if (key === 'SENIOR') {
    baseCents = Pricing.seniorPriceCents(p);
  } else if (p[key]) {
    baseCents = toCents(p[key].price);
  }

  /* Pre-selected dumping discounts; dumping decided at the door does not.
     The rule itself is pricing.js's, the one the Driver app calls (LD-6). */
  const dumpedApplies = Pricing.dumpDiscountApplies(service, atDoorDump);
  const afterDump = (baseCents === null) ? null
    : (dumpedApplies ? dumpedCents(baseCents, std.dumpDiscount) : baseCents);

  const overridden = amountOverrideCents !== null && amountOverrideCents !== undefined && amountOverrideCents !== '';
  const finalCents = overridden ? Math.round(Number(amountOverrideCents)) : afterDump;

  return {
    standards_rev: std.rev,
    wood_type: wood,
    basis: overridden ? 'ORDER_TOTAL_OVERRIDE' : basis,
    base_cents: baseCents,
    dump_discount_applied: dumpedApplies,
    dump_discount_cents: (baseCents !== null && dumpedApplies) ? baseCents - afterDump : 0,
    amount_due_cents: finalCents,
    amount_due_display: finalCents === null ? '' : money(finalCents),
    target_count: targetCount(key, p),
    better_value: key === 'CUSTOM' && Number(customPieces) > 0
      ? Pricing.betterValue(Number(customPieces), p) || null
      : null
  };
}

/* THE SERVICE A COUNTED CUSTOM STOP IS PRICED WITH (LD-6, 2026-09-29).

   The phone sends the service it recorded at the door (`service`) and whether a
   dump was decided there (`at_door_dump`) with the final count. The price
   follows that FINAL service; the discount follows pricing.js's rule, so it is
   never granted to a dump the order did not pre-select, whatever a phone says.
   A payload without a service (an older phone) is priced with the order's. */
export function doorService(orderedService, payload) {
  const said = String((payload && payload.service) || '').toUpperCase().trim();
  const ordered = String(orderedService || '').toUpperCase();
  const service = (said === 'STACKED' || said === 'DUMPED') ? said : ordered;
  const atDoorDump = !!(payload && payload.at_door_dump) || Pricing.isDumpedAtDoor(ordered, service);
  return { service, atDoorDump, changed_at_door: service !== ordered };
}

/* THE WOOD A COUNTED CUSTOM STOP IS PRICED WITH (wood-type-1, 2026-10-24) — the same shape as the
   service above. The driver says at the door, before counting, whether it is Mexican or normal
   wood; the phone sends what it said (`wood_type`) with the count, and prices the count with that
   wood's curve. The server prices the same count with the same wood. A payload without a wood (an
   older phone) is priced with the stop's own wood, which approval stamped from the order and the
   day; a stop with no wood at all is SECONDARY (price-calc-1: it was NORMAL, against the owner's 11/8 rule). */
export function doorWood(stopWood, payload) {
  const said = normalizeWoodType(payload && payload.wood_type);
  const stop = normalizeWoodType(stopWood);
  const wood = said || stop || DEFAULT_WOOD_TYPE;
  return { wood, said_at_door: !!said, changed_at_door: !!said && wood !== (stop || DEFAULT_WOOD_TYPE) };
}

/* A driver's final custom count, priced — the one call both the payment check
   and the repricing in driver/events.js make. */
export function priceCountedCustom(std, orderedService, payload, stopWood = null) {
  const door = doorService(orderedService, payload);
  const wood = doorWood(stopWood, payload);
  const priced = priceStop(std, {
    pkg: 'CUSTOM', service: door.service, customPieces: Number(payload && payload.custom_pieces),
    amountOverrideCents: null, atDoorDump: door.atDoorDump, woodType: wood.wood
  });
  return { ...priced, final_service: door.service, at_door_dump: door.atDoorDump,
    service_changed_at_door: door.changed_at_door,
    final_wood_type: wood.wood, wood_changed_at_door: wood.changed_at_door };
}

function targetCount(key, p) {
  if (key === 'SENIOR') return Pricing.seniorTotalCount(p);
  if (key === 'CUSTOM') return null;
  return p[key] ? p[key].count : null;
}

/* Create a new revision. Additive: the previous revision stays readable so any
   stop stamped with it still prices correctly. */
export async function saveStandards(db, input, actor) {
  const current = await getActiveStandards(db);
  const packages = JSON.parse(JSON.stringify(current.packages));

  ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach((key) => {
    const incoming = input && input[key];
    if (!incoming) return;
    if (incoming.count !== undefined && incoming.count !== null && incoming.count !== '') {
      const n = Math.round(Number(incoming.count));
      if (!isFinite(n) || n <= 0) throw new Error(key + ' count must be a positive whole number');
      packages[key].count = n;
    }
    if (incoming.price !== undefined && incoming.price !== null && incoming.price !== '') {
      const v = Number(incoming.price);
      if (!isFinite(v) || v <= 0) throw new Error(key + ' price must be a positive number');
      packages[key].price = v;
    }
  });

  if (packages.FRESHMAN.count >= packages.SOPHOMORE.count ||
      packages.SOPHOMORE.count >= packages.JUNIOR.count) {
    throw new Error('Counts must increase: Freshman < Sophomore < Junior');
  }

  /* THE MEXICAN COUNTS RIDE FORWARD LIKE THE WAGE (wood-type-1). A price edit must not drop the
     second wood, so a revision without them takes the current ones (or the owner's 10/24 numbers),
     and `input.MEXICAN` edits them. Counts only, and they must increase like the normal ones. */
  const woodCounts = JSON.parse(JSON.stringify(current.woodCounts || DEFAULT_WOOD_COUNTS));
  const mx = input && input.MEXICAN;
  if (mx) {
    ['FRESHMAN', 'SOPHOMORE', 'JUNIOR'].forEach((key) => {
      const v = mx[key] && typeof mx[key] === 'object' ? mx[key].count : mx[key];
      if (v === undefined || v === null || v === '') return;
      const n = Math.round(Number(v));
      if (!isFinite(n) || n <= 0) throw new Error('Secondary wood ' + key + ' count must be a positive whole number');
      woodCounts.MEXICAN = woodCounts.MEXICAN || {};
      woodCounts.MEXICAN[key] = { count: n };
    });
  }
  const mxp = Pricing.packagesForWood(packages, woodCounts, 'MEXICAN');
  if (mxp.FRESHMAN.count >= mxp.SOPHOMORE.count || mxp.SOPHOMORE.count >= mxp.JUNIOR.count) {
    throw new Error('Secondary wood counts must increase: Freshman < Sophomore < Junior');
  }
  if (packages.FRESHMAN.price >= packages.SOPHOMORE.price ||
      packages.SOPHOMORE.price >= packages.JUNIOR.price) {
    throw new Error('Prices must increase: Freshman < Sophomore < Junior');
  }

  const pct = (v, fallback) => (v === undefined || v === null || v === '' ? fallback : Number(v));
  const dumpBp = Math.round(pct(input.dump_discount_percent, current.dumpDiscount * 100) * 100);
  const bvBp = Math.round(pct(input.better_value_percent, current.betterValueThreshold * 100) * 100);
  const recheckBp = Math.round(pct(input.recheck_tolerance_percent, current.recheckTolerance * 100) * 100);
  const sections = Math.round(pct(input.senior_sections, current.seniorSections));
  /* THE SENIOR'S SIZE (senior-3-1): Junior-equivalents, one decimal, carried forward in the
     packages like the counts. A revision that never set it reads the owner's 3.1 (pricing.js). */
  if (input.senior_junior_equivalents !== undefined && input.senior_junior_equivalents !== null &&
      input.senior_junior_equivalents !== '') {
    const je = Math.round(Number(input.senior_junior_equivalents) * 10) / 10;
    if (!isFinite(je) || je < 1 || je > 6) throw new Error('Senior size must be between 1 and 6 Juniors');
    packages.SENIOR_JE = je;
  }

  const nextRevRow = await db.prepare(`SELECT MAX(rev) AS m FROM standards_revisions`).first();
  const rev = Number((nextRevRow && nextRevRow.m) || 0) + 1;
  const id = newId('std');
  const ts = nowIso();

  await db.prepare(`UPDATE standards_revisions SET active = 0`).run();
  await db.prepare(
    /* THE WAGE IS CARRIED FORWARD, NOT RE-DEFAULTED (MB1). A new revision took the column's
       DEFAULT of 1600, so changing a wood price silently reset the driver hourly rate to $16.00
       — a pay cut nobody typed and nobody would see. A revision is about prices; it leaves
       compensation exactly as it found it. */
    `INSERT INTO standards_revisions
       (id, rev, packages_json, dump_discount_bp, better_value_bp, senior_sections,
        recheck_tolerance_bp, note, created_at, created_by, active, driver_hourly_cents, wood_counts_json)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1,
            COALESCE((SELECT driver_hourly_cents FROM standards_revisions
                       ORDER BY rev DESC LIMIT 1), 1600), ?`
  ).bind(id, rev, JSON.stringify(packages), dumpBp, bvBp, sections, recheckBp,
    input.note || null, ts, (actor && actor.id) || 'operator', JSON.stringify(woodCounts)).run();

  await audit(db, {
    actorType: (actor && actor.type) || 'OPERATOR', actorId: (actor && actor.id) || 'operator',
    action: 'STANDARDS_SAVE', entityType: 'standards', entityId: id,
    before: { rev: current.rev, packages: current.packages, wood_counts: current.woodCounts || null },
    after: { rev, packages, wood_counts: woodCounts }
  });

  return getStandardsByRev(db, rev);
}

/* ---------- small money helpers (integer cents, half-up, no floats) ---------- */

function toCents(dollars) { return Math.round(Number(dollars) * 100); }
function dumpedCents(cents, discount) {
  /* pricing.js owns the arithmetic (LD-6): the shipped 2.5% is its exact integer
     rule, and a non-default rate rounds the DISCOUNT half-up and subtracts it. */
  return Pricing.discountedCents(cents, discount);
}
function money(cents) {
  if (cents === null || cents === undefined) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return sign + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
}
function round2(n) { return Math.round(n * 100) / 100; }
