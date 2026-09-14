/* Local development seed. FAKE DATA ONLY — no real customer ever appears here.
   Run against a local `wrangler pages dev`:
     node scripts/dev-seed.mjs                       (defaults to :8788)
     API=http://localhost:8788 TOKEN=... node scripts/dev-seed.mjs
   Prints the driver device tokens once; they are stored only as hashes. */

const API = (process.env.API || 'http://localhost:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || readDevVarsToken() || 'local-dev-operator-token-abc123';

function readDevVarsToken() {
  try {
    const fs = require('node:fs');
    const txt = fs.readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8');
    const m = /HSF_OPERATOR_TOKEN=(.+)/.exec(txt);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

async function call(path, method = 'GET', body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + TOKEN,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(method + ' ' + path + ' → ' + res.status + ' ' + JSON.stringify(data));
  }
  return data;
}

function nextSaturday() {
  /* THE BUSINESS DATE, NOT UTC (5.0H.81E). This added days to the local date and
     then printed it with toISOString(), which is UTC: a gate seeded after 20:00
     ET on a Sunday booked the demo route for Sunday the 20th instead of Saturday
     the 19th, TODAY's Saturday was empty, and operator-simplified correctly found
     no primary action. The date is worked out in America/New_York, as TODAY does,
     and never converted. */
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const [y, m, day] = parts.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, day));
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7));
  return d.toISOString().slice(0, 10);
}

const FAKE_DRIVERS = [
  { display_name: 'Testdriver One', phone: '(555) 010-9001', training_status: 'READY', driver_tier: 1 },
  { display_name: 'Testdriver Two', phone: '(555) 010-9002', training_status: 'IN_TRAINING', driver_tier: 2 }
];

const FAKE_ORDERS = [
  {
    source_type: 'WEBSITE', source_key: 'fake-web-0001',
    customer_name: 'Fake Alpha', phone: '(555) 010-0001', address: '100 Fake Ridge Ln',
    package: 'SOPHOMORE', service: 'STACKED', expected_home: 'YES', review_status: 'ASK',
    time_window: 'MORNING', placement_access: 'Left of the garage, on the concrete pad'
  },
  {
    source_type: 'WEBSITE', source_key: 'fake-web-0002',
    customer_name: 'Fake Bravo', phone: '(555) 010-0002', address: '200 Pretend Ct',
    package: 'JUNIOR', service: 'DUMPED', expected_home: 'NO', review_status: 'ASK',
    placement_access: 'End of the gravel drive; gate is unlocked'
  },
  {
    source_type: 'PHONE',
    customer_name: 'Fake Chester', phone: '(555) 010-0003', address: '300 Imaginary Trl',
    package: 'FRESHMAN', service: 'STACKED', expected_home: 'YES', review_status: 'ALREADY',
    time_commitment: 'before 11:00'
  }
];

const run = async () => {
  console.log('Seeding FAKE data at ' + API);

  const drivers = [];
  for (const d of FAKE_DRIVERS) {
    const res = await call('/api/operator/drivers', 'POST', { ...d, issue_device: true, device_label: 'dev phone' });
    drivers.push({ ...d, ...res });
    /* 5.0H.12: a driver without evidenced truck capacity can no longer be
       planned or approved — UNKNOWN means unknown, everywhere. A development
       seed whose drivers cannot be given work is not a usable seed, so each
       one gets an OBSERVED capacity with a note that says it is fixture data
       rather than a measurement anybody took. */
    await call('/api/operator/trucks', 'POST', {
      driver_id: res.driver_id, name: d.display_name + '\u2019s truck',
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', cover_method: 'TARP',
      capacity_evidence: 'OBSERVED', capacity_juniors: 6,
      evidence_note: 'Development seed fixture — six junior-equivalents. Not a real measurement.'
    });
    console.log('  driver ' + d.display_name + ' → ' + res.driver_id + ' (truck: 6 JE observed)');
  }

  const orderIds = [];
  for (const o of FAKE_ORDERS) {
    const res = await call('/api/operator/orders', 'POST', { ...o, source_timestamp: new Date().toISOString() });
    orderIds.push(res.order_id);
    console.log('  order ' + o.customer_name + ' → ' + res.decision + ' ' + res.order_id);
  }

  const routeDate = nextSaturday();
  const route = await call('/api/operator/routes', 'POST', {
    route_date: routeDate, driver_id: drivers[0].driver_id
  });
  await call('/api/operator/routes/' + route.route.id + '/stops', 'POST', {
    stops: orderIds.slice(0, 2).map((id, i) => ({ order_id: id, stop_sequence: i + 1 }))
  });
  /* 5.0H.4: through the ONE safe commit service, like everything else.

     The seed used to call the single-route approve endpoint. That endpoint is
     closed because it skipped the stale-input check, the idempotency key, the
     protected-work check and the transaction — and the rule was that nothing
     gets a bypass, including our own tooling. The seed failing on the first run
     after the change is the rule working. */
  const planned = await call('/api/operator/plan?date=' + routeDate + '&source=MANUAL', 'GET');
  if (planned.plan) {
    /* 5.0H.5: drivers must have recorded a YES, and the approval must present
       the token the server issued for this exact plan. */
    for (const a of planned.plan.assignments) {
      await call('/api/operator/availability', 'POST', {
        date: routeDate, driver_id: a.driver_id, response: 'YES',
        requested_start: '08:00', estimated_end: '15:00'
      });
    }
    const fresh = await call('/api/operator/plan?date=' + routeDate + '&source=MANUAL', 'GET');
    const approved = await call('/api/operator/plan', 'POST', {
      date: routeDate, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: fresh.plan_id,
      input_hash: fresh.input_hash,
      plan_fingerprint: fresh.plan_fingerprint,
      server_plan_token: fresh.server_plan_token,
      idempotency_key: 'seed_' + routeDate + '_' + Date.now(),
      assignments: fresh.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      }))
    });
    const v = (approved.routes && approved.routes[0] && approved.routes[0].version) || '?';
    console.log('  route ' + route.route.id + ' for ' + routeDate + ' approved as v' + v +
      ' (whole-day commit)');
  } else {
    console.log('  no plan to approve for ' + routeDate + ': ' + (planned.reason || 'unknown'));
  }

  console.log('\nDEVICE TOKENS (shown once, stored only as SHA-256 hashes):');
  drivers.forEach((d) => {
    console.log('  ' + d.display_name.padEnd(16) + ' ' + d.device_token);
  });
  console.log('\nTry the driver endpoint:');
  console.log('  curl -s -H "Authorization: Bearer ' + drivers[0].device_token + '" ' +
    API + '/api/driver/route/current | head -40');
};

run().catch((err) => { console.error('SEED FAILED: ' + err.message); process.exit(1); });
