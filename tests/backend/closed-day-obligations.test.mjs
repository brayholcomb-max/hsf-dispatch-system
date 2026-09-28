/* OWNER CYCLE DEFECT 3 — A CLOSED DAY RAISES NO REPAIR CARD (2026-09-27).
 *
 * A REVIEW REPAIR Lyle never answered (the truck change on Friday night) is correctly a live card
 * while the day can still be re-sent. Once Lyle has closed the day (DAY_REVIEW completed), its routes
 * will never be sent again: the held repair is not work, a card it raised closes, and no later
 * derivation raises it again.
 *
 * Memory tier: the real schema and the real deriveObligations.
 *
 *   node tests/backend/closed-day-obligations.test.mjs     (pure: no server)
 */
import { freshDb, ins } from './_memory-db.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = '2031-05-17', OTHER = '2031-05-24';
const ts = '2031-05-17T01:00:00.000Z';
const held = (id, date) => ins(raw, 'repair_attempts', { id, delivery_date: date, trigger_kind: 'TRUCK_CHANGED',
  verdict: 'NEEDS_APPROVAL', reasons_json: JSON.stringify([{ kind: 'CUSTOMER_DROPPED', what: 'A customer on the sent routes is not on the new ones' }]),
  started_at: ts, finished_at: ts });
const openCards = (date) => raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations
  WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND entity_id = ? AND completed_at IS NULL`).get(date).n;

held('rpa_closed', DAY);
held('rpa_open', OTHER);
await deriveObligations(db, { date: DAY });
eq('control: a held REVIEW REPAIR on a day still open is one live card', [openCards(DAY), openCards(OTHER)], [1, 1]);

/* Lyle closes Saturday (the DAY_REVIEW obligation, completed, is what "closed" is: daySettlement). */
ins(raw, 'operator_obligations', { id: 'obl_dayreview', type: 'DAY_REVIEW', entity_type: 'delivery_date', entity_id: DAY,
  urgency: 'NORMAL', summary: 'Close ' + DAY, created_at: ts, completed_at: '2031-05-17T23:00:00.000Z',
  completed_by: 'OPERATOR' });
await deriveObligations(db, { date: DAY });
eq('after DAY CLOSED the held repair card for that day is closed', openCards(DAY), 0);
eq('  and another day\'s held repair is untouched', openCards(OTHER), 1);
for (let d = 0; d < 3; d++) await deriveObligations(db, { date: DAY });
eq('  and re-deriving never raises it again', openCards(DAY), 0);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
