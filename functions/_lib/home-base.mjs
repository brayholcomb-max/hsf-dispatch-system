/* WHERE THE DAY STARTS AND THE TRUCKS COME BACK TO.
 *
 * Lifted out of the plan endpoint in 5.0H.48 because a second caller needed it,
 * and two copies of "which row is the barn" is exactly the kind of split that
 * makes one screen disagree with another.
 *
 * Returns the address even when the point has never been geocoded: the travel
 * provider geocodes on demand, so an un-geocoded barn is a slower first plan
 * rather than no plan at all. Null means there is genuinely no home base on
 * file, and the caller falls back to estimated travel.
 */
export async function homeBasePoint(db) {
  const r = await db.prepare(
    `SELECT street, city, state, zip, latitude, longitude, place_id
       FROM load_points WHERE is_home_base = 1 AND active = 1 LIMIT 1`).first();
  if (!r) return null;
  const address = [r.street, r.city, r.state, r.zip].filter(Boolean).join(', ');
  if (!address && !r.place_id && typeof r.latitude !== 'number') return null;
  return {
    address,
    ...(r.place_id ? { place_id: r.place_id } : {}),
    ...(typeof r.latitude === 'number' && typeof r.longitude === 'number'
      ? { latitude: r.latitude, longitude: r.longitude } : {})
  };
}
