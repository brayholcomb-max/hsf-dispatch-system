/* A PRODUCTION-SHAPED DAY (5.0H.81D, kept for Stage D's Practice Day Lab).
 *
 * The dev seed holds 200 orders and 331 drivers. Production holds seven orders
 * and nineteen drivers. A planning screen judged against the dev seed looks
 * twenty times worse than the one Lyle opens — which is how the first B2
 * baseline read 233 screens instead of 11.8. Every screenshot and measurement
 * of the Operator workspace is taken against THIS shape instead.
 *
 * Synthetic names only ("ZZ …"). No real customer, no real driver, no real
 * address, no VIN.
 *
 *   seedProductionDay(api, { date, scenario, stamp })
 *     scenario: 'four'        19 drivers, 1 yes, 4 deliveries, 2 loads / 1 reload
 *               'incomplete'  19 drivers, nobody yes yet, 4 deliveries booked
 *               'blocker'     'four' plus a second yes driver with no truck on file
 *               'two'         19 drivers, 2 yes, 7 deliveries
 *               'four-drivers' 19 drivers, 4 yes, 12 deliveries
 *               'fifteen'     19 drivers, 3 yes, 15 deliveries
 *   api(path, { body }) -> { status, data }
 */

const WOOD = ['JUNIOR', 'SOPHOMORE', 'JUNIOR', 'JUNIOR', 'SOPHOMORE', 'JUNIOR', 'FRESHMAN', 'JUNIOR'];
const NAMES = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Gum', 'Hazel', 'Ironwood', 'Juniper',
               'Kapok', 'Larch', 'Maple', 'Nutmeg', 'Oak', 'Pecan', 'Quince', 'Redbud'];

export async function seedProductionDay(api, { date, scenario = 'four', stamp = String(Date.now()).slice(-5) } = {}) {
  let n = 0;
  const phone = () => '(555) ' + stamp.slice(0, 3) + '-' + String(stamp.slice(3) + (++n)).slice(-4);
  const yesCount = { four: 1, incomplete: 0, blocker: 1, two: 2, 'four-drivers': 4, fifteen: 3 }[scenario];
  const deliveries = { four: 4, incomplete: 4, blocker: 4, two: 7, 'four-drivers': 12, fifteen: 15 }[scenario];

  const drivers = [];
  for (let i = 1; i <= 19; i++) {
    const d = await api('/api/operator/drivers', { body: {
      display_name: 'ZZ Driver ' + String(i).padStart(2, '0') + ' ' + stamp, phone: phone(),
      training_status: i <= 8 ? 'READY' : 'IN_TRAINING', driver_tier: 1, issue_device: i <= 6 } });
    const id = d.data && d.data.driver_id;
    drivers.push(id);
    /* Trucks for the people who actually drive. Driver 05 deliberately has none:
       the 'blocker' scenario says yes for him. */
    if (i <= 4) {
      await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'HALF_TON',
        stacking_method: 'STACKED', capacity_evidence: i % 2 ? 'OBSERVED' : 'ESTIMATED',
        capacity_juniors: i % 2 ? 2.65 : 2.2, evidence_note: 'Production-shaped fixture. Not a real measurement.' } });
    }
  }
  const answer = async (id, response, extra = {}) => api('/api/operator/availability', { body: {
    date, driver_id: id, response, ...extra } });
  for (let i = 0; i < yesCount; i++) {
    await answer(drivers[i], 'YES', { requested_start: '08:00', estimated_end: '17:45' });
  }
  if (scenario === 'blocker') await answer(drivers[4], 'YES', { requested_start: '08:00', estimated_end: '17:00' });
  /* The rest of a real Saturday's answers: most say no, a few never reply. */
  for (let i = 8; i < 19; i++) await answer(drivers[i], 'NO');

  const orders = [];
  for (let i = 0; i < deliveries; i++) {
    const pkg = WOOD[i % WOOD.length];
    const extra = i === 1 ? { time_commitment: '8:00 AM to 10:00 AM' }
      : (i === 5 ? { time_commitment: '1:00 PM to 3:00 PM' } : {});
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'prodday-' + stamp + '-' + i,
      customer_name: 'ZZ ' + NAMES[i % NAMES.length] + ' ' + stamp.slice(-3), phone: phone(),
      address: (100 + i * 37) + ' ' + NAMES[i % NAMES.length] + ' Road, Canton',
      service: 'STACKED', requested_date: date, planned_date: date,
      source_timestamp: new Date().toISOString(), items: [{ package: pkg, quantity: 1 }],
      payment_preference: 'CASH', ...extra } });
    orders.push(r.data && r.data.order_id);
  }
  return { date, scenario, stamp, drivers, orders, yes: drivers.slice(0, yesCount) };
}

/* One more order on a day that already has a plan: "a new order arrives". */
export async function addLateOrder(api, { date, stamp, label = 'Late' }) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'prodday-' + stamp + '-late-' + label,
    customer_name: 'ZZ ' + label + ' ' + stamp.slice(-3), phone: '(555) 9' + stamp.slice(-2) + '-' + stamp.slice(-4),
    address: '977 ' + label + ' Road, Canton', service: 'STACKED', requested_date: date, planned_date: date,
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }],
    payment_preference: 'CASH' } });
  return r.data && r.data.order_id;
}
