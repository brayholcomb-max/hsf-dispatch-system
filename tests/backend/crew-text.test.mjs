/* THE CREW TEXT: ONE GROUP TEXT PER DAY, FROM THE APPROVED ROUTES (crew-text-1, owner 2026-10-17).
 *
 * Bray: drivers "get constant confirmation. Sometimes it's needless", and the nightly schedule text was typed by
 * hand. The app already drafted a driver group text from the routes as sent (day-packet.mjs, with I SENT IT and
 * STALE, NEW PLAN); it was a page of rules and left out the stops. This pins what it is now:
 *
 *   PART A (pure)   the words: the day, each driver's barn time (the exact line pay reads), the stops in order as
 *                   "First L. (Town) around H:MM", a reload and "loads first" only where they apply, done about,
 *                   "not needed this time, thanks!" for every YES driver with no route, one closing line; line
 *                   breaks kept; no em or en dash anywhere, even when a name or the weather line has one.
 *   PART M (pure)   what counts as a change: a drifting estimate does not; a barn time, a stop added, moved or
 *                   dropped, HSF gear or a new YES driver does.
 *   PART U (pure)   the re-offer says only what changed: the drivers whose unit changed, "not needed" for a
 *                   driver taken off, nothing about the rest; an older-format sent text gets the whole text.
 *   PART P (pure)   the stored lifecycle (packetStates): NOT SENT, SENT, still SENT after drift, STALE with a
 *                   changes-only draft after a real change, and an older-format text for the same plan is SENT.
 *   PART T (pure)   the one TODAY item (dayCycle): "TEXT THE CREW FOR SATURDAY", closed by I SENT IT,
 *                   back as "TEXT THE CREW WHAT CHANGED" only after a real change; never on a far-off day.
 *   PART D (db)     pay still starts at the barn time the crew was told, across an update that names only the
 *                   drivers who changed (told-barn-time.mjs over a real schema in memory).
 *   PART S (static) HSF sends nothing; COPY copies the textarea's words as they are (line breaks and all).
 *
 *   node tests/backend/crew-text.test.mjs
 */
import { readFileSync } from 'node:fs';
import { buildDayPacket, crewUpdateText, crewMaterial, customerShort, townOf, CREW_CLOSING, GAP } from '../../functions/_lib/day-packet.mjs';
import { packetStates } from '../../functions/_lib/day-packet-store.mjs';
import { dayCycle } from '../../functions/_lib/day-cycle.mjs';
import { withToldBarnTimes } from '../../functions/_lib/told-barn-time.mjs';
import { freshDb, ins } from './_memory-db.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });
const read = (f) => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const DASH = /[—–]/;
const SAT = '2031-05-17', FRI = '2031-05-16', THU = '2031-05-15';

/* ------------------------------------------------------------------ fixtures: two drivers, a reload, a third YES driver */
const seg = (n, o = {}) => ({ segment: n, is_reload: n > 1, at_home_base: true, load_point_name: null, loading_starts: null,
  leaves_barn: null, back_at_barn: null, count: 'NO_COUNT', ...o });
const st = (id, load, seq, name, arr) => ({ order_id: id, load_index: load, stop_sequence: seq, status: 'PENDING', customer_name: name, planned_arrival_min: arr });
const SILAS = () => ({ driver_id: 'drv_s', driver_name: 'ZZ Silas Maddox', starts_at_barn: '7:00 AM',
  load_segments: [seg(1, { loading_starts: '7:00 AM', leaves_barn: '7:20 AM', back_at_barn: '10:40 AM' }),
                  seg(2, { loading_starts: '10:40 AM', leaves_barn: '11:05 AM', back_at_barn: '1:20 PM' })],
  stops: [st('o1', 1, 1, 'ZZ Mike Dallingham', 490), st('o2', 1, 2, 'Mrs. Ann Smith—Jones', 545), st('o3', 2, 3, 'ZZ Bo', 700)] });
const WARRICK = () => ({ driver_id: 'drv_w', driver_name: 'ZZ Warrick Cleland', starts_at_barn: '7:30 AM',
  load_segments: [seg(1, { loading_starts: '7:30 AM', leaves_barn: '7:50 AM', back_at_barn: '12:05 PM' })],
  stops: [st('o4', 1, 1, 'ZZ Silas McFarrow', 560), st('o5', 1, 2, 'ZZ Pat Lee', 640)] });
const PLACES = { o1: { address: '171 Zzfixture Ln, Cumming, GA 30028' }, o2: { address: '100 Fake Ridge Ln' },
  o3: { address: '110 Academy St, Canton, GA 30114' }, o4: { address: '4081 Timber Ridge Road, Ball Ground, GA' }, o5: { address: '1 Elm St, Apt 4' } };
const facts = (over = {}) => ({ date: SAT, plan: { plan_kind: 'ROUTE', plan_version: 3, assignments: [SILAS(), WARRICK()] },
  repair: { needed: false, reasons: [] }, phones: [], availability: [], gear: [], departed: new Set(), equipment: [], trucks: {},
  referrals: [], weather: null, stopPlaces: PLACES, notNeeded: [{ driver_id: 'drv_t', driver_name: 'ZZ Tobin Long' }], ...over });
const crew = (f) => buildDayPacket(f).texts.DRIVER_GROUP;

console.log('\n==== PART A: the words ====');
const T0 = crew(facts()).text;
{
  const blocks = T0.split('\n\n');
  eq('the day, each driver, the not-needed line, the closing line: five blocks', blocks.length, 5);
  eq('the header names the day', blocks[0], 'Saturday May 17 schedule');
  eq('Silas: barn time and loads first, his stops in order with the town, the reload where it falls, done about', blocks[1],
    'Silas: at the barn 6:45 AM, loads first.\n1. Mike D. (Cumming) around 8:10\n2. Ann S. around 9:05\nReload at the barn around 10:40\n3. Bo (Canton) around 11:40\nDone about 1:20 PM.');
  eq('Warrick: no "loads first", no reload, a town with no ZIP still read, an address with no town said without one', blocks[2],
    'Warrick: at the barn 7:15 AM.\n1. Silas M. (Ball Ground) around 9:20\n2. Pat L. around 10:40\nDone about 12:05 PM.');
  eq('every driver who said YES and got no route is answered', blocks[3], 'Tobin: not needed this time, thanks!');
  eq('one closing line, exactly the owner’s', blocks[4], CREW_CLOSING);
  eq('  which is', CREW_CLOSING, 'Everything\'s in the app. Open it tonight, tap Prepare for tomorrow, bring your wheelbarrow, strap and blower or broom.');
  ok('no em or en dash anywhere, even from a customer’s name', !DASH.test(T0), T0);
  ok('no order id, street or ZIP reaches the chat', !/o[1-5]\b|Zzfixture|Academy|30028|Timber/.test(T0), T0);
  ok('the barn line keeps the shape pay reads ("Silas: at the barn 6:45 AM")', /^Silas: at the barn 6:45 AM\b/m.test(T0) && /^Warrick: at the barn 7:15 AM\b/m.test(T0));
  const w = crew(facts({ weather: 'Cold — frost at dawn' })).text;
  ok('the weather line, when there is one, comes last and loses its dash', w.endsWith('\nCold, frost at dawn') && !DASH.test(w), w.slice(-60));
  const one = crew(facts({ plan: { plan_kind: 'ROUTE', plan_version: 3, assignments: [WARRICK()] }, notNeeded: [] })).text;
  ok('one truck: nobody "loads first"; no YES driver left over: no not-needed line', !/loads first|not needed/.test(one), one);
  const routedYes = crew(facts({ notNeeded: [{ driver_id: 'drv_w', driver_name: 'ZZ Warrick Cleland' }, { driver_id: 'drv_t', driver_name: 'ZZ Tobin Long' }] })).text;
  ok('a driver with a route is never told he is not needed', !/Warrick: not needed/.test(routedYes) && /Tobin: not needed/.test(routedYes), routedYes);
  const noBarn = facts(); noBarn.plan.assignments[1].starts_at_barn = null;
  const nb = crew(noBarn);
  ok('a barn time the plan does not hold is marked, never guessed (and blocks I SENT IT as before)', nb.text.includes('Warrick: at the barn ' + GAP + '.') && nb.gaps === 1, nb.text);
  eq('customer names: first name and last initial; a title or the fixture prefix is not a name', ['ZZ Silas McFarrow', 'Mr. Rick Stone', 'Cher', '', null].map(customerShort),
    ['Silas M.', 'Rick S.', 'Cher', 'Customer', 'Customer']);
  eq('towns: only from "street, town, GA ZIP"; a unit is not a town', ['1 A St, Cumming, GA 30040', '2 B Rd, Cumming GA 30041', '3 C Ln', '4 D Ct, Apt 2', '5 E Way, Ball Ground, GA'].map(townOf),
    ['Cumming', 'Cumming', null, null, 'Ball Ground']);
  const ref = crew(facts({ referrals: [{ order_id: 'o5', customer_name: 'ZZ Pat Lee', driver_id: 'drv_w', driver_name: 'ZZ Warrick Cleland' }] })).text;
  ok('a referral is said on its stop, short', /^2\. Pat L\. around 10:40, Warrick’s referral$/m.test(ref), ref);
}

console.log('\n==== PART M: what counts as a change ====');
{
  const fp = (f) => crew(f).fingerprint;
  const base = fp(facts());
  const drift = facts(); drift.plan.assignments[0].stops[1].planned_arrival_min += 10; drift.plan.assignments[1].load_segments[0].back_at_barn = '12:20 PM';
  eq('a stop estimate drifting ten minutes and a later done time: no change, nobody is re-texted', fp(drift), base);
  const barn = facts(); barn.plan.assignments[1].starts_at_barn = '7:45 AM';
  const swap = facts(); swap.plan.assignments[1].stops.reverse();
  const drop = facts(); drop.plan.assignments[0].stops.pop();
  const add = facts(); add.plan.assignments[1].stops.push(st('o6', 1, 3, 'ZZ Lee Ashgrove', 700));
  const yes = facts({ notNeeded: [{ driver_id: 'drv_t', driver_name: 'ZZ Tobin Long' }, { driver_id: 'drv_g', driver_name: 'Gunnar Minton' }] });
  const gear = facts({ equipment: [{ driver_id: 'drv_w', hsf_wheelbarrow: 1, hsf_strap: 0 }] });
  for (const [what, f] of Object.entries({ 'a barn time': barn, 'two stops swapped': swap, 'a stop dropped': drop, 'a stop added': add,
    'a new YES driver to answer': yes, 'HSF gear for a driver': gear })) ok('changes on ' + what, fp(f) !== base);
  eq('the weather line never changes it', fp(facts({ weather: 'Rain after 2 PM' })), base);
  ok('the material is the units without estimates', !/around|Done about/.test(crewMaterial(T0)) && /Silas: at the barn 6:45 AM/.test(crewMaterial(T0)), crewMaterial(T0));
}

console.log('\n==== PART U: the re-offer says only what changed ====');
{
  const barn = facts(); barn.plan.assignments[1].starts_at_barn = '7:45 AM';
  const u = crewUpdateText(SAT, T0, crew(barn).text);
  eq('Warrick’s barn time moved: only Warrick’s block, then the closing line', u,
    'Update for Saturday May 17, only what changed\n\nWarrick: at the barn 7:30 AM.\n1. Silas M. (Ball Ground) around 9:20\n2. Pat L. around 10:40\nDone about 12:05 PM.\n\n' + CREW_CLOSING);
  ok('  Silas and Tobin hear nothing', !/Silas:|Tobin:/.test(u), u);
  const off = facts({ plan: { plan_kind: 'ROUTE', plan_version: 4, assignments: [SILAS()] } });
  const u2 = crewUpdateText(SAT, T0, crew(off).text);
  ok('Warrick taken off the day: "Warrick: not needed this time, thanks!", Silas (now the only truck) gets his block again',
    /^Warrick: not needed this time, thanks!$/m.test(u2) && /^Silas: at the barn 6:45 AM\.$/m.test(u2), u2);
  const newYes = facts({ notNeeded: [{ driver_id: 'drv_t', driver_name: 'ZZ Tobin Long' }, { driver_id: 'drv_g', driver_name: 'Gunnar Minton' }] });
  eq('a new YES driver with no route: just his line, no closing (nobody’s route changed)', crewUpdateText(SAT, T0, crew(newYes).text),
    'Update for Saturday May 17, only what changed\n\nGunnar: not needed this time, thanks!');
  const legacy = 'Drivers, Saturday May 17.\nSilas: at the barn 7:00 AM, out 7:20 AM. Loads 1st.';
  eq('a text sent in the older format gets the whole current text, not a guess at the difference', crewUpdateText(SAT, legacy, crew(barn).text), crew(barn).text);
  ok('no dash in any update', !DASH.test(u + u2));
}

console.log('\n==== PART P: the stored lifecycle ====');
{
  const row = (fp, status, o = {}) => ({ id: 'dpk_' + fp.slice(0, 4) + status, delivery_date: SAT, kind: 'DRIVER_GROUP', plan_version: 3, fingerprint: fp,
    text: T0, generated_at: '2031-05-16T21:00:00.000Z', status, sent_at: null, sent_by: null, sent_text: null, superseded_at: null, ...o });
  const b0 = buildDayPacket(facts());
  const fp0 = b0.texts.DRIVER_GROUP.fingerprint;
  let s = packetStates(b0, []);
  eq('after approval, nothing sent: NOT SENT, the whole schedule offered', [s.kinds.DRIVER_GROUP.state, s.kinds.DRIVER_GROUP.draft.text === T0], ['NOT_SENT', true]);
  const sent = row(fp0, 'SENT', { sent_at: '2031-05-16T22:00:00.000Z', sent_by: 'BRAY', sent_text: T0 });
  s = packetStates(b0, [sent]);
  eq('I SENT IT: SENT, nothing offered', [s.kinds.DRIVER_GROUP.state, s.kinds.DRIVER_GROUP.draft], ['SENT', null]);
  const drift = facts(); drift.plan.assignments[0].stops[0].planned_arrival_min += 5;
  eq('estimates drift after it was sent: still SENT (no needless text)', packetStates(buildDayPacket(drift), [sent]).kinds.DRIVER_GROUP.state, 'SENT');
  const barn = facts(); barn.plan.assignments[1].starts_at_barn = '7:45 AM'; barn.plan.plan_version = 4;
  s = packetStates(buildDayPacket(barn), [sent]);
  const k = s.kinds.DRIVER_GROUP;
  eq('Warrick’s barn time changed: re-offered, as only what changed', [k.state, k.draft.changes_only, /^Update for Saturday May 17, only what changed\n\nWarrick: at the barn 7:30 AM\./.test(k.draft.text)], ['STALE_NEW_PLAN', true, true]);
  ok('  the text that was sent is kept as the record', k.previous_sent.text === T0 && k.previous_sent.sent_by === 'BRAY');
  const sentUpdate = row(k.fingerprint, 'SENT', { plan_version: 4, text: buildDayPacket(barn).texts.DRIVER_GROUP.text, sent_text: k.draft.text, sent_at: '2031-05-16T23:00:00.000Z', sent_by: 'BRAY' });
  eq('the update sent: SENT again, and the card closes', packetStates(buildDayPacket(barn), [sent, sentUpdate]).kinds.DRIVER_GROUP.state, 'SENT');
  const old = row('aaaaaaaaaaaaaaaa', 'SENT', { text: 'Drivers, Saturday May 17.\nSilas: at the barn 7:00 AM, out 7:20 AM.', sent_at: 'x', sent_by: 'BRAY' });
  eq('a text sent in the older format for the same plan is still what they were told: SENT, not re-asked', packetStates(b0, [old]).kinds.DRIVER_GROUP.state, 'SENT');
  const oldNext = packetStates(buildDayPacket(barn), [old]).kinds.DRIVER_GROUP;
  eq('  for a newer plan it is STALE, with the whole schedule (no guessed difference)', [oldNext.state, oldNext.draft.changes_only, oldNext.draft.text === buildDayPacket(barn).texts.DRIVER_GROUP.text], ['STALE_NEW_PLAN', false, true]);
}

console.log('\n==== PART T: the one TODAY item ====');
{
  const day = (kinds, state = 'NOT_SENT') => ({ date: SAT,
    orders: { n: 5, acks_owed: [], unpriced: [], fee_open: [], fee_rows: [] },
    staffing: { known: true, fresh: true, state: 'ENOUGH', required_more: 0, confirmed: 2, to_ask: [] },
    routes: { n: 2, approved: 2, stops: 5, terminal: 0, closed: 0, departed: 0, reapprove_open: false, open_driver: null },
    texts: { known: true, owed: 0 }, trucks: { unknown: [] },
    packet: { state, all_sent: kinds.DRIVER_GROUP === 'SENT' && kinds.LYLE === 'SENT', kinds },
    phones: [{ driver_id: 'a', driver_name: 'ZZ Arlo Pemberton', ready: true }], closeout: { unfinished: 0 }, money: null, settlement: null });
  const card = (f, today = FRI) => dayCycle(f, { viewer: 'BRAY', today });
  const c1 = card(day({ DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' }));
  eq('the evening before, approved and not sent: one item, "TEXT THE CREW FOR SATURDAY", opening the text', [c1.stage, c1.concern.head, c1.action.act, c1.action.date],
    ['DRIVER_LYLE_PACKET', 'TEXT THE CREW FOR SATURDAY', 'day-packet', SAT]);
  ok('  it says what to do: copy, send, I SENT IT', /Copy it, send it, then tap I SENT IT\./.test(c1.concern.says), c1.concern.says);
  const c2 = card(day({ DRIVER_GROUP: 'SENT', LYLE: 'NOT_SENT' }));
  ok('I SENT IT on the crew text closes the crew item (Lyle’s text is what is left)', !/CREW/.test(c2.concern.head), c2.concern.head);
  const c3 = card(day({ DRIVER_GROUP: 'SENT', LYLE: 'SENT' }, 'SENT'));
  ok('both sent: no texts item at all', c3.stage !== 'DRIVER_LYLE_PACKET', c3.stage);
  const c4 = card(day({ DRIVER_GROUP: 'STALE_NEW_PLAN', LYLE: 'SENT' }, 'STALE_NEW_PLAN'));
  eq('a barn time or stop changed after it was sent: back, as what changed', [c4.concern.head, c4.concern.code, c4.action.act], ['TEXT THE CREW WHAT CHANGED FOR SATURDAY', 'PACKET_STALE', 'day-packet']);
  const c5 = card(day({ DRIVER_GROUP: 'SENT', LYLE: 'STALE_NEW_PLAN' }, 'STALE_NEW_PLAN'));
  ok('only Lyle’s text stale: the crew is not re-texted', !/CREW/.test(c5.concern.head), c5.concern.head);
  const far = card(day({ DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' }), THU);
  ok('two days out it is not on TODAY yet (TODAY is what is immediate)', far.stage !== 'DRIVER_LYLE_PACKET', far.stage);
  const dayOf = card(day({ DRIVER_GROUP: 'NOT_SENT', LYLE: 'NOT_SENT' }), SAT);
  ok('on the day itself it is a phone call, not a card', dayOf.stage !== 'DRIVER_LYLE_PACKET', dayOf.stage);
}

console.log('\n==== PART D: pay reads the told barn time across an update ====');
{
  const { raw, db } = freshDb();
  const full = crew(facts()).text;
  const barn = facts(); barn.plan.assignments[1].starts_at_barn = '8:00 AM';
  const upd = crewUpdateText(SAT, full, crew(barn).text);
  const base = { delivery_date: SAT, kind: 'DRIVER_GROUP', generated_at: '2031-05-16T21:00:00.000Z', status: 'SENT', sent_by: 'BRAY', data_mode: 'PRODUCTION' };
  ins(raw, 'day_packets', { ...base, id: 'dpk_1', plan_version: 3, fingerprint: 'f1', text: full, sent_at: '2031-05-16T22:00:00.000Z', sent_text: full });
  ins(raw, 'day_packets', { ...base, id: 'dpk_2', plan_version: 4, fingerprint: 'f2', text: crew(barn).text, sent_at: '2031-05-16T23:00:00.000Z', sent_text: upd });
  const rows = await withToldBarnTimes(db, [{ route_date: SAT, driver_id: 'drv_s', driver_name: 'ZZ Silas Maddox' }, { route_date: SAT, driver_id: 'drv_w', driver_name: 'ZZ Warrick Cleland' }]);
  eq('Silas (not in the update) was told 6:45 AM by the first text; Warrick was told 7:45 AM by the update',
    rows.map((r) => [r.told_barn_clock, r.told_barn_source]), [['6:45 AM', 'DRIVER_GROUP_TEXT'], ['7:45 AM', 'DRIVER_GROUP_TEXT']]);
}

console.log('\n==== PART S: HSF sends nothing; COPY keeps the line breaks ====');
{
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const lib = strip(read('functions/_lib/day-packet.mjs') + read('functions/_lib/day-packet-store.mjs') + read('functions/api/operator/day-packet.js'));
  ok('no send path in the crew text code (no fetch, no SMS provider, no sms: link)', !/fetch\(|twilio|sms:|sendSms|messages\.create/i.test(lib));
  const op = read('operator/operator.js');
  const fn = op.slice(op.indexOf('function copyDayPacket'), op.indexOf('function sendDayPacket'));
  ok('COPY copies the textarea’s value as it is (every line break)', /ta \? ta\.value/.test(fn) && /copyText\(text,/.test(fn), fn.slice(0, 300));
  ok('the draft is shown in a textarea, so the person sees the lines as they will be sent', /<textarea class="dp-text dp-edit" id="dp_text_'/.test(op));
  ok('the changes-only draft says so on the sheet', /data-dp-changes-only/.test(op));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
