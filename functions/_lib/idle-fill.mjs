/* A LATER DAY'S ORDER COULD FILL THE WAIT (no-idle-1, owner 2026-11-07).
 *
 * The third fix for a driver waiting on a customer's window: pull an order dated for one of the next 14 days onto this
 * one, into the gap. The planner cannot see other days, so this is read here, after the plan, and added to each wait's
 * fixes as a QUESTION for the Operator: the customer has to say today works, and the drive in and out of the gap is not
 * checked (that customer is not in today's road matrix). Never moves an order by itself.
 *
 * A candidate: a production order still waiting for its day (NEW / ACKNOWLEDGED, not archived, not on a live stop),
 * dated 1 to 14 days after this one, whose work fits the gap with 30 minutes of driving either side, and whose own hard
 * time (if any) overlaps the gap. Nearest day first, at most three per wait. */
import { addDays, dayOfWeek } from './business-date.mjs';
import { commitmentInterval } from './commitments.mjs';
import { serviceMinutesFor, defaultAssumptions } from './optimizer/adapter.mjs';

export const PULL_FORWARD_DAYS = 14;
export const PULL_FORWARD_DRIVE_ALLOWANCE_MIN = 30;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWords = (d) => {
  const [y, m, dd] = String(d).split('-').map(Number);
  const dow = (() => { try { return DAYS[dayOfWeek(d)] || ''; } catch { return ''; } })();
  return (dow ? dow + ', ' : '') + MONTHS[(m || 1) - 1] + ' ' + dd + (y ? '' : '');
};
const pkgWords = (p) => { const s = String(p || 'delivery').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };

export async function pullForwardCandidates(db, date) {
  const to = addDays(date, PULL_FORWARD_DAYS);
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.package, o.service, o.time_commitment,
            COALESCE(o.planned_date, o.requested_date) AS on_date
       FROM orders o
      WHERE o.archived_at IS NULL AND o.pre_cutover = 0 AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.order_status IN ('NEW', 'ACKNOWLEDGED')
        AND COALESCE(o.planned_date, o.requested_date) > ? AND COALESCE(o.planned_date, o.requested_date) <= ?
        AND NOT EXISTS (SELECT 1 FROM route_stops s JOIN routes r ON r.id = s.route_id
                         WHERE s.order_id = o.id AND s.status = 'PENDING' AND r.status != 'CANCELED')
      ORDER BY on_date, o.created_at LIMIT 60`).bind(date, to).all();
  const a = defaultAssumptions();
  return results.map((o) => ({ ...o, service_minutes: serviceMinutesFor(o.package || 'JUNIOR', o.service || 'STACKED', a) }));
}

/* Adds a PULL_FORWARD fix to every wait in plan.idle.gaps that some later order could fill. */
export async function addPullForward(db, date, plan) {
  const gaps = plan && plan.idle && Array.isArray(plan.idle.gaps) ? plan.idle.gaps : [];
  if (!gaps.length) return plan;
  const pool = await pullForwardCandidates(db, date);
  if (!pool.length) return plan;
  for (const g of gaps) {
    const room = Number(g.minutes) - 2 * PULL_FORWARD_DRIVE_ALLOWANCE_MIN;
    const from = Number(g.ready_min), until = Number(g.arrival_min);
    const fits = pool.filter((o) => {
      if (!(Number(o.service_minutes) <= room)) return false;
      const iv = commitmentInterval(o.time_commitment);
      if (!iv) return true;
      return iv.intervals.some((x) => x.start < until && x.end > from);
    }).slice(0, 3);
    if (!fits.length) continue;
    const list = fits.map((o) => ({ order_id: o.id, customer_name: o.customer_name, date: o.on_date, day: dayWords(o.on_date),
      package_label: pkgWords(o.package), service_minutes: o.service_minutes }));
    const top = list[0];
    g.fixes = (g.fixes || []).concat([{ kind: 'PULL_FORWARD', candidates: list,
      says: 'Fill it with a later order: ' + list.map((c) => c.customer_name + '’s ' + c.package_label + ' (' + c.day + ')').join(', ') +
        '. About ' + top.service_minutes + ' min of work for ' + String(top.customer_name || 'them').split(/\s+/)[0] +
        '; ask if today works. The drive in and out is not checked yet.' }]);
  }
  return plan;
}
