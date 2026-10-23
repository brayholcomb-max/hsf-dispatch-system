/* ADDRESS TRUTH (address-truth-1, migration 0110, Operator 5.0H.144.0 / Driver 4.26.3).
 *
 * WHAT HAPPENED. Friday 10/23 Conrad tapped the map button for his first stop and drove to the wrong town. Greg
 * Hallingham typed "795 Maple Hollow Rd, Cumming, 30076": 30076 is Roswell, and Maple Hollow Rd is in Roswell. The next
 * stop, Nancy Mallingham, "311 Willow Bend Trail, Cumming 30115", is in Canton; Sunday's Shawn Bansworth, "2972 Fern Creek Rd,
 * Cumming, 30518", is in Buford. Customers type the wrong town (often the website's old default "Cumming", or a
 * postal town), and Apple Maps and Waze trust the town over the ZIP. No address had ever been checked on a map.
 *
 * THE RULE NOW. Every address is checked when the order arrives and every time it is edited:
 *
 *   VERIFIED     the map found the house (rooftop / range-interpolated / a street address), the match was not
 *                partial, and the town the customer typed is a town of that ZIP (or no town was typed).
 *   NEEDS_LOOK   the typed town is not a town of the ZIP (all three Friday cases; judged even with the map off), or,
 *                when the map answered: a partial or street-level match, no house number, no ZIP, several
 *                candidates, or nothing found. A suggested correction is
 *                offered when one can be worked out: the street, the ZIP's own town, GA, the ZIP.
 *   NOT_CHECKED  the map could not be asked (off, or down) and nothing about the text is wrong. Checked again
 *                later; it never blocks or loses anything.
 *   KEPT         a person looked at a NEEDS_LOOK card and kept the address as typed.
 *
 * The town/ZIP check needs no network: ZIP_TOWNS below is the USPS town of every ZIP in HSF's area (first name) and
 * the other names the Postal Service accepts for it. That is what catches a wrong town: Google itself does not flag
 * "110 E Main St, Roswell, GA 30040" (tested 2026-10-23), it quietly answers the ZIP.
 *
 * THE MAP LOOKUP. One Google request per distinct address, ever (address_lookup_cache). HSF's server key is
 * restricted to the Routes API, and the Geocoding API is not enabled on the project (HSF_MAP_COST.md), so the
 * default lookup is a Compute Routes request from the address to itself with the `geocodingResults` field: Google's
 * own geocoder answers with the place types, the place id, whether the match was partial, and the coordinates.
 * Compute Routes Essentials is 10,000 free requests a month; HSF adds about one per order. Setting
 * HSF_GEOCODING_API=true (after enabling the Geocoding API on the key) switches to the Geocoding API, which adds the
 * formatted address and the ZIP and town Google found. Same 10,000 free.
 *
 * NEVER BLOCKS INTAKE. Every caller runs this after the order is saved, and every failure is swallowed: an order is
 * never lost or refused because a map did not answer.
 */
import { newId, nowIso } from './db.mjs';
import { addressKey } from './geo-provider.mjs';
import { mapsMode } from './geo-adapter.mjs';
import { testControlsEnabled } from './http.mjs';

export const ADDRESS_STATUS = ['VERIFIED', 'NEEDS_LOOK', 'NOT_CHECKED', 'KEPT'];

/* ---------------------------------------------------------------------------
   THE TOWNS OF EACH ZIP (USPS default town first, then the other names USPS accepts).
   Forsyth and the counties around it: north Fulton, Cherokee, Dawson, Lumpkin, Pickens, Hall, Gwinnett, Cobb,
   Barrow, Jackson, north DeKalb. A ZIP not listed is not judged by this table (the map still checks it).
   --------------------------------------------------------------------------- */
export const ZIP_TOWNS = {
  /* Forsyth */
  '30028': ['Cumming'], '30040': ['Cumming'], '30041': ['Cumming'],
  /* north Fulton */
  '30004': ['Alpharetta', 'Milton'], '30005': ['Alpharetta', 'Johns Creek', 'Milton'],
  '30009': ['Alpharetta', 'Milton'], '30022': ['Alpharetta', 'Johns Creek'], '30023': ['Alpharetta'],
  '30075': ['Roswell', 'Mountain Park'], '30076': ['Roswell'], '30077': ['Roswell'],
  '30097': ['Duluth', 'Johns Creek'], '30350': ['Atlanta', 'Sandy Springs', 'Dunwoody'],
  '30328': ['Atlanta', 'Sandy Springs'], '30327': ['Atlanta', 'Sandy Springs'], '30342': ['Atlanta', 'Sandy Springs'],
  '30338': ['Atlanta', 'Dunwoody', 'Sandy Springs'], '30346': ['Atlanta', 'Dunwoody'],
  '30360': ['Atlanta', 'Doraville', 'Dunwoody'], '30319': ['Atlanta', 'Brookhaven'], '30341': ['Atlanta', 'Chamblee'],
  '30340': ['Atlanta', 'Doraville'], '30345': ['Atlanta'],
  /* Cherokee */
  '30114': ['Canton'], '30115': ['Canton'], '30142': ['Holly Springs'], '30107': ['Ball Ground'],
  '30183': ['Waleska'], '30188': ['Woodstock', 'Holly Springs'], '30189': ['Woodstock'],
  '30101': ['Acworth'], '30102': ['Acworth'],
  /* Dawson, Lumpkin, Pickens */
  '30534': ['Dawsonville'], '30533': ['Dahlonega'], '30597': ['Dahlonega'],
  '30143': ['Jasper', 'Big Canoe'], '30148': ['Marble Hill'], '30175': ['Talking Rock'], '30177': ['Thane'],
  /* Hall */
  '30501': ['Gainesville'], '30503': ['Gainesville'], '30504': ['Gainesville'], '30506': ['Gainesville'],
  '30507': ['Gainesville'], '30542': ['Flowery Branch'], '30566': ['Oakwood'], '30527': ['Clermont'],
  '30554': ['Lula'], '30564': ['Murrayville'], '30543': ['Gillsville'], '30510': ['Alto'],
  /* Gwinnett */
  '30518': ['Buford', 'Sugar Hill', 'Rest Haven'], '30519': ['Buford'], '30515': ['Buford'],
  '30024': ['Suwanee', 'Johns Creek'], '30043': ['Lawrenceville'], '30044': ['Lawrenceville'],
  '30045': ['Lawrenceville'], '30046': ['Lawrenceville'], '30042': ['Lawrenceville'], '30049': ['Lawrenceville'],
  '30019': ['Dacula'], '30017': ['Grayson'], '30039': ['Snellville'], '30078': ['Snellville'],
  '30047': ['Lilburn'], '30052': ['Loganville'], '30071': ['Norcross', 'Peachtree Corners'],
  '30092': ['Norcross', 'Peachtree Corners', 'Berkeley Lake'], '30093': ['Norcross'],
  '30096': ['Duluth', 'Berkeley Lake', 'Peachtree Corners'], '30095': ['Duluth'], '30098': ['Duluth'],
  '30084': ['Tucker'], '30087': ['Stone Mountain'], '30548': ['Hoschton'], '30517': ['Braselton'],
  /* Barrow, Jackson, Walton */
  '30011': ['Auburn'], '30680': ['Winder'], '30620': ['Bethlehem'], '30656': ['Monroe'],
  '30549': ['Jefferson'], '30529': ['Commerce'], '30558': ['Maysville'], '30567': ['Pendergrass'], '30575': ['Talmo'],
  /* Cobb */
  '30008': ['Marietta'], '30060': ['Marietta'], '30062': ['Marietta'], '30064': ['Marietta'], '30066': ['Marietta'],
  '30067': ['Marietta'], '30068': ['Marietta'], '30144': ['Kennesaw'], '30152': ['Kennesaw'],
  '30080': ['Smyrna'], '30082': ['Smyrna'], '30339': ['Atlanta', 'Vinings'], '30126': ['Mableton'],
  '30127': ['Powder Springs'], '30106': ['Austell']
};

/* How customers write a town, folded to one spelling. */
const TOWN_ALIASES = {
  'cummings': 'cumming', 'cuming': 'cumming', 'lyle creek': 'johns creek', 'johns ck': 'johns creek',
  'sugarhill': 'sugar hill', 'peachtree crnrs': 'peachtree corners', 'flowerybranch': 'flowery branch',
  'alpharettta': 'alpharetta', 'alphretta': 'alpharetta', 'suwannee': 'suwanee', 'dawsonvile': 'dawsonville',
  'mt park': 'mountain park', 'ballground': 'ball ground'
};

export function normTown(s) {
  const t = String(s || '').toLowerCase().replace(/[.']/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  return TOWN_ALIASES[t] || t;
}

/* Every town name in the table, longest first, for finding a town at the end of an address with no commas. */
const KNOWN_TOWNS = [...new Set(Object.values(ZIP_TOWNS).flat().map(normTown).concat(Object.keys(TOWN_ALIASES)))]
  .sort((a, b) => b.length - a.length);

function lev1(a, b) {
  /* At most one edit apart ("Cumming"/"Cummings", "Suwanee"/"Suwannee"): a typo, not another town. */
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

export function sameTown(a, b) {
  const x = normTown(a), y = normTown(b);
  if (!x || !y) return false;
  return x === y || (x.length >= 6 && y.length >= 6 && lev1(x, y));
}

/* The towns of a ZIP, or null when the table does not know it. */
export function townsOfZip(zip) { return ZIP_TOWNS[String(zip || '').slice(0, 5)] || null; }

const titleCase = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const UNIT_RE = /^(apt|apartment|unit|ste|suite|#|lot|bldg|building|trlr|trailer|rm|room)\b/i;

/* ---------------------------------------------------------------------------
   READING WHAT THE CUSTOMER TYPED
   "795 Maple Hollow Rd, Cumming, 30076" -> { street: '795 Maple Hollow Rd', number: '795', town: 'Cumming', zip: '30076' }
   --------------------------------------------------------------------------- */
export function parseAddress(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  const out = { raw: String(raw || ''), street: '', number: '', town: '', state: '', zip: '' };
  if (!s) return out;
  s = s.replace(/[,\s]*(?:usa|u\.s\.a\.?|united states(?: of america)?)\.?$/i, '').trim();
  /* "4015, Night Sky Ln" (production 10/25): a comma straight after the house number is not a new part. */
  s = s.replace(/^(\d+[a-z]?)\s*,\s*(?=[a-z])/i, '$1 ');
  /* The ZIP is the 5 digits at the end (a ZIP+4 is fine), never the house number at the start. */
  const zm = /^(.*\S)[\s,]+(\d{5})(?:-\d{4})?\.?$/.exec(s);
  if (zm && /[a-z]/i.test(zm[1])) { out.zip = zm[2]; s = zm[1].trim(); }
  s = s.replace(/[\s,]+$/, '');
  const sm = /^(.*\S)[\s,]+(ga|georgia)\.?$/i.exec(s);
  if (sm && /[a-z]/i.test(sm[1])) { out.state = 'GA'; s = sm[1].replace(/[\s,]+$/, '').trim(); }
  if (s.indexOf(',') !== -1) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (parts.length >= 2 && !/\d/.test(last) && !UNIT_RE.test(last)) {
      out.town = last;
      out.street = parts.slice(0, -1).join(', ');
    } else {
      out.street = parts.join(', ');
    }
  } else {
    /* No commas: a town is recognised only when it is one HSF's area actually has ("123 Main St Cumming"). */
    const lower = s.toLowerCase();
    for (const t of KNOWN_TOWNS) {
      if (lower.endsWith(' ' + t)) {
        const prefix = s.slice(0, s.length - t.length).trim();
        if (/^\d/.test(prefix) && prefix.split(' ').length >= 2) {
          out.town = s.slice(s.length - t.length);
          out.street = prefix;
        }
        break;
      }
    }
    if (!out.street) out.street = s;
  }
  const nm = /^(\d+[a-z]?)(?:[\s-]|$)/i.exec(out.street);
  out.number = nm ? nm[1] : '';
  return out;
}

/* "795 Maple Hollow Rd, Roswell, GA 30076": the street, the town, GA, the ZIP. */
export function composeAddress(street, town, zip) {
  return [String(street || '').trim(), town ? titleCase(town) : '',
    ('GA ' + (zip || '')).trim()].filter(Boolean).join(', ');
}

/* ---------------------------------------------------------------------------
   THE VERDICT. Pure: the typed text, plus what the map said (or null when it was not asked).
   `geo` = { status: 'OK'|'NOT_FOUND'|'ERROR', precision: 'ROOFTOP'|'RANGE'|'ADDRESS'|'STREET'|'AREA', partial,
             candidates, zip, town, formatted, lat, lng }
   --------------------------------------------------------------------------- */
const PRECISE = ['ROOFTOP', 'RANGE', 'ADDRESS'];

export function judgeAddress(raw, geo = null) {
  const p = parseAddress(raw);
  if (!p.street) return { status: null, reasons: [], parsed: p, suggested: null, formatted: null, says: null };
  const reasons = [];
  const zipTowns = p.zip ? townsOfZip(p.zip) : null;
  let suggested = null;

  /* With the map OFF only one thing is judged: a typed town that is not a town of the typed ZIP (a fact about the text,
     and the Friday failure). No house number and no ZIP are questions for the map: with the map on they are NEEDS_LOOK;
     with it off the address stays NOT_CHECKED and is checked when the map answers (the bridge retries every few hours). */
  const looked0 = geo && (geo.status === 'OK' || geo.status === 'NOT_FOUND');
  if (!p.number && looked0) reasons.push({ code: 'NO_STREET_NUMBER', says: 'There is no house number.' });
  if (!p.zip && looked0) reasons.push({ code: 'NO_ZIP', says: 'There is no ZIP code.' });
  if (p.zip && p.town && zipTowns && !zipTowns.some((t) => sameTown(t, p.town))) {
    reasons.push({ code: 'TOWN_ZIP_MISMATCH', typed_town: titleCase(p.town), zip: p.zip, zip_town: zipTowns[0],
      says: 'Typed ' + titleCase(p.town) + ', but ' + p.zip + ' is ' + zipTowns[0] + '.' });
    suggested = composeAddress(p.street, zipTowns[0], p.zip);
  }

  const looked = geo && (geo.status === 'OK' || geo.status === 'NOT_FOUND');
  if (geo && geo.status === 'NOT_FOUND') {
    reasons.push({ code: 'NOT_FOUND', says: 'The map could not find this address.' });
  }
  if (geo && geo.status === 'OK') {
    if (geo.partial) reasons.push({ code: 'PARTIAL_MATCH', says: 'The map matched only part of this address.' });
    if (PRECISE.indexOf(geo.precision) === -1) {
      reasons.push({ code: 'NOT_A_HOUSE', says: geo.precision === 'STREET'
        ? 'The map found the street, not the house.' : 'The map found only the area, not the house.' });
    }
    if (Number(geo.candidates) > 1) reasons.push({ code: 'SEVERAL_PLACES', says: 'The map found ' + geo.candidates + ' places with this address.' });
    if (geo.zip && p.zip && geo.zip !== p.zip) {
      reasons.push({ code: 'ZIP_DIFFERS', says: 'Typed ZIP ' + p.zip + ', but the map puts it in ' + geo.zip + '.' });
    }
    const already = reasons.some((r) => r.code === 'TOWN_ZIP_MISMATCH');
    if (!already && geo.town && p.town) {
      const ok = [geo.town].concat(townsOfZip(geo.zip || p.zip) || []).some((t) => sameTown(t, p.town));
      if (!ok) reasons.push({ code: 'TOWN_DIFFERS', typed_town: titleCase(p.town), map_town: geo.town,
        says: 'Typed ' + titleCase(p.town) + ', but the map puts it in ' + geo.town + '.' });
    }
    /* What the map knows that the customer left out (Geocoding API only: Routes does not say). */
    if (!suggested && geo.formatted && reasons.some((r) => ['NO_ZIP', 'ZIP_DIFFERS', 'TOWN_DIFFERS'].indexOf(r.code) !== -1) &&
        PRECISE.indexOf(geo.precision) !== -1 && !geo.partial) {
      suggested = String(geo.formatted).replace(/,\s*USA$/, '');
    }
  }

  const status = reasons.length ? 'NEEDS_LOOK' : (looked ? 'VERIFIED' : 'NOT_CHECKED');
  const town = p.town ? titleCase(p.town) : (zipTowns ? zipTowns[0] : (geo && geo.town) || '');
  const formatted = status === 'VERIFIED'
    ? ((geo && geo.formatted) ? String(geo.formatted).replace(/,\s*USA$/, '') : composeAddress(p.street, town, p.zip))
    : null;
  return { status, reasons, parsed: p, suggested, formatted, says: cardWords({ reasons, suggested }) };
}

/* "Check this address: typed Cumming, but 30076 is Roswell. Use 795 Maple Hollow Rd, Roswell, GA 30076?" */
export function cardWords({ reasons, suggested }) {
  if (!reasons || !reasons.length) return null;
  const mm = reasons.find((r) => r.code === 'TOWN_ZIP_MISMATCH');
  const first = mm ? 'typed ' + mm.typed_town + ', but ' + mm.zip + ' is ' + mm.zip_town + '.'
    : reasons.map((r) => r.says).join(' ');
  return 'Check this address: ' + first + (suggested ? ' Use ' + suggested + '?' : '');
}

/* ---------------------------------------------------------------------------
   ASKING THE MAP
   --------------------------------------------------------------------------- */
export const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';
const TIMEOUT_MS = 5000;

async function fetchJson(doFetch, url, init) {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), TIMEOUT_MS) : null;
  try {
    const res = await doFetch(url, { ...init, ...(ctl ? { signal: ctl.signal } : {}) });
    return await res.json();
  } finally { if (timer) clearTimeout(timer); }
}

/* Routes' geocodingResults place types -> how close to a house the answer is. */
export function precisionOfTypes(types) {
  const t = Array.isArray(types) ? types : [];
  if (t.some((x) => ['premise', 'subpremise', 'street_address'].indexOf(x) !== -1)) return 'ADDRESS';
  if (t.indexOf('route') !== -1 || t.indexOf('intersection') !== -1) return 'STREET';
  return 'AREA';
}

/* Compute Routes from the address to itself: Google geocodes it and says how. */
export function interpretRoutesGeocode(body) {
  if (!body || typeof body !== 'object') return { status: 'ERROR', reason: 'No response' };
  if (body.error) return { status: 'ERROR', reason: String(body.error.status || body.error.message || 'error') };
  const g = body.geocodingResults && body.geocodingResults.destination;
  if (!g) return { status: 'ERROR', reason: 'No geocoding result' };
  if (g.geocoderStatus && g.geocoderStatus.code) return { status: 'NOT_FOUND', reason: g.geocoderStatus.message || 'not found' };
  const leg = body.routes && body.routes[0] && body.routes[0].legs && body.routes[0].legs[0];
  const ll = leg && leg.endLocation && leg.endLocation.latLng;
  return {
    status: 'OK', precision: precisionOfTypes(g.type), partial: !!g.partialMatch, candidates: 1,
    place_id: g.placeId || null, types: g.type || [], zip: null, town: null, formatted: null,
    lat: ll && typeof ll.latitude === 'number' ? ll.latitude : null,
    lng: ll && typeof ll.longitude === 'number' ? ll.longitude : null
  };
}

export function interpretGeocodingApi(body) {
  if (!body || typeof body !== 'object') return { status: 'ERROR', reason: 'No response' };
  if (body.status === 'ZERO_RESULTS') return { status: 'NOT_FOUND', reason: 'ZERO_RESULTS' };
  if (body.status !== 'OK' || !Array.isArray(body.results) || !body.results.length) {
    return { status: 'ERROR', reason: String(body.status || 'error') };
  }
  const r = body.results[0];
  const comp = (type) => ((r.address_components || []).find((c) => (c.types || []).indexOf(type) !== -1) || {}).long_name || null;
  const lt = r.geometry && r.geometry.location_type;
  const loc = r.geometry && r.geometry.location;
  return {
    status: 'OK', precision: lt === 'ROOFTOP' ? 'ROOFTOP' : (lt === 'RANGE_INTERPOLATED' ? 'RANGE'
      : ((r.types || []).indexOf('route') !== -1 ? 'STREET' : 'AREA')),
    partial: !!r.partial_match, candidates: body.results.length, place_id: r.place_id || null, types: r.types || [],
    zip: comp('postal_code'), town: comp('locality') || comp('postal_town') || comp('neighborhood'),
    formatted: r.formatted_address || null,
    lat: loc && typeof loc.lat === 'number' ? loc.lat : null, lng: loc && typeof loc.lng === 'number' ? loc.lng : null
  };
}

/* Test controls only: a deterministic map with no network (X-HSF-Test-Geocoder: fixture), or one that is down. */
function fixtureLookup(address) {
  if (/\bnowhere\b/i.test(address)) return { status: 'NOT_FOUND', reason: 'fixture' };
  let h = 0;
  const k = addressKey(address);
  for (let i = 0; i < k.length; i++) h = ((h * 31) + k.charCodeAt(i)) >>> 0;
  return { status: 'OK', precision: /\bstreet only\b/i.test(address) ? 'STREET' : 'ADDRESS', partial: false, candidates: 1,
    place_id: 'fixture:' + h.toString(36), types: ['street_address'], zip: null, town: null, formatted: null,
    lat: Number((34.15 + (h % 1200) / 10000).toFixed(6)), lng: Number((-84.50 - ((h >> 11) % 1200) / 10000).toFixed(6)) };
}

/* Which map, if any, this request may ask. Null = none: nothing is fetched and nothing is spent. */
export function geocoderFor(env, request = null) {
  if (request && testControlsEnabled(env)) {
    const h = String((request.headers && request.headers.get && request.headers.get('X-HSF-Test-Geocoder')) || '').toLowerCase();
    if (h === 'fixture') return { name: 'FIXTURE', lookup: async (a) => fixtureLookup(a) };
    if (h === 'down') return { name: 'FIXTURE_DOWN', cache: false, lookup: async () => { throw new Error('the map is down (test)'); } };
  }
  if (mapsMode(env).mode !== 'LIVE') return null;
  if (String((env && env.HSF_GEOCODING_API) || '').toLowerCase() === 'true') {
    return { name: 'GOOGLE_GEOCODING', lookup: async (address, doFetch) => interpretGeocodingApi(await fetchJson(doFetch,
      GEOCODE_URL + '?address=' + encodeURIComponent(address) + '&components=country:US&key=' + encodeURIComponent(env.HSF_MAPS_API_KEY),
      { method: 'GET' })) };
  }
  return { name: 'GOOGLE_ROUTES', lookup: async (address, doFetch) => interpretRoutesGeocode(await fetchJson(doFetch, ROUTES_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.HSF_MAPS_API_KEY,
      'X-Goog-FieldMask': 'routes.legs.endLocation,geocodingResults' },
    body: JSON.stringify({ origin: { address }, destination: { address }, travelMode: 'DRIVE', regionCode: 'us' })
  })) };
}

/* One lookup per distinct address per provider, ever. An ERROR is never cached (the next check asks again). */
export async function lookupAddress(db, geocoder, address, { fetchImpl = null } = {}) {
  if (!geocoder || !String(address || '').trim()) return null;
  const key = addressKey(address);
  if (geocoder.cache !== false) {
    const hit = await db.prepare(
      `SELECT status, latitude, longitude, place_id, facts_json FROM address_lookup_cache
        WHERE address_key = ? AND provider = ?`).bind(key, geocoder.name).first().catch(() => null);
    if (hit) {
      let f = {};
      try { f = JSON.parse(hit.facts_json || '{}') || {}; } catch { f = {}; }
      return { ...f, status: hit.status, lat: hit.latitude, lng: hit.longitude, place_id: hit.place_id, from_cache: true };
    }
  }
  let r;
  try { r = await geocoder.lookup(address, fetchImpl || fetch); }
  catch (e) { return { status: 'ERROR', reason: String((e && e.message) || e) }; }
  if (!r || (r.status !== 'OK' && r.status !== 'NOT_FOUND')) return r || { status: 'ERROR', reason: 'no answer' };
  if (geocoder.cache !== false) {
    const facts = { precision: r.precision || null, partial: !!r.partial, candidates: r.candidates || 1, zip: r.zip || null,
      town: r.town || null, formatted: r.formatted || null, types: r.types || [] };
    await db.prepare(
      `INSERT OR IGNORE INTO address_lookup_cache (id, address_key, provider, status, latitude, longitude, place_id, facts_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(newId('alc'), key, geocoder.name, r.status,
      r.lat ?? null, r.lng ?? null, r.place_id || null, JSON.stringify(facts), nowIso()).run().catch(() => {});
  }
  return { ...r, from_cache: false };
}

/* ---------------------------------------------------------------------------
   CHECKING ONE ORDER, AND WRITING THE ANSWER ON IT
   --------------------------------------------------------------------------- */
export async function checkOrderAddress(env, db, orderId, { request = null, fetchImpl = null, addressChanged = false,
                                                         force = false } = {}) {
  const o = await db.prepare(`SELECT id, address, address_status, address_checked_for FROM orders WHERE id = ?`).bind(orderId).first();
  if (!o) return null;
  const address = String(o.address || '').trim();
  const ts = nowIso();
  if (!address) {
    await db.prepare(
      `UPDATE orders SET address_status = NULL, address_checked_for = NULL, address_formatted = NULL, address_suggested = NULL,
              address_suggested_lat = NULL, address_suggested_lng = NULL, address_reasons_json = NULL, address_checked_at = ?
        WHERE id = ?`).bind(ts, orderId).run();
    return { status: null };
  }
  /* A person already kept this exact text: their answer stands until the address changes. */
  if (o.address_status === 'KEPT' && o.address_checked_for === address) return { status: 'KEPT' };
  /* Already answered for this exact text (only NOT_CHECKED is worth asking again). */
  if (!force && o.address_checked_for === address && o.address_status && o.address_status !== 'NOT_CHECKED') {
    return { status: o.address_status, unchanged: true };
  }

  const geocoder = geocoderFor(env, request);
  const geo = geocoder ? await lookupAddress(db, geocoder, address, { fetchImpl }) : null;
  const v = judgeAddress(address, geo && geo.status !== 'ERROR' ? geo : null);

  /* The suggested correction is looked up too, so USE THIS can land straight on VERIFIED. */
  let sug = null;
  if (v.status === 'NEEDS_LOOK' && v.suggested && geocoder) {
    const g2 = await lookupAddress(db, geocoder, v.suggested, { fetchImpl });
    const v2 = g2 && g2.status === 'OK' ? judgeAddress(v.suggested, g2) : null;
    if (v2 && v2.status === 'VERIFIED' && typeof g2.lat === 'number') sug = { lat: g2.lat, lng: g2.lng };
  }

  const verified = v.status === 'VERIFIED' && geo && typeof geo.lat === 'number';
  const status = v.status === 'VERIFIED' && !verified ? 'NOT_CHECKED' : v.status;
  const provider = geocoder ? geocoder.name : 'NONE';
  await db.prepare(
    `UPDATE orders SET address_status = ?, address_checked_for = ?, address_formatted = ?, address_suggested = ?,
            address_suggested_lat = ?, address_suggested_lng = ?, address_reasons_json = ?, address_provider = ?,
            address_checked_at = ?, address_decided_by = NULL, address_decided_at = NULL
      WHERE id = ?`).bind(status, address, verified ? v.formatted : null, v.suggested || null,
    sug ? sug.lat : null, sug ? sug.lng : null, JSON.stringify(v.reasons || []), provider, ts, orderId).run();

  /* THE PIN FOLLOWS THE ADDRESS. A verified address writes its point; an edited address that is not verified
     drops the old one (it belonged to the old text), so no screen or planner keeps a pin for the wrong house. */
  if (verified) {
    await db.prepare(
      `UPDATE orders SET geocode_lat = ?, geocode_lng = ?, geocode_status = 'OK', geocode_place_id = ?, geocode_checked_at = ?
        WHERE id = ?`).bind(geo.lat, geo.lng, geo.place_id || null, ts, orderId).run();
  } else if (addressChanged) {
    await db.prepare(
      `UPDATE orders SET geocode_lat = NULL, geocode_lng = NULL, geocode_status = NULL, geocode_place_id = NULL,
              geocode_checked_at = NULL WHERE id = ?`).bind(orderId).run();
  }
  return { status, says: v.says, suggested: v.suggested || null, formatted: verified ? v.formatted : null,
    reasons: v.reasons, provider, map_error: geo && geo.status === 'ERROR' ? geo.reason || 'error' : null };
}

/* The same check, never throwing: for intake and edit paths, where nothing may fail because of a map. */
export async function checkOrderAddressQuietly(env, db, orderId, opts = {}) {
  try { return await checkOrderAddress(env, db, orderId, opts); }
  catch { return null; }
}

/* Open orders, ahead or undated. */
export const OPEN_ORDER_SQL = `o.archived_at IS NULL AND COALESCE(o.pre_cutover, 0) = 0
  AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
  AND UPPER(COALESCE(o.order_status, '')) IN ('NEW', 'ACKNOWLEDGED', 'SCHEDULED', 'ASSIGNED')
  AND TRIM(COALESCE(o.address, '')) != ''`;

/* THE BACKFILL (one Operator button, and a few at a time after each order-sheet poll). Checks every open order
   whose status is missing or is about another text, or (with `retry`) was NOT_CHECKED more than six hours ago. */
export async function checkOpenOrders(env, db, { request = null, fetchImpl = null, limit = 60, retry = true,
                                                 fromDate = null } = {}) {
  const retryBefore = new Date(Date.now() - 6 * 3600000).toISOString();
  const { results = [] } = await db.prepare(
    `SELECT o.id FROM orders o
      WHERE ${OPEN_ORDER_SQL}
        AND (? IS NULL OR COALESCE(o.planned_date, o.requested_date) IS NULL OR COALESCE(o.planned_date, o.requested_date) >= ?)
        AND (o.address_status IS NULL OR o.address_checked_for IS NOT o.address
             OR (? = 1 AND o.address_status = 'NOT_CHECKED' AND COALESCE(o.address_checked_at, '') < ?))
      ORDER BY COALESCE(o.planned_date, o.requested_date, '9999'), o.created_at
      LIMIT ?`).bind(fromDate, fromDate, retry ? 1 : 0, retryBefore, limit).all();
  let checked = 0;
  for (const r of results) {
    const res = await checkOrderAddressQuietly(env, db, r.id, { request, fetchImpl });
    if (res) checked++;
  }
  return { checked, considered: results.length };
}

/* Where the address stands now, for screens. A status about another text is no status. */
export function addressTruthOf(o) {
  if (!o || !String(o.address || '').trim()) return null;
  const current = o.address_checked_for !== null && o.address_checked_for !== undefined &&
    String(o.address_checked_for) === String(o.address || '').trim();
  const status = current ? (o.address_status || null) : null;
  let reasons = [];
  try { reasons = current && o.address_reasons_json ? JSON.parse(o.address_reasons_json) || [] : []; } catch { reasons = []; }
  return {
    status: status || 'NEVER_CHECKED',
    typed: String(o.address || '').trim(),
    formatted: status === 'VERIFIED' ? (o.address_formatted || null) : null,
    suggested: status === 'NEEDS_LOOK' ? (o.address_suggested || null) : null,
    reasons,
    says: status === 'NEEDS_LOOK' ? cardWords({ reasons, suggested: o.address_suggested || null }) : null,
    checked_at: current ? o.address_checked_at || null : null,
    decided_by: status === 'KEPT' ? o.address_decided_by || null : null
  };
}

/* WHERE THE DRIVER'S MAP GOES. Coordinates only for an address the map verified (the town can no longer mislead
   the map app); the verified address is the label. Anything else: null, and the phone uses the address text. */
export function navPointFor(o) {
  const t = addressTruthOf(o);
  if (!t || t.status !== 'VERIFIED') return null;
  const lat = Number(o.geocode_lat), lng = Number(o.geocode_lng);
  if (o.geocode_lat === null || o.geocode_lat === undefined || !isFinite(lat) || !isFinite(lng)) return null;
  return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)), label: t.formatted || t.typed, basis: 'VERIFIED' };
}

/* The three map apps, by point when there is one. Shared with the phone (app.js has the same three lines). */
export function navUrls(dest) {
  const pt = dest && typeof dest === 'object' && isFinite(Number(dest.lat)) && isFinite(Number(dest.lng)) &&
    dest.lat !== null && dest.lng !== null ? dest : null;
  const label = pt ? String(dest.label || '') : String(dest || '');
  if (pt) {
    const ll = Number(pt.lat) + ',' + Number(pt.lng);
    return {
      apple: 'https://maps.apple.com/?daddr=' + ll + '&q=' + encodeURIComponent(label || ll) + '&dirflg=d',
      google: 'https://www.google.com/maps/dir/?api=1&destination=' + ll + '&travelmode=driving&dir_action=navigate',
      waze: 'https://waze.com/ul?ll=' + ll + '&navigate=yes'
    };
  }
  return {
    apple: 'https://maps.apple.com/?daddr=' + encodeURIComponent(label) + '&dirflg=d',
    google: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(label) + '&travelmode=driving&dir_action=navigate',
    waze: 'https://waze.com/ul?q=' + encodeURIComponent(label) + '&navigate=yes'
  };
}
