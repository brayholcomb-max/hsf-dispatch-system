/* WHICH DRIVERS SHARE LOCATION THE WAY HSF NEEDS (location-status-1, owner 2026-11-10).
 *
 * The owner released the HSF Driver iPhone app (App Store, unlisted; the native shell with background location,
 * provider NATIVE_BACKGROUND). He wants every driver on Location "Always" with Precise Location on, so the app gets
 * the most timing data, and he wants to see who has NOT done it. Until this file nothing could say so: the phone's
 * own answers live only in audit_log (location-permission.mjs), the location tables are not in the export, and the
 * one screen that judges them (TODAY, locationProblems) runs the planner and only asks about drivers on a route.
 *
 * ONE ROW PER ACTIVE DRIVING DRIVER (splitters have no phone to ask), whether or not he has a route:
 *
 *   devices      his active paired phones
 *   report       the newest answer his phone gave (the native app's, when he has one): provider, permission as iOS /
 *                the browser said it (ALWAYS, WHEN_IN_USE, NOT_DETERMINED, DENIED, RESTRICTED; GRANTED / PROMPT
 *                from a web page), precision (the phone's own word, else read from the accuracy of his newest
 *                native fixes: precisionFromSamples), Location Services, Low Power, when it was sent
 *   last_point   when HSF last heard a position from him and from which kind of app (never where)
 *   points_7d    how many good positions HSF received from him in the last 7 days (practice runs not counted)
 *   verdict      one word, below, and `says`: the same thing in plain words
 *
 * THE VERDICTS
 *   GOOD          the native app, Always, Precise
 *   NEEDS_ALWAYS  the native app, but While Using (or the question never answered)
 *   NEEDS_PRECISE the native app on Always (or While Using is not the problem), Precise Location off
 *   DENIED        the native app with location off, blocked, or Location Services off for the whole phone
 *   WEB_ONLY      no answer from the native app yet: only the web app (Safari / Home Screen) has reported
 *   UNCONFIRMED   the native app has reported, nothing is known to be wrong, but it has not said both Always and
 *                 Precise (an older build that reports no permission, or no precision and no fixes to read it
 *                 from). Never called GOOD: unknown is a state, not a pass.
 *   NO_DATA       nothing from his phone at all: no answer, no position
 *
 * WHAT IS WRONG IS judgeLocation's call (location-permission.mjs), not a second copy of it: this asks it about the
 * chosen report and his newest native fixes, with departed=true (a phone that never answered the question is a
 * problem here, because the point of this screen is to get every phone set up before the day), and maps its
 * problem to a verdict. Its `tell` (the Settings path in the words he will see) is passed through.
 *
 * READ-ONLY. SELECT statements and nothing else: no audit row, no insert, no planner. It NEVER returns a position:
 * no latitude or longitude is selected from any table, so none can be returned. */

import { latestReports, judgeLocation, normalizeReport, precisionFromSamples } from './location-permission.mjs';

export const VERDICTS = ['DENIED', 'NEEDS_ALWAYS', 'NEEDS_PRECISE', 'WEB_ONLY', 'UNCONFIRMED', 'NO_DATA', 'GOOD'];
/* Worst first, for the screen: the ones he must chase, then the ones he cannot see yet, then the good ones. */
export const VERDICT_RANK = Object.fromEntries(VERDICTS.map((v, i) => [v, i]));

const PROBLEM_TO_VERDICT = {
  LOCATION_OFF: 'DENIED',
  LOCATION_BLOCKED: 'DENIED',
  NOT_ANSWERED: 'NEEDS_ALWAYS',
  NOT_ALWAYS: 'NEEDS_ALWAYS',
  APPROXIMATE: 'NEEDS_PRECISE'
};

const PERMISSION_WORDS = {
  ALWAYS: 'Always', WHEN_IN_USE: 'While Using', NOT_DETERMINED: 'never answered', DENIED: 'off',
  RESTRICTED: 'blocked', GRANTED: 'allowed while open', PROMPT: 'never answered', UNKNOWN: 'not said'
};
const NATIVE_PATH = 'Settings > HSF Driver > Location > Always, and Precise Location on';

/* The report that speaks for him: the newest one from the native app if there is one (that is the app the owner
   wants every driver on), else the newest of any kind. */
export function chooseReport(reports) {
  const all = (reports || []).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const st = (r) => normalizeReport(r && (r.state || r));
  return all.find((r) => st(r).provider === 'NATIVE_BACKGROUND') || all[0] || null;
}

/* ONE DRIVER'S VERDICT. Pure.
 *   report        chooseReport()'s pick, { state, at, device_id } or null
 *   nativeSamples his newest GOOD native fixes, oldest first: [{ accuracy_m }] (only the accuracy is ever read)
 *   lastPoint     { at, provider } or null
 */
export function locationVerdict({ driverName = '', report = null, nativeSamples = [], lastPoint = null,
                                  nativePoints = !!lastPoint && lastPoint.provider === 'NATIVE_BACKGROUND' } = {}) {
  const st = report ? normalizeReport(report.state || report) : null;
  const native = !!st && st.provider === 'NATIVE_BACKGROUND';
  const fromFixes = precisionFromSamples(nativeSamples);
  /* The phone's own word on precision wins, as in judgeLocation; when the native app is in use and did not say, its
     fixes decide. A web report's precision never speaks for the native app. */
  const phonePrecision = st && st.precision !== 'UNKNOWN' && (native || !nativePoints) ? st.precision : null;
  const precision = phonePrecision || (native || nativePoints ? fromFixes.precision : 'UNKNOWN');
  const basis = precision === 'UNKNOWN' ? null : (phonePrecision ? 'PHONE' : 'FIXES');
  const summary = {
    provider: st ? st.provider : null,
    permission: st ? st.permission : null,
    precision, precision_basis: basis,
    accuracy_m: basis === 'FIXES' ? fromFixes.accuracy_m : null,
    services: st ? st.services : null,
    low_power: st ? st.low_power : null,
    reported_at: report ? report.at || null : null
  };

  let verdict; let tell = null;
  if (!st && !lastPoint && !nativePoints) {
    verdict = 'NO_DATA';
  } else if (!native && !nativePoints) {
    /* Only the web app has spoken (a report, positions, or both). A web page can never be Always. */
    verdict = 'WEB_ONLY';
  } else {
    /* The native app is in use. judgeLocation says what is wrong. */
    const j = judgeLocation({ driverName, report: native ? report : null, samples: nativeSamples, session: null,
      departed: true, dayClosed: false });
    if (j && PROBLEM_TO_VERDICT[j.problem]) {
      verdict = PROBLEM_TO_VERDICT[j.problem];
      tell = j.tell;
    } else if (native && st.permission === 'ALWAYS' && precision === 'PRECISE') {
      verdict = 'GOOD';
    } else {
      verdict = 'UNCONFIRMED';
    }
  }
  return { verdict, says: saysFor(verdict, summary, { native, nativePoints }), tell, report: st ? summary : null,
    precision_seen: precision };
}

function saysFor(verdict, s, { native }) {
  const perm = s.permission ? (PERMISSION_WORDS[s.permission] || s.permission) : null;
  switch (verdict) {
    case 'GOOD': return 'iPhone app, Always, Precise';
    case 'NEEDS_ALWAYS': return 'iPhone app is on ' + (perm || 'not Always') + ', needs Always';
    case 'NEEDS_PRECISE': return 'Precise Location is off' + (s.permission === 'ALWAYS' ? ' (Always is on)' : '');
    case 'DENIED': return s.services === 'OFF' ? 'Location Services is off on his phone'
      : (s.permission === 'RESTRICTED' ? 'Location is blocked on his phone' : 'Location is off for the HSF app');
    case 'WEB_ONLY': return 'Not on the iPhone app yet (web app only' + (perm && s.provider === 'WEB_FOREGROUND'
      ? ', location ' + perm : '') + ')';
    case 'UNCONFIRMED': {
      const missing = [];
      if (!native || s.permission !== 'ALWAYS') missing.push('Always');
      if (s.precision !== 'PRECISE') missing.push('Precise');
      return 'iPhone app; ' + (missing.length ? missing.join(' and ') : 'its settings') + ' not confirmed yet';
    }
    default: return 'Nothing from his phone yet';
  }
}

/* EVERY ACTIVE DRIVING DRIVER, ONE ROW EACH, WORST FIRST. SELECT only. */
export async function locationStatus(db, { now = Date.now() } = {}) {
  const q = (sql, ...b) => db.prepare(sql).bind(...b).all().then((r) => r.results || []);
  const drivers = await q(
    `SELECT d.id, d.display_name,
            (SELECT COUNT(*) FROM driver_devices v WHERE v.driver_id = d.id AND v.active = 1) AS devices
       FROM drivers d
      WHERE d.active = 1 AND UPPER(COALESCE(d.role, 'DRIVER')) IN ('', 'DRIVER', 'BOTH')
      ORDER BY d.display_name`);
  const ids = drivers.map((d) => d.id);
  const since = new Date(now - 7 * 86400000).toISOString();
  const reports = await latestReports(db, ids);
  const marks = ids.map(() => '?').join(',');
  /* When HSF last heard a position, per kind of app: the session's own last_sample_at (no position column read). */
  const last = ids.length ? await q(
    `SELECT driver_id, provider, MAX(last_sample_at) AS at
       FROM driver_tracking_sessions
      WHERE driver_id IN (${marks}) AND is_practice = 0 AND last_sample_at IS NOT NULL
      GROUP BY driver_id, provider`, ...ids) : [];
  const counts = ids.length ? await q(
    `SELECT l.driver_id, COUNT(*) AS n
       FROM driver_locations l JOIN driver_tracking_sessions s ON s.id = l.session_id
      WHERE l.driver_id IN (${marks}) AND l.quality = 'GOOD' AND s.is_practice = 0 AND l.recorded_at >= ?
      GROUP BY l.driver_id`, ...ids, since) : [];
  const lastBy = new Map();
  const nativeBy = new Set();
  for (const r of last) {
    if (r.provider === 'NATIVE_BACKGROUND') nativeBy.add(r.driver_id);
    const had = lastBy.get(r.driver_id);
    if (!had || String(r.at) > String(had.at)) lastBy.set(r.driver_id, r);
  }
  const countBy = new Map(counts.map((r) => [r.driver_id, Number(r.n) || 0]));

  const rows = [];
  for (const d of drivers) {
    const report = chooseReport(reports.get(d.id) || []);
    const lp = lastBy.get(d.id);
    const lastPoint = lp ? { at: lp.at, provider: lp.provider } : null;
    const st = report ? normalizeReport(report.state || report) : null;
    const nativePoints = nativeBy.has(d.id);
    const native = (!!st && st.provider === 'NATIVE_BACKGROUND') || nativePoints;
    /* Only when the phone did not say its precision: his newest three good native fixes, accuracy only. */
    const nativeSamples = native && !(st && st.provider === 'NATIVE_BACKGROUND' && st.precision !== 'UNKNOWN') ? (await q(
      `SELECT l.accuracy_m FROM driver_locations l JOIN driver_tracking_sessions s ON s.id = l.session_id
        WHERE l.driver_id = ? AND l.quality = 'GOOD' AND s.provider = 'NATIVE_BACKGROUND' AND s.is_practice = 0
        ORDER BY l.recorded_at DESC LIMIT 3`, d.id)).reverse() : [];
    const v = locationVerdict({ driverName: d.display_name, report, nativeSamples, lastPoint, nativePoints });
    rows.push({
      driver_id: d.id, name: d.display_name, devices: Number(d.devices) || 0,
      verdict: v.verdict, says: v.says, tell: v.tell,
      report: v.report,
      last_point: lastPoint,
      points_7d: countBy.get(d.id) || 0
    });
  }
  rows.sort((a, b) => VERDICT_RANK[a.verdict] - VERDICT_RANK[b.verdict] || String(a.name).localeCompare(String(b.name)));
  const tally = Object.fromEntries(VERDICTS.map((k) => [k, rows.filter((r) => r.verdict === k).length]));
  return { as_of: new Date(now).toISOString(), drivers: rows, counts: tally, total: rows.length, how_to_fix: NATIVE_PATH };
}
