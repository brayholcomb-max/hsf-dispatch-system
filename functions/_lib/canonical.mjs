/* Duplicate-order canonicalization.

   The problem this solves: the same real delivery can arrive more than once —
   a customer submits the website form twice, or the operator types a phone
   order that also came through the site. HSF must never create two route
   stops for one real delivery, and must never silently merge two genuinely
   different deliveries.

   Shape of the solution:
     1. Normalize the identity fields (phone, address, last name).
     2. Decide whether an incoming raw row belongs to the SAME CUSTOMER as an
        existing canonical order.
     3. If so, decide whether it is the SAME ORDER (duplicate), a DIFFERENT
        order (legitimate later delivery), or AMBIGUOUS (operator decides).

   Raw rows are always kept. Only the canonical `orders` row is deduped. */

/* ---------- normalization ---------- */

export function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  /* US 11-digit with country code collapses to the 10-digit line. */
  if (digits.length === 11 && digits[0] === '1') return digits.slice(1);
  return digits;
}

/* Street-suffix and unit spellings vary between a website form and a typed
   phone order. Normalizing them is what makes "2140 Split Rail Lane" and
   "2140 split rail ln." the same address. Unit numbers are KEPT: apt 2 and
   apt 3 are different households. */
const SUFFIXES = new Map(Object.entries({
  street: 'st', str: 'st', st: 'st',
  road: 'rd', rd: 'rd',
  lane: 'ln', ln: 'ln',
  drive: 'dr', dr: 'dr',
  court: 'ct', ct: 'ct',
  trail: 'trl', trl: 'trl',
  avenue: 'ave', av: 'ave', ave: 'ave',
  boulevard: 'blvd', blvd: 'blvd',
  circle: 'cir', cir: 'cir',
  place: 'pl', pl: 'pl',
  terrace: 'ter', ter: 'ter',
  parkway: 'pkwy', pkwy: 'pkwy',
  highway: 'hwy', hwy: 'hwy',
  way: 'way', run: 'run', path: 'path', bend: 'bend', ridge: 'ridge',
  north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  apartment: 'apt', apt: 'apt', unit: 'unit', suite: 'ste', ste: 'ste',
  building: 'bldg', bldg: 'bldg'
}));

/* US state names and abbreviations, plus the country. Only ever removed from
   the TAIL of an address — see normalizeAddress. */
const STATE_TOKENS = new Set([
  'al','ak','az','ar','ca','co','ct','de','fl','ga','hi','id','il','in','ia','ks',
  'ky','la','me','md','ma','mi','mn','ms','mo','mt','ne','nv','nh','nj','nm','ny',
  'nc','nd','oh','ok','or','pa','ri','sc','sd','tn','tx','ut','vt','va','wa','wv',
  'wi','wy','dc',
  'alabama','alaska','arizona','arkansas','california','colorado','connecticut',
  'delaware','florida','georgia','hawaii','idaho','illinois','indiana','iowa',
  'kansas','kentucky','louisiana','maine','maryland','massachusetts','michigan',
  'minnesota','mississippi','missouri','montana','nebraska','nevada','ohio',
  'oklahoma','oregon','pennsylvania','tennessee','texas','utah','vermont',
  'virginia','washington','wisconsin','wyoming'
]);

export function normalizeAddress(raw) {
  let s = String(raw || '').toLowerCase();
  s = s.replace(/[.,#]/g, ' ');
  s = s.replace(/[^a-z0-9\s\-]/g, ' ');
  let parts = s.split(/\s+/).filter(Boolean).map((w) => SUFFIXES.get(w) || w);

  /* ONE HOUSEHOLD, TYPED TWO WAYS, IS STILL ONE HOUSEHOLD.

     One customer received two deliveries for one order because his address was
     written "Ball Ground 30107" by the website and "Ball Ground GA, 30107" by
     hand. One token of difference, and `sameCustomer` treats any address
     mismatch as proof of a second destination — so the same person, with the
     same phone number, became two Saturdays' work.

     The state and the country are removed, but ONLY from the tail, and only
     around a ZIP. Stripping them anywhere would quietly merge "100 Georgia Ave"
     with "100 Ave", and a street genuinely named after a state is not a
     formatting artefact. The house number, street and ZIP — the parts that
     actually identify a driveway — are never touched. */
  while (parts.length > 2 && (parts[parts.length - 1] === 'usa' ||
        (parts[parts.length - 1] === 'states' && parts[parts.length - 2] === 'united'))) {
    parts = parts.slice(0, parts[parts.length - 1] === 'usa' ? -1 : -2);
  }
  const isZip = (w) => /^\d{5}(-\d{4})?$/.test(w || '');
  if (parts.length > 3 && isZip(parts[parts.length - 1]) &&
      STATE_TOKENS.has(parts[parts.length - 2])) {
    parts.splice(parts.length - 2, 1);
  } else if (parts.length > 2 && STATE_TOKENS.has(parts[parts.length - 1])) {
    parts = parts.slice(0, -1);
  }
  return parts.join(' ').trim();
}

/* AN ADDRESS WITH NO TOWN AND NO ZIP (intake-hardening-1, 2026-10-17).

   "412 Oak Hill Rd" is a real street in more than one Georgia town. The map finds one of them, the drive is
   measured to it, and the fee (or no fee) follows from a guess. The website does not insist on a town, so the
   confirmation asks instead (acknowledgment.mjs ACK_ASK_ADDRESS) and the waiting box keeps the order until the
   address is fixed (customer-waits.mjs). Nothing here changes the address.

   Complete means a 5-digit ZIP, or words after the street: a comma-separated part after the first ("..., Cumming"),
   or name words after the street suffix ("123 Main St Cumming"). Unit words ("Apt 4"), a state and "USA" are not a
   town. A blank address is a different problem (no address at all) and answers false here. */
const UNIT_OR_REGION = new Set(['apt', 'unit', 'ste', 'bldg', 'lot', 'usa', 'us', 'united', 'states',
  'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);
export function addressNeedsTown(raw) {
  const text = String(raw || '').trim();
  if (!text) return false;
  if (/\b\d{5}(?:-\d{4})?\b/.test(text)) return false;
  const meaningful = (part) => normalizeAddress(part).split(' ').filter(Boolean)
    .filter((w) => !UNIT_OR_REGION.has(w) && !STATE_TOKENS.has(w) && !/^\d+[a-z]?$/.test(w) && /[a-z]/.test(w));
  const parts = text.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length > 1 && parts.slice(1).some((p) => meaningful(p).length)) return false;
  const words = normalizeAddress(parts[0] || text).split(' ').filter(Boolean);
  const SUFFIX_WORDS = new Set([...SUFFIXES.values()].filter((v) => !['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw',
    'apt', 'unit', 'ste', 'bldg'].includes(v)));
  let last = -1;
  words.forEach((w, i) => { if (SUFFIX_WORDS.has(w)) last = i; });
  if (last === -1) return true;
  return !meaningful(words.slice(last + 1).join(' ')).length;
}

export function normalizeName(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z\s\-']/g, ' ')
    .replace(/\b(mr|mrs|ms|dr|jr|sr|ii|iii)\b/g, ' ')
    .split(/\s+/).filter(Boolean).join(' ').trim();
}

export function lastNameOf(raw) {
  const parts = normalizeName(raw).split(' ').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

/* Non-cryptographic hash. Fingerprints are identity buckets, not secrets —
   FNV-1a keeps this synchronous, which keeps the tests and the import path
   simple. Device tokens use SHA-256 (see auth.mjs). */
export function fnv1aHex(str) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = (h1 ^ c) >>> 0; h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (h2 ^ (c + i)) >>> 0; h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/* Normalized view of any inbound row or stored order. */
export function normalizeRow(row) {
  return {
    phone: normalizePhone(row.phone),
    address: normalizeAddress(row.address),
    name: normalizeName(row.customer_name ?? row.name),
    lastName: lastNameOf(row.customer_name ?? row.name),
    package: String(row.package || '').toUpperCase().trim(),
    service: String(row.service || '').toUpperCase().trim(),
    amountDueCents: (row.amount_due_cents === null || row.amount_due_cents === undefined)
      ? null : Number(row.amount_due_cents),
    timestamp: row.source_timestamp || row.created_at || null
  };
}

/* The customer/household key. Phone first, address+surname as the fallback for
   rows that arrived without a phone. */
export function identityKey(n) {
  if (n.phone) return 'p:' + n.phone;
  if (n.address) return 'a:' + n.address + '|' + n.lastName;
  return 'n:' + n.name;
}

/* What was ordered. Missing fields are wildcards, never conflicts — a partial
   row (no package yet) must still be able to match its complete twin. */
export function contentKey(n) {
  return [n.package || '*', n.service || '*'].join('|');
}

export function rawFingerprint(row) {
  const n = normalizeRow(row);
  return fnv1aHex(identityKey(n) + '#' + contentKey(n) + '#' + (n.amountDueCents ?? '*'));
}

/* ---------- comparison ---------- */

/* Same customer AND same delivery destination. Any positively-contradicted
   field (two different phones, two different addresses, two different
   surnames) is a hard mismatch: it means two different real deliveries. */
export function sameCustomer(a, b) {
  if (a.phone && b.phone && a.phone !== b.phone) return false;
  if (a.address && b.address && a.address !== b.address) return false;
  if (a.lastName && b.lastName && a.lastName !== b.lastName) return false;
  const sharedPhone = !!(a.phone && b.phone && a.phone === b.phone);
  const sharedAddress = !!(a.address && b.address && a.address === b.address);
  /* A shared name alone is never enough — "same address, different household"
     and "similar name, different address" must both stay separate. */
  return sharedPhone || sharedAddress;
}

/* A MIXED ORDER'S TWIN IS COMPARED BY ITS LINES (intake-dup-1, 2026-10-29).

   A website cart of "1x Sophomore | Custom — Fill the space" is written as two lines, so the stored order's
   `package` is the projection MIXED, while the row carries its FIRST line as its package. Compared by package,
   the website's second row for that same submission read SOPHOMORE against MIXED, and Hope's identical twin
   (SOURCE_A:310/311, same fingerprint) was flagged AMBIGUOUS as "different package/service". So when both sides
   say their lines, the lines are what is compared, by the same rule as a package: WHICH packages. A different
   quantity or piece count is not a second delivery (it never was for a single package); a merge says it to Lyle
   (orders.mjs mergeNews). Rows without lines compare by package, as before. */
export function lineSet(items) {
  if (!Array.isArray(items) || !items.length) return null;
  return [...new Set(items.map((i) => String(i.package || '').toUpperCase().trim()).filter(Boolean))].sort().join('+') || null;
}

/* True when the two rows describe incompatible orders (both state a value and
   the values differ). Missing values never conflict. `lines` is set only by a
   caller that has them (classifyIncoming); see lineSet. */
export function contentConflicts(a, b) {
  if (a.lines && b.lines) {
    if (a.lines !== b.lines) return true;
  } else if (a.package && b.package && a.package !== b.package) return true;
  if (a.service && b.service && a.service !== b.service) return true;
  return false;
}

export function daysBetween(aIso, bIso) {
  const a = Date.parse(aIso || ''), b = Date.parse(bIso || '');
  if (!isFinite(a) || !isFinite(b)) return Infinity;
  return Math.abs(a - b) / 86400000;
}

export const MERGE_WINDOW_DAYS = 3;      // resubmissions land within a few days
export const AMBIGUOUS_WINDOW_DAYS = 1;  // same customer, different order, same day

/* ONE SUBMISSION'S ROWS LAND MINUTES APART; A SECOND ORDER DOES NOT (intake-hardening-1, 2026-10-17).
   The website's complete and sparse rows, and a backup-form twin, arrive in the same bridge pass or the next one.
   Anything later that still merges (inside MERGE_WINDOW_DAYS) is the customer coming back, and what it adds is
   said to a person instead of folded in quietly. See orders.mjs mergeNews. */
export const SAME_SUBMISSION_MINUTES = 30;

/* AN ORDER THAT IS OVER CANNOT ABSORB A NEW ONE (intake-hardening-1, 2026-10-17).
   A merge attaches the incoming row to an order and keeps that order's date, lines and notes. Attached to a
   delivery that already happened, or one the customer called off, the new order simply does not exist: no stop,
   no card, and the new date and quantity gone. A closed order is never a merge candidate, so the row becomes its
   own order. The import's candidate query already excludes these; this is the same rule for any caller that
   hands classifyIncoming a list of its own. A row that does not say its status is treated as open, as before. */
export const CLOSED_ORDER_STATUSES = ['COMPLETED', 'CANCELED', 'CANCELLED', 'VOID'];
export const isClosedOrder = (o) => !!o && CLOSED_ORDER_STATUSES.includes(String(o.order_status || '').toUpperCase().trim());

/* Decide what an incoming row is, given the existing canonical orders.
   `existing` is an array of stored order rows (raw DB shape is fine). Either
   side may carry `items` (its package lines); see lineSet.

   Returns one of:
     { decision: 'DUPLICATE',  orderId, reason }  → attach raw row, do not create
     { decision: 'AMBIGUOUS',  orderId, reason }  → attach + raise ONE review flag
     { decision: 'NEW',        reason }           → create a canonical order
*/
export function classifyIncoming(incomingRow, existing = []) {
  const inc = { ...normalizeRow(incomingRow), lines: lineSet(incomingRow.items) };

  /* Newest candidates first: a resubmission almost always relates to the most
     recent order for that customer. */
  const candidates = existing
    .filter((o) => !isClosedOrder(o))
    .map((o) => ({ row: o, norm: { ...normalizeRow(o), lines: lineSet(o.items) } }))
    .filter((c) => sameCustomer(inc, c.norm))
    .sort((a, b) => String(b.norm.timestamp || '').localeCompare(String(a.norm.timestamp || '')));

  for (const c of candidates) {
    const dt = daysBetween(inc.timestamp, c.norm.timestamp);
    const conflict = contentConflicts(inc, c.norm);

    if (!conflict && dt <= MERGE_WINDOW_DAYS) {
      return {
        decision: 'DUPLICATE',
        orderId: c.row.id,
        reason: `Same customer and compatible order details within ${MERGE_WINDOW_DAYS} days`
      };
    }
    if (conflict && dt <= AMBIGUOUS_WINDOW_DAYS) {
      return {
        decision: 'AMBIGUOUS',
        orderId: c.row.id,
        reason: 'Same customer, different package/service on the same day — operator must confirm whether this is a correction or a second delivery'
      };
    }
  }

  return { decision: 'NEW', reason: candidates.length ? 'Same customer, but a separate later order' : 'No matching customer' };
}

/* Deterministic canonical key for a NEW order. The date component is what
   keeps a legitimate repeat order from colliding with the first one. */
export function canonicalKeyFor(row) {
  const n = normalizeRow(row);
  const day = (n.timestamp && String(n.timestamp).slice(0, 10)) || 'nodate';
  return fnv1aHex(identityKey(n)) + '-' + fnv1aHex(contentKey(n)) + '-' + day;
}
