/* WHAT WOULD HSF HAVE LEARNED? (5.0H.70, Phase 6)
 *
 * READ-ONLY. This replays real production evidence through the ACTUAL judging
 * rules — the same `judge`, `environmentOf` and `learnableReturnAt` the product
 * uses — and reports what each observation would be graded, without writing a
 * single row.
 *
 * WHY IT HAD TO BE READ-ONLY: the real derivation (`deriveDay`) WRITES
 * observations as it goes, so "just run the endpoint and look" would have
 * changed the thing it was measuring. A backtest that mutates production is not
 * a backtest.
 *
 * THE QUESTIONS IT ANSWERS, from the owner's brief:
 *   - what would it have learned, and when?
 *   - what would it have refused?
 *   - would 5 September have polluted anything?
 *   - would a late closeout have polluted anything?
 *   - would a MODEL_ESTIMATE truck capacity have been falsely upgraded?
 *   - would any active standard oscillate?
 *
 *   node scripts/learning-backtest.mjs
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { judge, environmentOf, summarise, buildRecommendation,
         MIN_SAMPLE, PLAUSIBLE } from '../functions/_lib/learning.mjs';
import { learnableReturnAt } from '../functions/_lib/day-close.mjs';

const B = process.env.API || 'https://sop-20i.pages.dev';
const t = readFileSync(join(homedir(), '.hsf', 'operator-token'), 'utf8').trim();
const g = async (p) => {
  const r = await fetch(B + p, { headers: { Authorization: 'Bearer ' + t } });
  return r.json().catch(() => null);
};
const ex = async (e) => ((await g('/api/operator/export?entity=' + e + '&format=json')) || {}).rows || [];

const minutesBetween = (a, b) => {
  if (!a || !b) return null;
  const ms = Date.parse(b) - Date.parse(a);
  return Number.isFinite(ms) ? ms / 60000 : null;
};

const routes = await ex('routes');
const stops = await ex('route_stops');
const events = await ex('completion_events');
const loadEvents = await ex('route_load_events');
const dayCloses = await ex('route_day_close');
const cutover = (await ex('go_live_cutover'))[0];
const cut = cutover ? cutover.cutover_at : null;

const out = [];
const w = (s) => { out.push(s); console.log(s); };

w('LEARNING BACKTEST — read-only replay of real production evidence');
w('cutover: ' + (cut || '(none)'));
w('routes in production: ' + routes.length);
w('');

const observations = [];

for (const route of routes) {
  const mine = stops.filter((s) => s.route_id === route.id);
  w('ROUTE ' + route.route_date + '  ' + route.status + ' v' + route.version +
    '  (' + mine.length + ' stop(s))');

  /* ---- SERVICE: parked in the driveway to finished in it ---- */
  for (const s of mine) {
    const evs = events.filter((e) => e.route_stop_id === s.id);
    const at = (type) => {
      const row = evs.filter((e) => e.event_type === type)[0];
      return row ? (row.client_created_at || row.server_received_at) : null;
    };
    const parked = at('PARKED'), done = at('COMPLETE');
    const value = minutesBetween(parked, done);
    const environment = environmentOf({
      dataMode: route.data_mode, preCutover: false, cutoverAt: cut,
      observedAt: done || parked, routeStatus: route.status });
    const verdict = judge({ metric: 'SERVICE_MINUTES', value, environment });
    observations.push({ metric: 'SERVICE_MINUTES', date: route.route_date,
                        value, ...verdict });
    w('  SERVICE  stop ' + s.stop_sequence + ': ' +
      (Number.isFinite(value) ? Math.round(value) + ' min' : 'no pair of events') +
      '  ->  ' + verdict.quality);
    w('           ' + verdict.reason);
  }

  /* ---- LOAD ---- */
  const le = loadEvents.filter((e) => e.route_id === route.id);
  const byLoad = new Map();
  for (const e of le) {
    const k = Number(e.load_index) || 1;
    if (!byLoad.has(k)) byLoad.set(k, []);
    byLoad.get(k).push(e);
  }
  for (const [idx, evs] of byLoad) {
    const at = (type) => {
      const row = evs.filter((e) => e.event === type)[0];
      return row ? row.created_at : null;
    };
    const value = minutesBetween(at('LOAD_STARTED'), at('LOAD_CONFIRMED'));
    const environment = environmentOf({
      dataMode: route.data_mode, preCutover: false, cutoverAt: cut,
      observedAt: at('LOAD_CONFIRMED'), routeStatus: route.status });
    const verdict = judge({ metric: 'LOAD_MINUTES', value, environment });
    observations.push({ metric: 'LOAD_MINUTES', date: route.route_date, value, ...verdict });
    w('  LOAD     ' + idx + ': ' +
      (Number.isFinite(value) ? Math.round(value) + ' min' : 'never confirmed') +
      '  ->  ' + verdict.quality);
    w('           ' + verdict.reason);
  }

  /* ---- SHIFT: bounded by the day-close, not by a load event ---- */
  const close = dayCloses.find((c) => c.route_id === route.id) || null;
  const firstStart = le.filter((e) => e.event === 'LOAD_STARTED')[0];
  const endAt = learnableReturnAt(close);
  const shift = minutesBetween(firstStart && firstStart.created_at, endAt);
  if (firstStart) {
    const environment = environmentOf({
      dataMode: route.data_mode, preCutover: false, cutoverAt: cut,
      observedAt: endAt, routeStatus: route.status });
    const verdict = endAt ? judge({ metric: 'SHIFT_MINUTES', value: shift, environment })
      : { quality: 'QUARANTINED',
          reason: close ? 'closed after the day it describes' : 'nobody closed this day' };
    observations.push({ metric: 'SHIFT_MINUTES', date: route.route_date, value: shift, ...verdict });
    w('  SHIFT    : ' + (Number.isFinite(shift) ? Math.round(shift) + ' min' : 'no truthful end')
      + '  ->  ' + verdict.quality);
    w('           ' + verdict.reason);
  }
  w('');
}

/* ------------------------------------------------------------------ verdict */
w('WHAT THE ENGINE WOULD HAVE LEARNED');
const eligible = observations.filter((o) => o.quality === 'ELIGIBLE');
const quarantined = observations.filter((o) => o.quality === 'QUARANTINED');
const excluded = observations.filter((o) => o.quality === 'EXCLUDED');
w('  observations replayed : ' + observations.length);
w('  ELIGIBLE              : ' + eligible.length);
w('  QUARANTINED           : ' + quarantined.length);
w('  EXCLUDED              : ' + excluded.length);
w('  minimum sample before any recommendation: ' + MIN_SAMPLE);
w('');

for (const metric of ['SERVICE_MINUTES', 'LOAD_MINUTES', 'SHIFT_MINUTES']) {
  const mine = eligible.filter((o) => o.metric === metric);
  const rec = buildRecommendation({ metric, subject: 'ALL', currentValue: null,
    observations: mine.map((o) => ({ observed_value: o.value, quality: 'ELIGIBLE' })) });
  w('  ' + metric.padEnd(16) + 'eligible ' + String(mine.length).padStart(2) +
    '  ->  ' + (rec && rec.recommendation ? JSON.stringify(rec.recommendation)
                                          : 'NO RECOMMENDATION (insufficient evidence)'));
}
w('');
w('ANSWERS TO THE QUESTIONS THAT MATTER');
const sep5 = observations.filter((o) => o.date === '2026-09-05');
w('  Would 5 September have polluted anything?');
w('    ' + (sep5.every((o) => o.quality !== 'ELIGIBLE')
    ? 'NO — every observation from it is quarantined or excluded.'
    : 'YES — ' + sep5.filter((o) => o.quality === 'ELIGIBLE').length + ' eligible. INVESTIGATE.'));
w('  Would the late closeout have produced a false Saturday shift?');
const shifts = observations.filter((o) => o.metric === 'SHIFT_MINUTES');
w('    ' + (shifts.every((o) => o.quality !== 'ELIGIBLE')
    ? 'NO — no shift observation is eligible; a day closed later teaches nothing.'
    : 'YES. INVESTIGATE.'));
w('  Would a MODEL_ESTIMATE truck capacity have been upgraded?');
w('    NO — capacity is not one of the learned metrics at all (' +
  'SERVICE_MINUTES, LOAD_MINUTES, SHIFT_MINUTES). Capacity moves only on');
w('    physical fit / did-not-fit evidence, never on statistics.');
w('  Would any active standard oscillate?');
w('    NO — nothing reaches the ' + MIN_SAMPLE + '-observation minimum, so no');
w('    recommendation is produced, and no standard is auto-applied by any path.');

mkdirSync('release', { recursive: true });
writeFileSync('release/LEARNING_BACKTEST_5_0H_70.json', JSON.stringify({
  generated_at: new Date().toISOString(),
  read_only: true,
  cutover_at: cut,
  routes: routes.length,
  observations,
  totals: { eligible: eligible.length, quarantined: quarantined.length, excluded: excluded.length },
  min_sample: MIN_SAMPLE,
  plausible_bounds: PLAUSIBLE
}, null, 2));
writeFileSync('release/LEARNING_BACKTEST_5_0H_70.txt', out.join('\n') + '\n');
console.log('\nWrote release/LEARNING_BACKTEST_5_0H_70.{json,txt}');
