/* WHERE AN ORDER CAME FROM, AND WHEN (operator-parity-1, owner 2026-10-20).
 *
 * The owner could not tell where Carter Smith's order came from. Every order arrives through a raw source row
 * (raw_order_sources, written by intake before the order exists): the website's sheet (SOURCE_A), the old Google Form
 * (SOURCE_B, still live), an order typed in by hand, a phone call or a text. The earliest row is where the order came
 * from; its submitted time (source_timestamp) is when, else when HSF imported it, else when the order was created.
 *
 * Words only; nothing here is inferred from the order's content. Read-only. */
import { businessDayOf } from './business-date.mjs';

const WORDS = { WEBSITE: 'the website', SHEET: 'the website', PHONE: 'a phone call', TEXT: 'a text', MANUAL: 'entered by hand' };

/* "the old form" for a SOURCE_B row, "the website" for SOURCE_A, else by type. */
export function originWords(sourceType, sourceKey) {
  const key = String(sourceKey || '');
  if (/^SOURCE_B\b/.test(key)) return 'the old form';
  if (/^SOURCE_A\b/.test(key)) return 'the website';
  return WORDS[String(sourceType || '').toUpperCase()] || null;
}

/* "Mon 10/19 11:18 AM", Georgia's clock. */
export function originWhen(iso) {
  const t = Date.parse(String(iso || ''));
  if (!Number.isFinite(t)) return null;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: '2-digit' }).formatToParts(new Date(t));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return p.weekday + ' ' + p.month + '/' + p.day + ' ' + p.hour + ':' + p.minute + ' ' + String(p.dayPeriod || '').toUpperCase();
}

/** Map order id -> { source, words, at, at_words, line } for the orders given. */
export async function orderOrigins(db, orderIds) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    const [{ results: raws = [] }, { results: orders = [] }] = await Promise.all([
      db.prepare(`SELECT canonical_order_id AS order_id, source_type, source_key, source_timestamp, imported_at
                    FROM raw_order_sources WHERE canonical_order_id IN (${q})
                   ORDER BY COALESCE(source_timestamp, imported_at)`).bind(...slice).all().catch(() => ({ results: [] })),
      db.prepare(`SELECT id, created_at FROM orders WHERE id IN (${q})`).bind(...slice).all().catch(() => ({ results: [] }))
    ]);
    const created = new Map(orders.map((o) => [o.id, o.created_at]));
    for (const id of slice) {
      const r = raws.find((x) => x.order_id === id) || null;
      const words = r ? originWords(r.source_type, r.source_key) : null;
      const at = (r && (r.source_timestamp || r.imported_at)) || created.get(id) || null;
      const when = originWhen(at);
      out.set(id, {
        source: r ? String(r.source_type || '').toUpperCase() : null,
        words, at, at_words: when, day: at ? businessDayOf(at) : null,
        line: words ? (/^(entered by hand)$/.test(words) ? 'Entered by hand' : 'Came in from ' + words) + (when ? ' · ' + when : '')
          : (when ? 'Came in ' + when : null)
      });
    }
  }
  return out;
}
