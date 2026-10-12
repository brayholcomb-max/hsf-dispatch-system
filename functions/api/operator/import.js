/* POST /api/operator/import — TEMPORARY MANUAL BRIDGE for website orders.

   THIS IS NOT AUTOMATIC INGESTION. The website still writes to its Google
   Sheet exactly as before; nothing about the live order form was changed. The
   Operator pastes rows here until a server-side dual-write is built.

   Accepts BOTH real sheet shapes:
     * Sheet 1PLACEHO…  tab `Orders`
     * Sheet 1PLACEHO…  tab `Form Responses 1`
   as TSV/CSV text (paste straight from the sheet, header row optional) or as
   an array of objects.

   Every raw row is preserved and canonicalized by the existing rules, so the
   known "one order produces two or three rows" problem collapses to ONE
   delivery — while the raw evidence stays. Ambiguous rows raise ONE review
   flag rather than a second delivery. */

import { handler, ok, badRequest, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { importRawOrder } from '../../_lib/orders.mjs';
import { quoteNewOrder } from '../../_lib/distance-on-arrival.mjs';
import { centsFromDollarString } from '../../_lib/db.mjs';

/* Header aliases seen in the two real sheets. Matching is case/punctuation
   insensitive so a renamed column does not break the import silently. */
const FIELD_ALIASES = {
  customer_name: ['name', 'customer', 'customer name', 'full name', 'your name'],
  phone: ['phone', 'phone number', 'cell', 'mobile', 'contact number'],
  email: ['email', 'email address', 'e mail'],
  address: ['address', 'delivery address', 'street address', 'service address'],
  package: ['package', 'order', 'product', 'firewood package', 'size'],
  service: ['service', 'stacked', 'stacking', 'stacked or dumped', 'delivery type'],
  custom_pieces: ['pieces', 'custom pieces', 'piece count', 'quantity'],
  amount_due: ['total', 'amount', 'amount due', 'order total', 'price', 'total paid'],
  requested_date: ['date', 'requested date', 'delivery date', 'preferred date', 'when'],
  time_window: ['time', 'time window', 'preferred time', 'window'],
  time_commitment: ['time commitment', 'must be', 'deadline'],
  placement_access: ['placement', 'where', 'stack location', 'location notes', 'access', 'access notes', 'instructions'],
  expected_home: ['home', 'will you be home', 'expected home', 'present'],
  payment_preference: ['payment', 'payment method', 'pay with', 'payment preference'],
  notes: ['notes', 'note', 'comments', 'anything else', 'special instructions'],
  source_key: ['row', 'row id', 'id', 'submission id', 'timestamp id'],
  source_timestamp: ['timestamp', 'submitted', 'submitted at', 'created']
};

const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

function mapHeaders(headers) {
  const map = {};
  headers.forEach((h, i) => {
    const n = norm(h);
    for (const field of Object.keys(FIELD_ALIASES)) {
      if (FIELD_ALIASES[field].some((a) => n === a || n.indexOf(a) === 0)) {
        if (map[field] === undefined) map[field] = i;
        break;
      }
    }
  });
  return map;
}

function splitRows(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim() !== '');
  const delim = (lines[0] && lines[0].indexOf('\t') !== -1) ? '\t' : ',';
  return lines.map((l) => splitLine(l, delim));
}

/* CSV-aware split so a quoted address containing a comma stays one field. */
function splitLine(line, delim) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === delim && !q) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((v) => v.trim());
}

function normalizePackage(v) {
  const s = String(v || '').toLowerCase();
  if (/fresh/.test(s)) return 'FRESHMAN';
  if (/soph/.test(s)) return 'SOPHOMORE';
  if (/jun/.test(s)) return 'JUNIOR';
  if (/sen/.test(s)) return 'SENIOR';
  if (/custom|fill|stop/.test(s)) return 'CUSTOM';
  return null;
}
function normalizeService(v) {
  const s = String(v || '').toLowerCase();
  if (!s) return null;
  if (/no stack|dump|not stack/.test(s)) return 'DUMPED';
  if (/stack/.test(s)) return 'STACKED';
  if (/^(yes|y|true)$/.test(s)) return 'STACKED';
  if (/^(no|n|false)$/.test(s)) return 'DUMPED';
  return null;
}
function normalizeYesNo(v) {
  const s = String(v || '').toLowerCase();
  if (/^(yes|y|true)/.test(s)) return 'YES';
  if (/^(no|n|false)/.test(s)) return 'NO';
  return 'UNKNOWN';
}

export const onRequestPost = handler(async (context) => {
  const { denied, actor, db } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const sourceType = String(body.source_type || 'WEBSITE').toUpperCase();
  const sheetId = body.sheet_id || null;
  let rows = [];

  if (Array.isArray(body.rows) && body.rows.length && typeof body.rows[0] === 'object') {
    rows = body.rows;
  } else if (typeof body.text === 'string' && body.text.trim()) {
    const grid = splitRows(body.text);
    if (!grid.length) return badRequest('Nothing to import');
    /* A header row is optional; detect one by looking for known column names. */
    const headerMap = mapHeaders(grid[0]);
    const hasHeader = Object.keys(headerMap).length >= 2;
    const map = hasHeader ? headerMap : mapHeaders(body.headers || []);
    if (!Object.keys(map).length) {
      return badRequest('Could not recognise the columns. Paste the header row too, or send rows as objects.');
    }
    const dataRows = hasHeader ? grid.slice(1) : grid;
    rows = dataRows.map((cells, i) => {
      const obj = {};
      Object.keys(map).forEach((f) => { obj[f] = cells[map[f]]; });
      if (!obj.source_key) obj.source_key = (sheetId ? sheetId.slice(0, 8) + ':' : '') + 'row' + (i + 1) + ':' + (obj.customer_name || '');
      return obj;
    });
  } else {
    return badRequest('Provide `text` (pasted rows) or `rows` (array of objects)');
  }

  const results = [];
  for (const r of rows) {
    const payload = {
      source_type: sourceType,
      source_key: r.source_key ? String(r.source_key) : null,
      source_timestamp: r.source_timestamp || new Date().toISOString(),
      customer_name: r.customer_name,
      phone: r.phone,
      email: r.email,
      address: r.address,
      package: normalizePackage(r.package),
      service: normalizeService(r.service),
      custom_pieces: r.custom_pieces,
      amount_due_cents: centsFromDollarString(r.amount_due),
      expected_home: r.expected_home ? normalizeYesNo(r.expected_home) : 'UNKNOWN',
      review_status: 'ASK',
      placement_access: r.placement_access,
      time_window: r.time_window ? String(r.time_window).toUpperCase() : null,
      time_commitment: r.time_commitment,
      payment_preference: r.payment_preference ? String(r.payment_preference).toUpperCase() : null,
      requested_date: r.requested_date,
      notes: r.notes
    };
    if (!String(payload.customer_name || '').trim()) {
      results.push({ ok: false, reason: 'no customer name in that row' });
      continue;
    }
    if (!String(payload.phone || '').trim() && !String(payload.address || '').trim()) {
      results.push({ ok: false, customer_name: payload.customer_name, reason: 'row has neither phone nor address' });
      continue;
    }
    /* A submitted total is authoritative for an already-placed order, so it is
       recorded as an explicit override rather than silently re-derived. */
    if (payload.amount_due_cents !== null && payload.amount_due_cents !== undefined) {
      payload.amount_override_cents = payload.amount_due_cents;
      payload.amount_override_reason = 'Submitted website total';
    }
    const res = await importRawOrder(db, payload, { type: 'OPERATOR', id: actor.identity });
    /* FILL MY SPACE (0082): the website's "Fill the space shown on arrival" wording, pasted here,
       marks a NEW custom order exactly as the automatic bridge does. A replay never re-marks. */
    if (res.decision === 'NEW' && res.order_id && payload.package === 'CUSTOM' &&
        /\bfill\s+(?:the|my)\s+space\b/i.test(String(r.package || ''))) {
      await db.prepare(`UPDATE orders SET fill_mode = 'FILL_SPACE' WHERE id = ?`).bind(res.order_id).run();
    }
    /* A NEW order is measured for distance now, not whenever somebody next opens it (S11). */
    if (res.decision === 'NEW') await quoteNewOrder(context.env, db, res.order_id, context.request, context);
    results.push({ ok: true, customer_name: payload.customer_name, ...res });
  }

  const canonical = [...new Set(results.filter((r) => r.ok && r.order_id).map((r) => r.order_id))];
  return ok({
    bridge: 'MANUAL_PASTE',
    warning: 'This is the temporary manual bridge. Website orders do NOT flow in automatically yet.',
    rows_received: rows.length,
    rows_imported: results.filter((r) => r.ok).length,
    canonical_orders: canonical.length,
    duplicates_collapsed: results.filter((r) => r.decision === 'DUPLICATE' || r.decision === 'SOURCE_ALREADY_IMPORTED').length,
    needs_review: results.filter((r) => r.review_flag).length,
    results
  });
});
