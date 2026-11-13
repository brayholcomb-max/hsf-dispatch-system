/* ONE SCREEN THAT ANSWERS "IS ANYTHING WRONG?" (5.0H.52, Parts 26–28.)
 *
 * The launch runbook tells the owner exactly one thing to open when a Saturday
 * looks wrong: MORE → System health. That makes the screen a promise, and this
 * suite is the promise being kept:
 *
 *   1. Every one of the six lines the runbook names is actually answerable —
 *      the endpoint returns a fact for each, on a database with no history.
 *   2. The trial warning is silent until it matters, and truthful when it is
 *      not, and never acts on a paid agreement by itself.
 *   3. The maintenance list is SHORT and honest about what is automatic. The
 *      north star is minimising the owner's routine work; a schedule that grows
 *      is a regression, so the size is asserted, not merely described.
 *   4. Nothing on the screen is a secret. A health endpoint that leaks a key is
 *      worse than no health endpoint.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { trialStatus, MAINTENANCE, GOOGLE_TRIAL_ENDS, TRIAL_WARN_DAYS }
  from '../../functions/_lib/maintenance.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path) {
  const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + OP } });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE ONE CALENDAR ITEM — without a server
   ========================================================================== */

console.log('\n== the trial warning is silent until it matters ==');
{
  const ends = Date.parse(GOOGLE_TRIAL_ENDS + 'T00:00:00Z');
  const dayBefore = (n) => new Date(ends - n * 86400000);

  const early = trialStatus(dayBefore(120));
  eq('four months out it is OK', early.state, 'OK');
  eq('  and says nothing at all', early.says, null);

  const soon = trialStatus(dayBefore(10));
  eq('ten days out it warns', soon.state, 'WARN');
  ok('  naming the days left', /10 day/.test(soon.says), soon.says);
  ok('  and saying deliveries carry on', /carry on/i.test(soon.says), soon.says);

  const edge = trialStatus(dayBefore(TRIAL_WARN_DAYS));
  eq('the warning starts exactly ' + TRIAL_WARN_DAYS + ' days out', edge.state, 'WARN');
  eq('and one day earlier it is still quiet',
     trialStatus(dayBefore(TRIAL_WARN_DAYS + 1)).state, 'OK');

  const gone = trialStatus(new Date(ends + 5 * 86400000));
  eq('after the date it is EXPIRED', gone.state, 'EXPIRED');
  ok('  and says a person has to activate billing',
     /activate billing/i.test(gone.says), gone.says);

  /* THE STANDING INSTRUCTION. HSF may warn about a paid agreement. It may not
     enter one, and it may not describe itself as about to. */
  for (const s of [soon, gone]) {
    ok('the warning never claims HSF will pay: ' + s.state,
       !/we will|automatically (activate|enable|pay)/i.test(s.says), s.says);
  }
}

console.log('\n== the maintenance list is short, and honest about what is automatic ==');
{
  const mine = MAINTENANCE.filter((m) => !m.automatic);
  ok('the whole list of owner jobs is ' + mine.length, mine.length <= 5,
     mine.map((m) => m.what));
  ok('  and none of them is weekly or daily',
     !mine.some((m) => /week|daily|every day/i.test(m.when)), mine.map((m) => m.when));
  ok('  every one says why a person has to do it',
     mine.every((m) => typeof m.why === 'string' && m.why.length > 20), mine);
  ok('activating billing is an owner job, never automatic',
     mine.some((m) => m.id === 'trial'), MAINTENANCE.map((m) => m.id));
  ok('the database backup is automatic',
     MAINTENANCE.some((m) => m.id === 'backup' && m.automatic), null);
  ok('and so is pulling orders',
     MAINTENANCE.some((m) => m.id === 'intake' && m.automatic), null);
}

/* ==========================================================================
   2. THE SIX LINES — against a running server
   ========================================================================== */

console.log('\n== the endpoint answers every line the runbook names ==');
const st = await req('/api/operator/system-status');
eq('system health answers', st.status, 200);
{
  const d = st.data || {};

  ok('1. Orders  — one word', typeof (d.intake && d.intake.overall) === 'string', d.intake);
  ok('   and a fresh database says NEVER_RUN rather than pretending to be broken',
     ['HEALTHY', 'NEVER_RUN', 'STALE', 'ERRORING'].includes(d.intake && d.intake.overall),
     d.intake && d.intake.overall);

  ok('2. Road routing — a mode', typeof (d.road && d.road.mode) === 'string', d.road);

  ok('3. Map — whether it can draw', d.map && typeof d.map.browser_key_present === 'boolean', d.map);

  ok('4. Data backup — automatic, with a window',
     d.backup && d.backup.automatic === true && d.backup.automatic_window_days > 0, d.backup);
  ok('   and whether a copy has ever been taken',
     d.backup && ('last_export_at' in d.backup), d.backup);

  ok('5. Driver location — what the phones are actually doing',
     ['BACKGROUND', 'APP_OPEN_ONLY', 'IDLE'].includes(d.location && d.location.health), d.location);
  ok('   counted, not guessed',
     d.location && typeof d.location.sessions_30d === 'number', d.location);

  /* 6. Source recovery is a statement of fact about where things live, and the
        endpoint's own reachability is the whole check. */
  ok('6. Source recovery — the endpoint answering IS the check', st.status === 200, null);

  ok('the one calendar item is present', d.calendar && d.calendar.ends === GOOGLE_TRIAL_ENDS,
     d.calendar);
  ok('and the maintenance list travels with it',
     Array.isArray(d.maintenance) && d.maintenance.length === MAINTENANCE.length,
     (d.maintenance || []).length);
}

console.log('\n== nothing on this screen is a secret ==');
{
  const body = JSON.stringify(st.data || {});
  ok('no Google key', !/AIza[0-9A-Za-z_\-]{10,}/.test(body), null);
  ok('no bearer token echoed back', body.indexOf(OP) === -1, null);
  ok('no field whose name is a secret',
     !/"[a-z_]*(secret|token|api_key|password)[a-z_]*"\s*:\s*"/i.test(body), null);
  /* Presence, never the value. */
  ok('the map key is reported as a boolean',
     typeof (st.data && st.data.map && st.data.map.browser_key_present) === 'boolean', null);
}

console.log('\n== and asking is read-only ==');
{
  /* Only `as_of` and the clock-derived days_left may differ between two reads;
     everything else is a fact about the system, not about the asking. */
  const strip = (o) => {
    const c = JSON.parse(JSON.stringify(o || {}));
    delete c.as_of; if (c.calendar) delete c.calendar.days_left;
    return JSON.stringify(c);
  };
  const a = strip((await req('/api/operator/system-status')).data);
  await req('/api/operator/system-status');
  const b = strip((await req('/api/operator/system-status')).data);
  ok('three checks change nothing', a === b, a === b ? null : { a: a.slice(0, 200), b: b.slice(0, 200) });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
