/* WHEN THE SUN GOES DOWN AT THE BARN (schedule-calendar-1, 2026-10-22).
 *
 * The SCHEDULE calendar draws a sunset line on each day so the owner can see how much daylight a late load has.
 * There was no sunset anywhere in HSF; the planner's evening limit is the 7 PM barn rule (dayLatestReturnMin), a
 * business ceiling, not the sky. This is the standard sunrise equation (the NOAA / Meeus approximation, good to a
 * minute or two at Georgia's latitude), for the barn's own point when HSF has one on file and Cumming otherwise.
 *
 * Pure. No database, no network. The answer is a minute of HSF's business day (Georgia time), via the one
 * timezone policy in business-date.mjs, so it is right across the daylight-saving change. */
import { businessMinutes } from './business-date.mjs';

/* Cumming, Georgia: where the barn is when the home base has no point on file. */
export const DEFAULT_POINT = Object.freeze({ lat: 34.2073, lng: -84.1402 });

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** The instant of sunset (ms since epoch) on a YYYY-MM-DD, at lat/lng (east positive). null if the sun never sets. */
export function sunsetInstant(date, lat = DEFAULT_POINT.lat, lng = DEFAULT_POINT.lng) {
  return sunEvent(date, lat, lng, +1);
}

/** The instant of sunrise, the same way (logistics-next-1: a 6:45 AM barn start in November loads in the dark). */
export function sunriseInstant(date, lat = DEFAULT_POINT.lat, lng = DEFAULT_POINT.lng) {
  return sunEvent(date, lat, lng, -1);
}

function sunEvent(date, lat, lng, sign) {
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
  const jSet = jTransit + sign * deg(Math.acos(cosH)) / 360;
  return Math.round((jSet - 2440587.5) * 86400000);
}

/** Sunset as a minute of the business day (e.g. 1128 = 6:48 PM), or null. */
export function sunsetMinute(date, point = null) {
  const p = point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) ? point : DEFAULT_POINT;
  const t = sunsetInstant(date, Number(p.lat), Number(p.lng));
  return t === null ? null : businessMinutes(t);
}

/** Sunrise as a minute of the business day, or null. */
export function sunriseMinute(date, point = null) {
  const p = point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)) ? point : DEFAULT_POINT;
  const t = sunriseInstant(date, Number(p.lat), Number(p.lng));
  return t === null ? null : businessMinutes(t);
}

/* DAYLIGHT IS A QUESTION FOR THE CUSTOMER, NOT A WALL (logistics-next-1, owner 2026-10-31).
 *
 * "I don't think there should be a hard deadline around daylight... ask the customer 'is it okay if we deliver
 * early, when it's darker out, or later?'" On 10/31 every afternoon driver's availability carried a 17:30 end that
 * was only the daylight default (sunset ~5:45 after the time change), entered as the driver's own end, and Sunday
 * left customers out that fit once the ends were the drivers' real ones. The planner now knows the sky itself:
 * a visit that runs past sunset is DUSK, one that starts more than DARK_AFTER_SUNSET_MINUTES after sunset (civil
 * twilight in Georgia is ~25-28 minutes) or before sunrise is DARK, and both are customers to ask. A driver's own
 * stated end is still hard (owner hard rule 10/30); the sky never is. */
export const DARK_AFTER_SUNSET_MINUTES = 30;
export const LIGHT = Object.freeze({ DAYLIGHT: 'DAYLIGHT', DUSK: 'DUSK', DARK: 'DARK' });

/** The day's light, for the planner: { sunrise_min, sunset_min, dark_min } (minutes of the business day). */
export function daylightFor(date, point = null) {
  const sunrise = sunriseMinute(date, point), sunset = sunsetMinute(date, point);
  return { sunrise_min: sunrise, sunset_min: sunset,
    dark_min: sunset === null ? null : sunset + DARK_AFTER_SUNSET_MINUTES };
}

/** One visit's light, from its planned arrival and finish (minutes). null when the day's light is unknown. */
export function lightOf(arrivalMin, departureMin, day) {
  if (!day || !Number.isFinite(Number(arrivalMin))) return null;
  const a = Number(arrivalMin), d = Number.isFinite(Number(departureMin)) ? Number(departureMin) : a;
  const { sunrise_min: rise, sunset_min: set, dark_min: dark } = day;
  if (Number.isFinite(rise) && a < rise) return LIGHT.DARK;
  if (Number.isFinite(dark) && a >= dark) return LIGHT.DARK;
  if (Number.isFinite(set) && d > set) return LIGHT.DUSK;
  return Number.isFinite(set) || Number.isFinite(rise) ? LIGHT.DAYLIGHT : null;
}
