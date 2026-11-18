/* THE OWNER'S REVENUE TRACK, READ ROW BY ROW (rev365-1).
 *
 * Pure: raw cell values per tab (the Sheets API `values` array, row 1 first) in, one history row per
 * money row out, keyed source_key = 'RT2:<tab>:r<sheet row>'. Nothing here reads the network or a
 * database; scripts/revenue-history-import.mjs feeds it and sends the result through the API.
 *
 * The rules are the independent calculation of 2026-11-17 (scratchpad rev365.py), unchanged, so the
 * app's figure can be checked against it to the cent:
 *   - Revenue is the Paid column. "free" is $0. A blank Paid is NOT paid and NOT $0-known: the row adds
 *     nothing and is listed (2024 r83 is the one such row today).
 *   - 2023 tab: Paid is an "x" meaning the Owe amount arrived. Dates are weekday words in the week of
 *     Fri 10/20/23, or fall under the 10/28 and 11/4 section headers (WEEKDAY / SECTION).
 *   - 2024 tab: the delivery date column; blank uses the order date (ORDER_DATE); a delivery date more
 *     than 3 days before the order date is a typo and the order date is used (ORDER_DATE).
 *   - 2025 / 2026 tabs: Name | Date | ... | Due | Paid. The 2025 tab stops at "Offical numbers".
 *   - Dates carry no year: the tab's first year, +1 when the month drops by more than 6 (Dec -> Jan).
 *   - A date that cannot be read takes the nearest readable date above it (NEAREST_ABOVE). That is a
 *     guess and is stored as one, so the check can say "the sheet's date was blank".
 *   - Day 31 of a 30-day month becomes the 28th (as the calculation did; "11/31" exists).
 *   - A row whose text says canceled and has no Paid adds nothing; a canceled row WITH Paid counts what
 *     was paid (2023 r9 "sent cancel text" is marked paid). */

export const WORKBOOK_ID = '1PLACEHOLDERgoogleId4xxxxxxxxxxxxxxxxxxxxxxx';
export const TABS = ['2023', '2024', '2025', '2026'];

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const cell = (r, i) => (r && i < r.length && r[i] !== null && r[i] !== undefined ? String(r[i]) : '');
const iso = (y, m, d) => String(y).padStart(4, '0') + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');

/* Cents from a money cell: null when blank or not a number ("Will be paid later"), 0 for "free". */
export function moneyCents(s) {
  const t = String(s == null ? '' : s).trim();
  if (!t) return null;
  if (/^free$/i.test(t)) return 0;
  const m = t.match(/-?\d[\d,]*\.?\d*/);
  if (!m) return null;
  const [whole, frac = ''] = m[0].replace(/,/g, '').split('.');
  const neg = whole.startsWith('-');
  const w = Math.abs(parseInt(whole, 10)) || 0;
  /* Whole cents by string arithmetic, rounding a third decimal half up, never through a float. */
  const f = (frac + '000').slice(0, 3);
  let cents = w * 100 + parseInt(f.slice(0, 2), 10) + (Number(f[2]) >= 5 ? 1 : 0);
  return neg ? -cents : cents;
}

/* { mo, dy, yr|null } or null. */
export function parseMonthDay(s) {
  const t = String(s == null ? '' : s);
  if (!t) return null;
  let m = t.match(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/);
  if (m) return { mo: +m[2], dy: +m[3], yr: +m[1] };
  m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (m) {
    const mo = +m[1], dy = +m[2];
    let yr = m[3] ? +m[3] : null;
    if (yr !== null && m[3].length === 2) yr += 2000;
    if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) return { mo, dy, yr };
  }
  m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})/i);
  if (m) return { mo: MONTHS[m[1].toLowerCase()], dy: +m[2], yr: null };
  return null;
}

export function makeDate(y, mo, dy) {
  const probe = new Date(Date.UTC(y, mo - 1, dy));
  return probe.getUTCMonth() === mo - 1 ? iso(y, mo, dy) : iso(y, mo, 28);
}
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/* Year inference and nearest-above, in sheet order (the calculation's finish()). */
function resolveDates(rows, startYear) {
  let year = startYear, prevMo = null, last = null;
  for (const r of rows) {
    let p = parseMonthDay(r.date_text);
    const alt = parseMonthDay(r.alt_date_text);
    let how = 'PARSED';
    if (!p && alt && r.use_alt_if_blank) { p = alt; how = 'ORDER_DATE'; }
    if (p) {
      if (p.yr) year = p.yr;
      else if (prevMo !== null && p.mo < prevMo - 6) year += 1;
      let d = makeDate(year, p.mo, p.dy);
      if (alt && r.use_alt_if_before) {
        const ad = makeDate(alt.yr === null ? year : alt.yr, alt.mo, alt.dy);
        if (d < shift(ad, -3)) { d = ad; how = 'ORDER_DATE'; r.note = 'delivery date before the order date: order date used'; }
      }
      if (how === 'PARSED') prevMo = p.mo;
      last = d;
      r.business_date = d;
    } else {
      r.business_date = last;
      how = 'NEAREST_ABOVE';
    }
    r.date_method = how;
  }
}

function tab2023(v) {
  const out = [];
  const week = { friday: '2023-10-20', saturday: '2023-10-21', sunday: '2023-10-22' };
  v.forEach((r, k) => {
    const i = k + 1;
    if (i <= 3 || i > 23 || !cell(r, 0) || !cell(r, 1)) return;
    const owe = /^x$/i.test(cell(r, 6).trim()) ? null : moneyCents(cell(r, 6));
    if (owe === null) return;
    const paidFlag = cell(r, 7).trim().toLowerCase() === 'x';
    const dtext = cell(r, 5);
    let d = week[dtext.trim().toLowerCase().split(/\s+/)[0]] || null;
    let how = d ? 'WEEKDAY' : null;
    const p = parseMonthDay(dtext);
    if (p) { d = makeDate(p.yr || 2023, p.mo, p.dy); how = 'PARSED'; }
    if (!d) { d = i < 21 ? '2023-10-28' : '2023-11-04'; how = 'SECTION'; }
    out.push({ tab: '2023', sheet_row: i, customer_name: cell(r, 0).trim(), date_text: dtext, business_date: d,
      date_method: how, due_cents: owe, paid_cents: paidFlag ? owe : null,
      canceled: /cancel/i.test(cell(r, 0)), raw: r });
  });
  return out;
}

function tab2024(v) {
  const rows = [];
  v.forEach((r, k) => {
    const i = k + 1;
    if (i <= 3) return;
    const due = moneyCents(cell(r, 8)), paid = moneyCents(cell(r, 9));
    if (due === null && paid === null) return;
    rows.push({ tab: '2024', sheet_row: i, customer_name: cell(r, 1).trim(), date_text: cell(r, 6),
      alt_date_text: cell(r, 0), use_alt_if_blank: true, use_alt_if_before: true,
      due_cents: due, paid_cents: paid, canceled: false, raw: r });
  });
  resolveDates(rows, 2024);
  return rows;
}

function tabNameDate(tab, startYear, v, { stopAt = null, cancelCols = [0, 1] } = {}) {
  const rows = [];
  for (let k = 1; k < v.length; k++) {
    const r = v[k], i = k + 1;
    if (stopAt && stopAt.test(cell(r, 0).trim())) break;
    const due = moneyCents(cell(r, 5)), paid = moneyCents(cell(r, 6));
    if (due === null && paid === null) continue;
    const txt = cancelCols.map((c) => cell(r, c)).join(' ');
    rows.push({ tab, sheet_row: i, customer_name: cell(r, 0).trim(), date_text: cell(r, 1),
      due_cents: due, paid_cents: paid, canceled: /cancel|cancled/i.test(txt), raw: r });
  }
  resolveDates(rows, startYear);
  return rows;
}

/* raw: { '2023': values, '2024': values, ... } (any subset). Returns history rows ready for the API. */
export function parseRevenueTrack(raw, { workbookId = WORKBOOK_ID } = {}) {
  const rows = [];
  if (raw['2023']) rows.push(...tab2023(raw['2023']));
  if (raw['2024']) rows.push(...tab2024(raw['2024']));
  if (raw['2025']) rows.push(...tabNameDate('2025', 2025, raw['2025'], { stopAt: /^offical numbers/i, cancelCols: [0, 1, 4] }));
  if (raw['2026']) rows.push(...tabNameDate('2026', 2026, raw['2026'], { cancelCols: [0, 1] }));
  const problems = [];
  const out = [];
  for (const r of rows) {
    if (!r.business_date) { problems.push('RT2:' + r.tab + ':r' + r.sheet_row + ' has no readable date and none above it'); continue; }
    out.push({
      source_key: 'RT2:' + r.tab + ':r' + r.sheet_row, workbook_id: workbookId, tab: r.tab, sheet_row: r.sheet_row,
      customer_name: r.customer_name || null, business_date: r.business_date, date_text: r.date_text || null,
      date_method: r.date_method, due_cents: r.due_cents, paid_cents: r.paid_cents, canceled: r.canceled ? 1 : 0,
      revenue_cents: Math.max(0, r.paid_cents || 0), raw: r.raw
    });
  }
  return { rows: out, problems };
}
