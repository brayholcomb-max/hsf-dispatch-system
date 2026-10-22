/* WHEN THE SUN GOES DOWN AT THE BARN (schedule-calendar-1, 2026-10-22).
 *
 * The SCHEDULE calendar draws a sunset line on each day so the owner can see how much daylight a late load has.
 * There was no sunset anywhere in HSF; the planner's evening limit is the 7 PM barn rule (dayLatestReturnMin), a
 * business ceiling, not the sky. This is the standard sunrise equation (the NOAA / Meeus approximation, good to a
 * minute or two at Georgia's latitude), for the barn's own point when HSF has one on file and Cumming otherwise.
 *
 * Pure. No database, no network. The answer is a minute of HSF's business day (America/New_York), via the one
 * timezone policy in business-date.mjs, so it is right across the daylight-saving change. */
import { businessMinutes } from './business-date.mjs';

/* Cumming, Georgia: where the barn is when the home base has no point on file. */
export const DEFAULT_POINT = Object.freeze({ lat: 34.2073, lng: -84.1402 });

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** The instant of sunset (ms since epoch) on a YYYY-MM-DD, at lat/lng (east positive). null if the sun never sets. */
export function sunsetInstant(date, lat = DEFAULT_POINT.lat, lng = DEFAULT_POINT.lng) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const jdNoon = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) / 86400000 + 2440587.5;
  const n = Math.round(jdNoon - 2451545.0 + 0.0008);
  const jStar = n - lng / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 0.0003 * Math.sin(rad(3 * M));
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(rad(M)) - 0.0069 * Math.sin(rad(2 * lambda));
  const sinDec = Math.sin(rad(lambda)) * Math.sin(rad(23.4397));
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * sinDec) / (Math.cos(rad(lat)) * cosDec);
  if (cosH < -1 || cosH > 1) return null;
  const jSet = jTransit + deg(Math.acos(cosH)) / 360;
  return Math.round((jSet - 2440587.5) * 86400000);
}

/** Sunset as a minute of the business day (e.g. 1128 = 6:48 PM), or null. */
export function sunsetMinute(date, point = null) {
  const p = point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) ? point : DEFAULT_POINT;
  const t = sunsetInstant(date, Number(p.lat), Number(p.lng));
  return t === null ? null : businessMinutes(t);
}
