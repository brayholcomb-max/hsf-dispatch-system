/* THE DEV SEED'S DEMO SATURDAY (release-l-1, 2026-10-23).
 *
 * scripts/dev-seed.mjs books and approves a two-stop demo route on "the coming Saturday", worked out on the business
 * clock (America/New_York, 5.0H.81E). On a FRIDAY the coming Saturday is TOMORROW, and tomorrow is the one day
 * browser/friday-taps must find empty: the day-before texts exist only for tomorrow, so that suite drives tomorrow's
 * real business date and refuses (NOT RUN) when anything is booked on it. Every gate's pristine browser world is the
 * seed's output, so no gate started on a Friday could ever be green (10/16, 10/23).
 *
 * So the demo Saturday is never tomorrow: on a Friday the seed books the Saturday after (eight days out). Every other
 * day is unchanged, a Saturday included (that day's demo route IS today's, which dp1-one-departure uses). No suite
 * reads the seed's day as "this Saturday" on a Friday: fixture days come from tests/fixture-day.mjs emptyDays(), which
 * skips any day with orders.
 *
 * Pure: `seedSaturdayFor('2026-10-23')` is '2026-10-31'; tests/backend/test-harness.test.mjs pins every weekday.
 * `businessTodayYmd()` is today's date in Georgia, never converted through UTC. */
export function seedSaturdayFor(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) throw new Error('seedSaturdayFor: not a YYYY-MM-DD date: ' + ymd);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const ahead = (6 - d.getUTCDay() + 7) % 7; // 0 on a Saturday, 1 on a Friday
  d.setUTCDate(d.getUTCDate() + (ahead === 1 ? 8 : ahead));
  return d.toISOString().slice(0, 10); // a UTC-midnight date: printing it in UTC is the same day
}

export function businessTodayYmd(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
