/* Pass 5.0H.3 — the acknowledgment says one thing, once, and never lies.

   The owner rejected the old wording, and the reason matters more than the
   words: it made four promises — a date, a Saturday, a day-before text, an ETA
   — at the one moment when nobody had yet decided anything. An acknowledgment
   confirms RECEIPT. Everything else is a later conversation.

   The second half of this suite is about the state, which had a quieter defect:
   two implementations with two different idempotency rules, one of which was
   "once per UTC day" — so the same customer could be acknowledged again, and
   "again" started at 8pm local.

   FAKE DATA ONLY. Nothing is sent to anybody.
     npx wrangler pages dev --port 8788
     node tests/backend/acknowledgment.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
/* pay-wood-1 (owner 2026-10-25): a text that says what they pay says we prefer cash (cash-first-1, 2026-10-27), on its own line before the final
   thanks. The owner's wording checks below compare the words around it (noZ); zelle-check.test.mjs holds the line itself. */
/* cash-first-1 (owner 2026-10-27): the payment line every confirmation and day-before text carries is cash first. */
const ZELLE_LINE_T = 'We prefer cash, paid to your driver once it\'s delivered.';
const noZ = (t) => typeof t === 'string' ? t.split('\n\n' + ZELLE_LINE_T + '\n\n').join(' ').split('\n\n' + ZELLE_LINE_T).join('') : t;
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), noZ(a) === noZ(b), { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
/* The surname is stored lower-case in a mixed-case name ("ZZ Ack X bhj..."); a customer reads it
   capitalised (owner 2026-10-08: names typed in one case are properly capitalised). */
const Tag = tag.charAt(0).toUpperCase() + tag.slice(1);

/* EACH ORDER GETS ITS OWN ADDRESS.

   They all shared one, and the canonical-order layer correctly merged the
   phoneless one into an earlier order at the same address — that is exactly
   what dedup is for. It made this suite crash rather than fail, which is worse:
   a crash after twenty passes reads like an environment problem. */
let addrSeq = 0;
async function makeOrder(suffix, phone) {
  const name = 'ZZ Ack ' + suffix + ' ' + tag;
  const address = (stamp + (++addrSeq) * 7) + ' Ack Way ' + suffix;
  /* A LOCAL order: the drive is stated at 20 minutes, so no fee and no address question applies and the confirmation is the
     plain one this suite is about (operator-release-b-3). With no road stated a dev server has no map, the order reads
     UNCHECKED, and its confirmation asks for the address instead (tests/backend/confirmation-with-fee.test.mjs). */
  await call('/api/operator/orders', {
    headers: { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' },
    body: { source_key: 'ack-' + stamp + '-' + suffix, customer_name: name,
            phone, address, package: 'SOPHOMORE', service: 'STACKED',
            requested_date: '2027-01-09', source_timestamp: new Date().toISOString() }
  });
  const all = (await call('/api/operator/orders')).data.orders;
  const found = all.find((o) => o.customer_name === name);
  ok('order "' + suffix + '" was created', !!found);
  if (!found) { console.log('\nFAILURES: could not set up'); process.exit(1); }
  return found;
}

/* ==========================================================================
   1. THE COPY CONFIRMS RECEIPT AND PROMISES NOTHING ELSE
   ========================================================================== */
console.log('\n== the message schedules nothing ==');

const order = await makeOrder('Main', '(555) 950-0001');
ok('a test order exists', !!order);

const preview = await call('/api/operator/orders/' + order.id + '/acknowledge', {
  body: { preview: true }
});
eq('the preview is returned', preview.status, 200);
const card = preview.data.card;
ok('there is ONE acknowledgment draft, no variations (owner 2026-10-08)', (card.variants || []).length === 1 && card.variants[0].id === 'RECOMMENDED', card.variants);

/* Word boundaries, not substrings. "delivery details" contains the letters of
   "eta", and a checker that flags the approved wording is a checker nobody
   keeps. */
const REJECTED = [
  /\bsaturday\b/, /\bday[ -]before\b/, /\beta\b/, /\bwe have you down\b/,
  /\bwork for you\b/, /\byour driver will\b/, /\btext you again\b/,
  /\bschedul(e|ed|ing)\b/, /\btime window\b/, /\bstack(ed|ing)?\b/, /\bdump(ed)?\b/, /\bcloser time\b/
];
for (const v of card.variants) {
  /* the sanctioned sentences (owner 2026-10-12): the promise of the day-before text and ETA, and the one question */
  /* ...and the delivery day, named once in its own sentence (operator-walkthrough-fixes-1, walkthrough finding 14). */
  const lower = v.text.replace(/what[’']s the earliest and latest time that works for you\?/i, ' ')
    .replace(/your delivery is on (?:sunday|monday|tuesday|wednesday|thursday|friday|saturday), [a-z]+ \d{1,2}\./i, ' ')
    .replace(/we[’']ll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of\./i, ' ').toLowerCase();
  const bad = REJECTED.filter((re) => re.test(lower)).map((re) => re.source);
  ok(v.id + ' promises nothing it should not', bad.length === 0, bad);
  ok(v.id + ' names High School Firewood', /high school firewood/i.test(v.text));
  ok(v.id + ' thanks them for the order at the start and again at the end',
    /Thank you so much for your order/.test(v.text) && /Thanks again for choosing High School Firewood!$/.test(v.text));
  /* The fixture's first name is the two-letter all-caps "ZZ", which keeps its case as typed (owner 2026-10-08). */
  ok(v.id + ' greets them by first name (ZZ is initials: no title is read from it)', v.text.indexOf('Hi ZZ,') === 0 && !/\bM[rs]\./.test(v.text.slice(0, 20)), v.text.slice(0, 30));
  ok(v.id + ' has no em dash', !/\u2014/.test(v.text), v.text);
}

const rec = card.variants.find((v) => v.id === 'RECOMMENDED');
/* NO TIME PROMISED (this fixture order has none): the first text asks for one (owner 2026-10-08). */
ok('the draft is the owner-approved wording, and with no time promised it asks the earliest and latest before the final thanks',
  /^Hi ZZ, this is High School Firewood\. Thank you so much for your order[^!]*! Your delivery is on [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}\. We'll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of\. What's the earliest and latest time that works for you\? Thanks again for choosing High School Firewood!$/.test(noZ(rec.text)) && rec.text.includes("\n\n" + ZELLE_LINE_T + "\n\n"), rec.text);

/* The rejected wording is gone from the codebase, not merely unused. */
const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const commsSrc = strip(readFileSync(join(root, 'functions/_lib/comms.mjs'), 'utf8'));
ok('the old copy is deleted, not left importable',
  !/Does Saturday work for you/.test(commsSrc));
ok('and comms.mjs re-exports the one implementation',
  /export \{ acknowledgmentText/.test(commsSrc));

/* ==========================================================================
   2. THE CARD SAYS WHAT IT IS AND WHO SENDS IT
   ========================================================================== */
console.log('\n== the card is honest about who does the sending ==');

eq('it is labelled a draft', card.heading, 'SUGGESTED DRAFT');
eq('with the check-before-sending caution', card.caution,
  'CHECK THE CUSTOMER, ORDER, AND WORDING BEFORE SENDING.');
ok('and says HSF does not send it', /HSF does not send this/.test(card.how_it_is_sent));
ok('naming who sends it and where: Lyle, from Quo (lyle-texts-1)',
  /Lyle sends it from Quo/.test(card.how_it_is_sent) && !/Messages/.test(card.how_it_is_sent));
eq('the action is the human-observed one', card.action, 'I SENT THIS TEXT');
eq('the destination phone is shown', card.phone, order.phone);
ok('with the order summary for checking against', !!card.package && !!card.service);

/* ==========================================================================
   3. ONE ACKNOWLEDGMENT PER ORDER, EVER
   ========================================================================== */
console.log('\n== receiving an order happens once ==');

const key = 'ack_' + stamp + '_main';
const sent = await call('/api/operator/messages-due', {
  body: { order_id: order.id, type: 'ACK_SENT', idempotency_key: key,
          body_text: rec.text }
});
eq('recording the send works', sent.status, 200);
eq('and it recorded', sent.data.recorded, true);
ok('with a persistent SENT [time] BY [operator] string',
  /^SENT .* BY /.test(sent.data.sent_display || ''), sent.data.sent_display);

const twice = await call('/api/operator/messages-due', {
  body: { order_id: order.id, type: 'ACK_SENT', idempotency_key: key }
});
eq('a second tap records nothing', twice.data.recorded, false);
eq('and says it already happened', twice.data.already, true);
eq('with the original time', twice.data.occurred_at, sent.data.occurred_at);

/* A DIFFERENT key on the same order must also be refused — the rule is the
   order, not the key. */
const otherKey = await call('/api/operator/messages-due', {
  body: { order_id: order.id, type: 'ACK_SENT', idempotency_key: key + '_different' }
});
eq('a different key on the same order still records nothing', otherKey.data.recorded, false);

/* The other screen. Two implementations used to disagree here. */
const viaOrders = await call('/api/operator/orders/' + order.id + '/acknowledge', {
  body: { confirm_sent: true, idempotency_key: key + '_orders' }
});
eq('the ORDERS endpoint agrees it is already done', viaOrders.data.recorded.recorded, false);
eq('and reports the same original send',
  viaOrders.data.recorded.sent_at, sent.data.occurred_at);

/* Tomorrow does not reset it. The old rule was per UTC day. */
const commEvents = await call('/api/operator/comms?order_id=' + order.id);
const acks = (commEvents.data.events || []).filter((e) => e.type === 'ACK_SENT' && e.status === 'SENT');
eq('there is exactly one acknowledgment on record, ever', acks.length, 1);

/* ==========================================================================
   4. SIMULTANEOUS TAPS FROM TWO SCREENS
   ========================================================================== */
console.log('\n== two screens, one customer, one text ==');

const raceOrder = await makeOrder('Race', '(555) 950-0002');
const raceKey = 'ack_' + stamp + '_race';
const [a, b] = await Promise.all([
  call('/api/operator/messages-due', {
    body: { order_id: raceOrder.id, type: 'ACK_SENT', idempotency_key: raceKey } }),
  call('/api/operator/orders/' + raceOrder.id + '/acknowledge', {
    body: { confirm_sent: true, idempotency_key: raceKey } })
]);
ok('both requests succeed', a.status === 200 && b.status === 200,
  { a: a.status, b: b.status });

const raceEvents = await call('/api/operator/comms?order_id=' + raceOrder.id);
const raceAcks = (raceEvents.data.events || []).filter((e) => e.type === 'ACK_SENT' && e.status === 'SENT');
eq('exactly one acknowledgment was recorded', raceAcks.length, 1);

/* ==========================================================================
   5. NO USABLE PHONE
   ========================================================================== */
console.log('\n== a customer with no number gets no send button ==');

const quiet = await makeOrder('Quiet', '');
const quietPreview = await call('/api/operator/orders/' + quiet.id + '/acknowledge', {
  body: { preview: true }
});
const qc = quietPreview.data.card;
eq('there is no send action at all', qc.action, null);
eq('and it says what is missing', qc.blocked_reason, 'PHONE NEEDED');
eq('no drafts are offered for a number nobody has', (qc.variants || []).length, 0);
eq('phone_ok is false', qc.phone_ok, false);

const dueList = await call('/api/operator/messages-due');
const quietCard = (dueList.data.due || []).find((d) => d.order_id === quiet.id);
if (quietCard) {
  eq('the TODAY card agrees there is no action', quietCard.action_label, null);
  eq('and says the same thing', quietCard.blocked_reason, 'PHONE NEEDED');
}

/* ALREADY HANDLED still works — a phone call is a real outcome. */
const handled = await call('/api/operator/messages-due', {
  body: { order_id: quiet.id, type: 'ACK_SENT', action: 'ALREADY_HANDLED',
          note: 'called them', idempotency_key: 'ack_' + stamp + '_quiet' }
});
eq('ALREADY HANDLED is accepted', handled.status, 200);
eq('and recorded', handled.data.recorded, true);
eq('as a call, not an invented text', handled.data.already_handled, true);

const quietEvents = await call('/api/operator/comms?order_id=' + quiet.id);
const qe = (quietEvents.data.events || []).find((e) => e.type === 'ACK_SENT');
ok('the channel says what really happened', qe && qe.channel !== 'SMS', qe && qe.channel);
ok('and the note is preserved', qe && /Handled directly/.test(qe.body_text || ''));

/* ==========================================================================
   6. THE EVIDENCE PERSISTS EVERYWHERE
   ========================================================================== */
console.log('\n== the sent state survives a reload, and shows on both screens ==');

const reloadedOrders = await call('/api/operator/orders');
const reloaded = (reloadedOrders.data.orders || []).find((o) => o.id === order.id);
eq('the order is ACKNOWLEDGED, from the event not a button', reloaded.order_status, 'ACKNOWLEDGED');

const reloadedCard = (await call('/api/operator/orders/' + order.id + '/acknowledge',
  { body: { preview: true } })).data.card;
eq('the card knows it was sent', reloadedCard.sent, true);
ok('with the time', !!reloadedCard.sent_at);
ok('and who sent it', !!reloadedCard.sent_by);
eq('and offers no send action', reloadedCard.action, null);

const dueAfter = await call('/api/operator/messages-due');
ok('it is no longer in the due list',
  !(dueAfter.data.due || []).some((d) => d.order_id === order.id && d.kind === 'ACKNOWLEDGMENT'));

/* ==========================================================================
   7. THE OBLIGATION APPEARS IMMEDIATELY
   ========================================================================== */
console.log('\n== a new order needs you now, not in eighteen hours ==');

const fresh = await makeOrder('Fresh', '(555) 950-0003');
const dueNow = await call('/api/operator/messages-due');
const freshCard = (dueNow.data.due || []).find((d) => d.order_id === fresh.id);
ok('a brand-new order is on the list straight away', !!freshCard);
eq('and reads DUE NOW', freshCard && freshCard.due_status, 'DUE NOW');

const today = await call('/api/operator/today?date=' + new Date().toISOString().slice(0, 10));
ok('and TODAY shows it too',
  JSON.stringify(today.data).indexOf(fresh.customer_name) !== -1);

const oblSrc = strip(readFileSync(join(root, 'functions/_lib/obligations.mjs'), 'utf8'));
ok('the eighteen-hour hiding rule is gone', !/ACKNOWLEDGE: 18/.test(oblSrc));

/* ==========================================================================
   8. AN UNKNOWN ORDER
   ========================================================================== */
console.log('\n== nothing is recorded against an order that does not exist ==');
const ghost = await call('/api/operator/messages-due', {
  body: { order_id: 'ord_no_such_' + stamp, type: 'ACK_SENT',
          idempotency_key: 'ack_' + stamp + '_ghost' }
});
eq('an unknown order is a 404', ghost.status, 404);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
