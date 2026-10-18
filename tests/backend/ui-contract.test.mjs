/* Pass 5.0H.4 — the test that would have caught the broken button.

   5.0H.3 shipped an APPROVE & SEND button that could not work. The server had
   been hardened to require an idempotency key; the UI function that calls it
   was never updated, and never tested. Every test hit the API directly, so the
   API passed and the button was dead — and the pass summary said the feature
   worked.

   The lesson is narrow and worth encoding: an endpoint contract and the code
   that calls it are two different things, and testing one proves nothing about
   the other. This file reads the shipped UI source and fails if it drops any
   part of a contract the server enforces.

   It is deliberately static. It needs no server, so it cannot be skipped when
   one is not running — which is exactly when a broken build slips out.

     node tests/backend/ui-contract.test.mjs */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
/* Comments may discuss anything; code may not. */
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const opJs = read('operator/operator.js');
const opJsCode = code(opJs);
const opHtml = read('operator/index.html');
const planApi = code(read('functions/api/operator/plan.js'));

/* Both the source and the deployed copy, because a fix that never reaches
   deploy/ is not a fix. */
const deployedJs = read('deploy/operator/operator.js');

/* BEFORE ORDER, PRESENCE (5.0H.19).

   `src.indexOf(a) < src.indexOf(b)` is TRUE when `a` is missing, because
   indexOf returns -1. Every assertion of that shape in this project therefore
   passed when the thing it was checking for had been deleted — greener the more
   was removed. This asserts both tokens exist first, then their order. */
function orderedIn(src, first, second) {
  const a = src.indexOf(first), b = src.indexOf(second);
  return { ok: a !== -1 && b !== -1 && a < b, a, b,
    missing: a === -1 ? first : (b === -1 ? second : null) };
}


/* ==========================================================================
   1. THE APPROVAL CONTRACT SURVIVES THE ROUND TRIP
   ========================================================================== */
console.log('\n== the UI keeps everything the server requires ==');

ok('loadPlan stores the whole envelope, not just d.plan',
  /state\.planEnvelope\s*=\s*d;/.test(opJsCode),
  'the plan id and input hash are discarded otherwise');
ok('and it is what approveAll reads',
  /function approveAll\(\)[\s\S]{0,300}state\.planEnvelope/.test(opJsCode));

for (const field of ['plan_id', 'input_hash', 'idempotency_key']) {
  ok('the approval request sends ' + field,
    new RegExp('function approveAll\\(\\)[\\s\\S]{0,3000}' + field + ':').test(opJsCode),
    'the server refuses the request without it');
}
ok('and the plan fingerprint, so an edited plan is caught',
  /function approveAll\(\)[\s\S]{0,3000}plan_fingerprint:/.test(opJsCode));

ok('the idempotency key is derived from the plan, not generated fresh each tap',
  /function approvalKeyFor\([\s\S]{0,300}input_hash/.test(opJsCode));
ok('and it survives a reload', /localStorage\.setItem\('hsf\.op\.approval\./.test(opJsCode));

/* Q3 (5.0H.107): state.approving names the day and key in flight ({ date, key }), not just true. */
ok('a duplicate tap is prevented while the request is in flight',
  /state\.approving\s*=\s*(true|\{\s*date)/.test(opJsCode) && /if \(state\.approving\) return;/.test(opJsCode));
ok('and the button is not re-enabled after a durable success',
  !/btn\.disabled = false;[\s\S]{0,120}APPROVED/.test(opJsCode));

/* Q3 (5.0H.107): a re-checked refusal commits under the next attempt of the key (key~1), so the
   reconciliation accepts the key or any attempt of it. */
ok('a lost response reconciles against the server instead of retrying blind',
  /last_commit[\s\S]{0,200}idempotency_key[\s\S]{0,200}lk === key \|\| lk\.indexOf\(key \+ '~'\) === 0/.test(opJsCode));
ok('the outcome is a durable status line, not only a toast',
  /id="approveState"/.test(opJsCode) && /statusline/.test(opJsCode));

/* The server side of the same contract. */
console.log('\n== and the server refuses anything less ==');
ok('plan_id is required', /if \(!planId\) missing\.push\('plan_id'\)/.test(planApi));
ok('input_hash is required', /if \(!claimedHash\) missing\.push\('input_hash'\)/.test(planApi));
ok('idempotency_key is required', /if \(!idempotencyKey\) missing\.push\('idempotency_key'\)/.test(planApi));
ok('staleness is not optional any more',
  !/if \(claimedHash && claimedHash !== currentHash\)/.test(planApi),
  'a missing hash must not skip the check');
/* 5.0H.5: the check is no longer "recompute from the request and compare to
   another request field". The server holds the plan it issued and compares
   against THAT. */
ok('the submitted plan is verified against the server-held one',
  /verifyPlanSubmission\(/.test(planApi));
ok('a server plan token is required', /missing\.push\('server_plan_token'\)/.test(planApi));
ok('and the fingerprint is required, not optional',
  /missing\.push\('plan_fingerprint'\)/.test(planApi));
ok('the client-vs-client comparison is gone',
  !/claimedFingerprint && claimedFingerprint !== submittedFingerprint/.test(planApi));
ok('and the approval commits the SERVER copy of the plan',
  /assignments: authoritativeAssignments/.test(planApi));
ok('the whole eligible day must be covered', /eligibleOrderIds\(db, date\)/.test(planApi));
/* AN ORDERING ASSERTION MUST FIRST PROVE BOTH THINGS EXIST (5.0H.19).

   `a.indexOf(x) < a.indexOf(y)` is TRUE when x is missing, because indexOf
   returns -1. So this passed whether or not the audit row was written at all —
   deleting the INSERT entirely would have made it greener. Both tokens are
   checked for presence before their order is compared. */
(function () {
  const auditAt = planApi.indexOf('INSERT INTO audit_log');
  const batchAt = planApi.indexOf('db.batch(statements)');
  ok('the plan endpoint writes an audit row at all', auditAt !== -1, auditAt);
  ok('and commits through one batch at all', batchAt !== -1, batchAt);
  ok('the audit row is inside the batch',
    auditAt !== -1 && batchAt !== -1 && auditAt < batchAt, { auditAt, batchAt });
})();
/* The re-read is gone, replaced by a database-enforced compare-and-swap: two
   callers can both pass a re-read, but only one can insert the CAS row. */
ok('a compare-and-swap row is inside the batch',
  planApi.indexOf('casStatement') > 0 &&
  orderedIn(planApi, 'casStatement', 'await db.batch(statements)').ok);
/* THE REVISION IS ADVANCED BY TRIGGERS, NOT BY THE ENDPOINT (5.0H.19).

   This asserted `orderedIn(src, 'bumpRevisionStatement', 'db.batch')`, and
   `bumpRevisionStatement` does not exist anywhere in functions/ — by design.
   plan-authority.mjs says so in as many words: "There is deliberately no
   bumpRevision()", because the discipline-based model failed and the authority
   is advanced by database triggers that no caller can forget. The assertion
   passed for four passes purely because `indexOf` returns -1 for a missing
   token, so it was checking that something absent came before something
   present.

   What actually protects an approval is asserted instead, and it is real: the
   compare-and-swap row naming the revision it expects, inserted inside the same
   batch, where a BEFORE INSERT trigger aborts the whole thing if the authority
   has moved. */
ok('the plan authority is advanced by triggers, not by endpoint code',
  !/bumpRevisionStatement/.test(planApi));
ok('and the compare-and-swap names the revision it expects',
  /currentRevision|currentDateRevision/.test(planApi));
ok('the token is spent inside the batch',
  orderedIn(planApi, 'consumeArtifactStatement', 'await db.batch(statements)').ok);
ok('and the old re-read-then-hope check is gone', !/const hashAtCommit/.test(planApi));

const migration15 = read('migrations/0015_server_authority.sql');
ok('the assertion is a database trigger', /CREATE TRIGGER trg_plan_cas_check/.test(migration15));
ok('that aborts the whole batch', /RAISE\(ABORT/.test(migration15));

/* The UI must send the token, or the server has nothing of its own to compare. */
ok('the UI sends the server plan token',
  /function approveAll\(\)[\s\S]{0,3000}server_plan_token:/.test(opJsCode));
ok('and refuses to try without one',
  /!env\.server_plan_token/.test(opJsCode));

/* ONE PLAN, NOT TWO (5.0H.81D). The planning screen offered HSF'S PLAN and
   YOUR ARRANGEMENT side by side, with a switch between them — two plans for one
   Saturday, one of which had no times and was overwritten by approval. Lyle's
   changes are now decisions inside the one plan, so the switch is gone. The
   server's MANUAL source is untouched; the screen simply no longer needs it. */
ok('the screen no longer offers a second, arranged plan to switch to',
  !/data-act="plan-source"/.test(opJsCode) && !/source=MANUAL/.test(opJsCode));
ok('and the one plan says when it includes Lyle\'s own changes',
  /Includes your changes/.test(opJsCode));
ok('with one way back to HSF\'s own plan', /data-act="pin-reset"/.test(opJsCode));
ok('no stale "approve the route again" wording remains',
  !/approve the route again/i.test(opJsCode));

/* Driver acceptance is not inferred from an arrangement. */
const commitLib = code(read('functions/_lib/day-commit.mjs'));
ok('an unanswered driver is a hard stop',
  /problems\.push\(\{ kind: 'DRIVER_HAS_NOT_ACCEPTED'/.test(commitLib));
ok('unless deliberately confirmed', /driver_working_confirmations/.test(commitLib));

/* Scripts do not get a bypass either. */
ok('demo-roundtrip uses the safe service',
  !/routes\/' \+ route\.route\.id \+ '\/approve/.test(read('scripts/demo-roundtrip.mjs')));
ok('and so does the seed',
  !/\/approve'/.test(code(read('scripts/dev-seed.mjs'))));

/* ==========================================================================
   2. THE LEGACY APPROVAL BYPASS IS GONE
   ========================================================================== */
console.log('\n== nothing calls the unsafe single-route approval ==');

ok('the Operator UI does not call it',
  !/routes\/[^']*'\s*\+\s*[^)]*\+\s*'\/approve'/.test(opJsCode) &&
  !/\/approve'/.test(opJsCode),
  'it bypassed the stale check, the idempotency key, protected work and the transaction');
ok('the deployed copy does not either', !/\/approve'/.test(code(deployedJs)));

const legacy = read('functions/api/operator/routes/[routeId]/approve.js');
ok('the endpoint itself is closed', /LEGACY_APPROVE_CLOSED/.test(legacy));
ok('and says what to use instead', /POST \/api\/operator\/plan/.test(legacy));
ok('the live handler returns the refusal rather than approving',
  /export const onRequestPost = handler\(async \(context\) => \{[\s\S]{0,400}return badRequest\(LEGACY_APPROVE_CLOSED/.test(legacy));

/* ==========================================================================
   3. ONE ACKNOWLEDGMENT IMPLEMENTATION
   ========================================================================== */
console.log('\n== there is exactly one acknowledgment experience ==');

ok('the old ORDERS box is gone', !/id = 'ackBox'|id="ackBox"/.test(opJsCode));
/* Code, not comments — the comment explaining the deletion names the old label
   on purpose, and that is exactly the kind of note worth keeping. */
ok('so is its button label', !/I SENT IT — RECORD IT/.test(opJsCode));
ok('and its confirm function', !/function confirmAck/.test(opJsCode));

const sheetCount = (opJsCode.match(/function openMessageSheet\(/g) || []).length;
eq('one sheet component draws it', sheetCount, 1);
ok('ORDERS opens that same component',
  /function openAck\([\s\S]{0,1400}openMessageSheet\(/.test(opJsCode));

ok('the draft is labelled', /SUGGESTED DRAFT/.test(opJs));
ok('with the check warning',
  /CHECK THE CUSTOMER, ORDER, AND WORDING BEFORE SENDING/.test(opJs));
ok('COPY TEXT is offered', /COPY TEXT/.test(opJs));
ok('and the action is the human-observed one', /I SENT THIS TEXT/.test(opJs));
ok('the send record carries a deterministic key',
  /function messageIdempotencyKey\(/.test(opJsCode));
ok('and a lost response reconciles rather than offering a second send',
  /acknowledge'[\s\S]{0,400}check\.card && check\.card\.sent/.test(opJsCode));

/* AND THE SCREEN THAT LISTS ORDERS ACTUALLY DRAWS IT.

   5.0H.5 shipped the acknowledgment button and its evidence inside orderCard(),
   which only the ROUTES "unassigned" list calls. The ORDERS screen builds its
   rows with orderRowCard() and showed neither. Every assertion above passed the
   whole time, because they ask whether the strings are in the file. So: the
   block is one function, and both card renderers call it. */
const ackBlockCount = (opJsCode.match(/function ackBlock\(/g) || []).length;
eq('one function draws the acknowledgment block', ackBlockCount, 1);
ok('the ROUTES card calls it',
  /function orderCard\([\s\S]{0,2200}ackBlock\(o\)/.test(opJsCode));
/* The whole body of orderRowCard, up to the next top-level function: a character window broke as the
   card grew (ops-release-3's referral sticker), which says nothing about whether the block is drawn. */
const rowCardBody = (() => { const i = opJsCode.indexOf('function orderRowCard(');
  if (i < 0) return ''; const j = opJsCode.indexOf('\n  function ', i + 1); return opJsCode.slice(i, j < 0 ? undefined : j); })();
ok('and the ORDERS list card calls the same one', /ackBlock\(o\)/.test(rowCardBody));
ok('evidence is shown for a recorded send, not merely a non-NEW status',
  /function ackBlock\([\s\S]{0,300}if \(ack\.sent\)/.test(opJsCode));
ok('recording returns to the screen you were on, not always TODAY',
  /box\.remove\(\); render\(\);/.test(opJsCode));

/* Server side: one service, both endpoints delegating to it. */
const ackLib = code(read('functions/_lib/acknowledgment.mjs'));
const ackEndpoint = code(read('functions/api/operator/orders/[orderId]/acknowledge.js'));
const messagesDue = code(read('functions/api/operator/messages-due.js'));
/* Both doors go through recordAckAndFee (operator-release-b-3), which calls recordAcknowledgment and then records the fee when the
   confirmation carried it: one wrapper, so the two screens cannot differ. */
const feeRecord = code(read('functions/_lib/fee-quote-record.mjs'));
ok('the orders endpoint delegates', /recordAckAndFee\(/.test(ackEndpoint) && /recordAcknowledgment\(/.test(feeRecord));
ok('messages-due delegates too', /recordAckAndFee\(/.test(messagesDue));
ok('neither implements its own idempotency rule',
  !/date\(occurred_at\) = date\(\?\)[\s\S]{0,80}ACK/.test(messagesDue));
ok('a reused key is checked against the same order and type',
  /byKey\.order_id !== orderId \|\| byKey\.type !== ACK_SENT/.test(ackLib));
ok('the event, projection and audit are one transaction',
  /db\.batch\(\[[\s\S]{0,900}INSERT INTO audit_log/.test(ackLib));
ok('the rejected scheduling copy is not importable',
  !/Does Saturday work for you/.test(code(read('functions/_lib/comms.mjs'))));

/* ==========================================================================
   4. THE THREE FUNCTIONS, AND WHAT IS NOT A TAB
   ========================================================================== */
console.log('\n== three operating tabs, MORE in the header ==');
const screens = (opHtml.match(/data-screen="([a-z]+)"/g) || []).map((m) => m.match(/"([a-z]+)"/)[1]);
/* ops-lane-1: plus NOW, second (owner 2026-10-05: "it should be able to be a whole tab in HSF,
   like 'See what's going on now'"). Exact order, so a fifth tab still fails here. */
/* schedule-tab-1 (owner 2026-10-18: "a live updated and clear schedule for the operator ... that has its own tab"):
   plus SCHEDULE, third. */
eq('five tabs: the three jobs plus NOW and SCHEDULE', screens.length, 5);
eq('and they are the three jobs the owner named, with NOW second and SCHEDULE third', screens.join(','), 'today,now,schedule,orders,money');
ok('MORE is a header action', /id="moreBtn"/.test(opHtml));

/* ==========================================================================
   5. PRACTICE IS SCOPED TO ITS OWN SESSION
   ========================================================================== */
console.log('\n== practice cannot delete somebody else\'s practice ==');
const practice = code(read('functions/api/operator/practice.js'));
/* THESE THREE ASSERTIONS CHANGED IN 5.0H.5, AND THE REASON MATTERS.

   They previously required practice.js to call recordAcknowledgment() and
   buildCommit(), because 5.0H.4's Practice Mode drove a fake order through a
   real acknowledgment and a real day commit on the operator's behalf. G4
   removed that: a server that performs the steps for you teaches nothing and
   quietly writes rows that look like work. The feature is now a GUIDED
   TUTORIAL that says so, and the ADVANCE action is gone.

   So the contract is no longer "it calls the real services". It is "it does not
   act for you, and it can only delete what it created". Ownership moved from a
   practice_session_id column to the practice_owned_rows table, which is what
   made cross-Operator deletion impossible. tests/backend/tutorial-isolation
   proves the behaviour against a running server; this only pins the shape. */
ok('reset is scoped by what the session created',
  /FROM practice_owned_rows WHERE session_id = \?/.test(practice));
ok('and the global data_mode delete is gone',
  !/DELETE FROM orders WHERE data_mode = 'PRACTICE'/.test(practice));
ok('the server does not perform the steps for you',
  /removed_action: 'ADVANCE'/.test(practice));
ok('and the feature names itself honestly',
  /feature: 'GUIDED_TUTORIAL'/.test(practice));
ok('every practice row is labelled PRACTICE', /'PRACTICE'/.test(practice));

/* ==========================================================================
   6. SOURCE AND DEPLOY AGREE
   ========================================================================== */
/* ==========================================================================
   AN ENDPOINT WITH NO CONTROL IS NOT A WORKFLOW (5.0H.21)

   Three separate cases this pass found where the server had been finished for
   passes and the screen never rendered the thing that reaches it. Each is a
   real job somebody cannot do: credit a driver's $5, chase a part payment,
   record what actually happened to an unpaid delivery.
   ========================================================================== */
console.log('\n== every server action the Operator needs has a control ==');
{
  const op = code(read('operator/operator.js'));

  /* REVIEWS. The server has always accepted {review_match_id, order_id} to
     resolve an ambiguous review and {review_match_id, reject: true} to say it
     is not ours. The screen rendered a read-only table, so a review matching
     two same-named customers sat there forever and the $5 was never credited. */
  ok('an ambiguous review can be matched to a delivery',
    /data-act="review-match"/.test(op) && /review_match_id/.test(op));
  /* THE EXACT FIELD, because the first version of this sent `order_id` and the
     endpoint requires `route_stop_id` — every button returned 400, and a regex
     for "related strings exist" passed anyway. A contract test that does not
     name the field is not testing the contract.

     `tests/backend/review-integrity.test.mjs` exercises the resolution against
     a live server; this is the cheap static half that catches a rename. */
  ok('  and the match names the STOP, which is what the endpoint resolves by',
    /data-stop="' \+ esc\(c\.route_stop_id\)/.test(op) &&
    /route_stop_id: *t\.getAttribute\('data-stop'\)/.test(op));
  ok('  and does NOT send order_id, which the endpoint refuses',
    !/review_match_id: *id, *order_id:/.test(op));
  ok('  and a review that is not ours can be rejected',
    /data-act="review-reject"/.test(op) && /reject: *true/.test(op));
  ok('  with both handled by the action dispatcher',
    /act === 'review-match'/.test(op) && /act === 'review-reject'/.test(op));
  ok('  and the reviews list says when it is capped',
    /truncated_note/.test(op));

  /* MONEY. Recording cash must ask how much: falling back to the full delivery
     value marked a customer reported UNPAID as paid in full, in one click. */
  ok('recording cash asks how much was counted',
    /action === 'CASH_RECEIVED'/.test(op) && /amount_cents = cents/.test(op));
  ok('resolving an unpaid delivery asks what happened',
    /action === 'UNPAID_RESOLVED'/.test(op) &&
    /resolution/.test(op) && /WRITTEN_OFF/.test(op));
  ok('  and will not save until one is chosen',
    /Pick THEY PAID or WRITE IT OFF/.test(op));

  /* A part payment must be listed against the customer who owes it, and every
     actionable line must name the stop its button acts on. */
  ok('part payments are rendered as their own list', /short_paid/.test(op));
  ok('outstanding money with no name on it is called out',
    /outstanding_unattributed_cents/.test(op));

  /* And "Recorded" must not be said when the ledger did not follow. */
  ok('a failed ledger update is shown, not swallowed',
    /ledger_warning/.test(op));
}

/* ==========================================================================
   HARLAN NEVER READS A DATABASE CODE (5.0H.22, Part 5)

   Found by walking every user-visible string. The Problems tab — a primary tab
   — headlined every card with the raw `exceptions.type`, so a person opening it
   read ORDER_CHANGE_AFFECTS_PLAN in bold with the explanation in small text
   underneath. The stop board did the same with flags: a customer could carry a
   pill reading ABSENT_NO_PLACEMENT. And "JE" — junior-equivalents, the internal
   load unit — appeared in seven places, defined in none of them.
   ========================================================================== */
console.log('\n== no internal vocabulary reaches the screen ==');
{
  const op = code(read('operator/operator.js'));

  ok('problem cards are headlined in plain English, not the stored code',
    /plainWords\(PROBLEM_WORDS, p\.type\)/.test(op) && !/esc\(p\.type\)/.test(op));
  ok('  with a translation for each kind a driver can report',
    /UNPAID:/.test(op) && /PAYMENT_MISMATCH:/.test(op) &&
    /ORDER_CHANGE_AFFECTS_PLAN:/.test(op) && /DAMAGE:/.test(op));
  /* THIS RULE USED TO GUARD DEAD CODE (found 5.0H.56 continuation).

     It asserted `plainWords(FLAG_WORDS, f)` and the ABSENT_NO_PLACEMENT
     translation. Both lived only in `paintBoard` — an unreachable painter for
     one of the two cards that said "Loading…" forever — and the server's
     assignment board has never sent stop flags at all. So the rule passed for
     as long as the dead code holding its strings existed, and failed the moment
     that code was deleted, without anything a person can see having changed.

     A rule that guards unreachable code guards nothing. What it was always
     trying to say is the line below: no stored enum reaches the screen. That is
     asserted against what the file actually renders, so deleting a screen can
     no longer break it and adding one cannot escape it. */
  const rendered = op.match(/esc\([A-Za-z_.]+\)/g) || [];
  const rawEnum = rendered.filter((x) =>
    /\.(flag|status|state|type|kind)s?\)$/i.test(x) &&
    !/plainWords|Words\(|Label|Text|Display|_display|words/i.test(x))
    /* `data-*` attributes are how a control carries its own identity back to
       the handler that reads it. They are never seen, so they are not a
       translation problem — the rule is about what a person reads. */
    .filter((x) => !new RegExp('data-[a-z-]+="\'\\s*\\+\\s*' +
      x.replace(/[.()]/g, '\\$&')).test(op));
  /* TWO EXCEPTIONS, EACH STATED BY NAME AND EACH FOR THE SAME REASON.
   *
   *   `esc(rdy.status)` the driver-readiness pill. The server sets that field
   *                     to the literal strings 'READY' and 'NOT READY'. It is
   *                     `rdy` and not `r` on purpose: `esc(r.status)` was being
   *                     written by this screen AND by a revenue pill that
   *                     renders a stored code, so one allow-list entry excused
   *                     both and the rule stopped catching the second.
   *   `esc(dl.state)`   the route-delivery pill. `DELIVERY` in
   *                     delivery-state.mjs is a set of sentences — 'WORKING
   *                     FROM IT', 'ON THEIR PHONE, WAITING', 'DRIVER HAS OLDER
   *                     VERSION' — written that way on purpose, because the
   *                     whole point of that file is that its states are the
   *                     words a person reads.
   *
   * Both are already the sentence. Translating them again would only create a
   * second place for the two to disagree, which is the defect this rule exists
   * to prevent rather than a way of satisfying it.
   *
   * They are named individually rather than pattern-matched away so that the
   * rule keeps its teeth: a new value on either endpoint, or a third field that
   * starts rendering a stored code, still fails here. */
  const allowed = new Set(['esc(rdy.status)', 'esc(dl.state)']);
  const offenders = rawEnum.filter((x) => !allowed.has(x));
  ok('no stored enum is rendered straight to the screen',
    offenders.length === 0, offenders.slice(0, 6));
  ok('  and the translation helper is still the way codes become words',
    /function plainWords\(/.test(op) && /plainWords\(PROBLEM_WORDS/.test(op));
  ok('a driver\'s training state is translated everywhere, not just on three screens',
    !/esc\(drv\.training_status\)/.test(op) && /trainingWords/.test(op));

  /* "JE" is the load unit the optimizer thinks in. Harlan thinks in Juniors. */
  ok('the internal load unit never appears as a bare abbreviation',
    !/' JE\b/.test(op), (op.match(/[^\n]*' JE\b[^\n]*/g) || []).slice(0, 3));

  /* The plan card advertised the vendored solver by name and version. */
  ok('the plan does not name the engine that produced it',
    !/Engine: ' \+ esc\(pl\.engine\)/.test(op));
  /* The limitation is still stated — once, and only when it is true. Six
     restatements of "no road data" was what the 5.0H.48 screenshots found; the
     wording moved, the honesty did not. */
  /* 5.0H.81D: the limitation lives in the review's Details, stated once. */
  ok('  and states the real limitation when road data is missing',
    /Road data was not available/.test(op) &&
    /Read the stop order before sending/.test(op));
  /* The count that matters: the 5.0H.48 screenshots said this six times on one
     screen. Matched on the phrase that survives the source's line breaks. */
  ok('  said exactly once, not six times',
    (op.match(/Road data was not available/g) || []).length === 1,
    (op.match(/Road data was not available/g) || []).length);
  ok('  and gated on the plan actually being degraded',
    /var degraded = String\(pl\.travel_basis/.test(op));
  ok('a road-aware plan says its stop order uses real driving times',
    /Stop order uses real driving times/.test(op));

  /* A money card carried an internal versioning artifact. */
  ok('a money line does not carry a standards revision number',
    !/standards rev '/.test(op));

  /* Part 11: A DISABLED CONTROL MUST SAY WHAT IT IS WAITING FOR.

     The original spelling of this rule looked for "PICK AN ORDER ABOVE FIRST",
     the label on a greyed-out assign button in a screen that selected an order
     in one region and assigned it in another. That screen is gone: assignment
     is now two taps that start ON the customer — ASSIGN DRIVER opens the
     picker — so there is no disabled control left to explain, and the phrase
     survived only inside the dead painter that used to draw it.

     The intent survives the screen, so it is asserted against the screen that
     exists: the control is always live and says which of the two things it
     does, and a customer who cannot be assigned carries the reason and the
     repair in words beside them rather than a button that does nothing. */
  /* 5.0H.81D: moving a delivery to another driver is one control, offered
     only when somebody else has said yes — never a button with nobody to pick. */
  ok('the assign control is offered only when there is another driver to give it to',
    /others\.length[\s\S]{0,220}ANOTHER DRIVER/.test(op) &&
    /x\.eligible !== false && !x\.needs_truck_choice/.test(op));
  ok('  and a delivery nobody can take carries the reason and the repair, not a dead button',
    /' has no driver'/.test(op) && /var why = \(u\.reasons \|\| \[\]\)\[0\]/.test(op) &&
    /act: 'order-edit', id: u\.order_id/.test(op));
}

/* ==========================================================================
   NO NAKED COUNTS, AND NO TWO BUTTONS WITH ONE VERB (5.0H.24, Parts 11 & 12)
   ========================================================================== */
console.log('\n== counts name their customers, controls name their effect ==');
{
  const op = code(read('operator/operator.js'));

  /* 5.0H.81D: every delivery the plan cannot place is its own attention item,
     named, with why and one action. WHAT IT IS WORTH moved to MONEY with the
     rest of the day's money (decision: money is back office, not planning). */
  ok('the day names every order that has no driver',
    /m\.unassigned\.slice\(\)\.sort\([\s\S]{0,160}\.forEach/.test(op) && /u\.customer_name \|\| 'A delivery'/.test(op));
  ok('  saying why each one is stuck, in the plan\'s own reasons, biggest first',
    /var why = \(u\.reasons \|\| \[\]\)\[0\]/.test(op) && /Number\(b\.revenue_cents\)/.test(op));
  ok('  and the day\'s money is on MONEY, not on the planning workspace',
    (() => { /* 5.0H.81D audit: a renamed function made slice(-1) read the wrong text and pass; a missing anchor fails. */
             if ([op.indexOf('function renderRoutes()'), op.indexOf('function dayModel()'), op.indexOf('function renderMoney()')].some((i) => i === -1)) return false;
             const r = op.slice(op.indexOf('function renderRoutes()'), op.indexOf('function dayModel()'));
             const m = op.slice(op.indexOf('function renderMoney()'), op.indexOf('function renderMoney()') + 3200);
             return !/dayMoneyCard|moneyCard/.test(r) && /id="dayMoneyCard"/.test(m) && /loadDayEconomics\(\)/.test(m); })());
  ok('  and offering the fix on the spot when the blocker is a truck',
    /truck && b\.driver_id \? 'fix-truck'/.test(op));

  /* Two big primary buttons both saying "suggest", where only one changed
     anything. The prominent one was the one that did nothing to the day. */
  ok('the control that only previews is not called SUGGEST PLAN',
    !/SUGGEST PLAN FOR THIS DAY/.test(op));
  /* 5.0H.81D: the two "suggest" buttons are gone altogether. HSF's plan is
     read, not requested: one GET of the one plan, which is also what approval
     commits. There is no draft stage for Lyle to trigger. */
  ok('  and there is no longer a second "suggest" control that fills a draft',
    !/data-act="suggest-plan"/.test(op) && !/data-act="suggest-assignments"/.test(op));
  ok('the plan on screen is the one plan the server approves',
    /api\('\/operator\/plan\?date=' \+ encodeURIComponent\(forDate\)\)/.test(op));
}

/* ======================================================================
   SATURDAY IS OVER CAPACITY — the words, and where they can appear (5.0H.45)
   ====================================================================== */
console.log('\n== the capacity decision speaks English ==');
{
  const op = read('operator/operator.js');

  ok('the over-capacity card exists', /function overCapacityHtml/.test(op));
  ok('and renders nothing at all when the day fits',
    /if \(!rec \|\| !rec\.over_capacity\) return '';/.test(op));

  /* Extract just the card so the vocabulary rule is tested against what a
     person actually reads, not against the whole file. */
  const start = op.indexOf('function overCapacityHtml');
  const card = op.slice(start, op.indexOf('\n  function ', start + 10));
  ok('  and it was found', card.length > 200, card.length);

  for (const banned of ['penalty', 'objective', 'coefficient', 'oracle',
                        'branch-and-bound', 'solver', 'heuristic']) {
    ok('  the card never says "' + banned + '"',
      !new RegExp(banned, 'i').test(card));
  }
  /* "score" appears in no user-facing string; checked separately because the
     word is common enough to hide in a variable name. */
  ok('  and never shows a numeric score',
    !/score/i.test(card), 'score');

  ok('it says how many deliveries can be made', /headline/.test(card));
  ok('it gives a reason', /Why:/.test(card));
  ok('it names the customers rather than order ids', /nameOf\(/.test(card));
  ok('it offers moving them to another day',
    /MOVE TO NEXT DELIVERY DAY/.test(card));
  ok('and states outright that nothing is cancelled or sent',
    /Nothing is cancelled and nobody is told anything/.test(card));

  ok('a close call is offered as a choice, not decided silently',
    /close_call/.test(card) && /the other option/i.test(card));

  /* THE ECONOMIC LANGUAGE (5.0H.46). What HSF can actually measure is revenue
     less driver pay. Calling that profit would overstate it by every cost
     nobody has captured — wood, fuel, saws, the truck. */
  const effect = op.slice(op.indexOf('function effectHtml'),
                          op.indexOf('\n  function ', op.indexOf('function effectHtml') + 10));
  ok('the effect line was found', effect.length > 200, effect.length);
  ok('  and never says profit', !/profit/i.test(effect), effect.slice(0, 120));
  ok('  it talks about driver pay and paid hours',
    /driver pay/.test(effect) && /paid hours/.test(effect));
  ok('  and compares against a real alternative rather than an absolute',
    /next best option/.test(effect));

  /* The action never sends the customer anything. */
  const act = op.slice(op.indexOf('function deferCustomers'),
                       op.indexOf('function afterDefer'));
  ok('moving a customer does not message them',
    !/sendDayBefore|\/operator\/comms/.test(act), act.slice(0, 200));
  ok('and it asks before breaking a promise',
    /needs_confirmation/.test(act));
}

/* ======================================================================
   DEMAND & SUPPLY — an owner screen that refuses to guess (5.0H.47)
   ====================================================================== */
console.log('\n== the demand screen says only what HSF knows ==');
{
  const op = read('operator/operator.js');
  const start = op.indexOf('function loadDemand');
  const screen = op.slice(start, op.indexOf('\n  function ', start + 10));
  ok('the demand screen exists', screen.length > 400, screen.length);

  ok('it lives behind MORE, not on TODAY',
    /{ id: 'demand',/.test(op) && !/demand/i.test(
      op.slice(op.indexOf('function saturdayStageHtml'),
               op.indexOf('function liveProgressHtml'))));

  ok('it says how much wood is going out', /already promised/i.test(screen));
  ok('  in cords', /stacked cords/.test(screen));
  ok('  and carries the owner’s buying instruction', /d\.wood\.buying/.test(screen));

  /* THE REFUSALS, on the screen and not only in the API. */
  ok('it says the number is wood going OUT, not wood to buy',
    /not wood to buy/i.test(screen), screen.slice(0, 200));
  ok('  and that HSF does not count the barn',
    /does not count what is already in the barn/i.test(screen));
  ok('it never tells the owner how many cords to buy',
    !/buy \d|cords needed|reorder/i.test(screen));
  ok('it never names a new price',
    !/raise .* to \$|\$\d+ instead/i.test(screen));
  ok('and it says the app never changes a price on its own',
    /never changes them, and never changes a price on/i.test(screen));

  ok('moved customers are not called lost',
    !/lost revenue|revenue lost/i.test(screen));
  ok('and nothing on it is called profit', !/profit/i.test(screen));
}

/* The same rule, on the SERVER side. The Operator screen was clean and a
   server-generated driver reason still said "larger truck (2.1 JE)" — found by
   looking at the actual screen rather than at the file that was being guarded. */
console.log('\n== and the server never says JE either ==');
{
  for (const f of ['functions/_lib/recommend.mjs',
                   'functions/_lib/optimizer/adapter.mjs',
                   'functions/api/operator/plan.js']) {
    const src = read(f);
    /* Only text destined for a person: a single-line quoted string with " JE"
       as a bare unit. Comments explaining the model are not the concern, and an
       apostrophe inside prose must not let a match run across paragraphs — so
       the string may not contain a newline. */
    const leaks = (src.match(/'[^'\n]*\d\s*JE[)\s][^'\n]*'/g) || [])
      .filter((x) => !/Junior-equivalent/i.test(x));
    ok(f + ' shows Juniors, not the internal unit', leaks.length === 0, leaks);
  }
}

console.log('\n== what was fixed is what ships ==');
/* Compared by length and content, but REPORTED as a verdict — printing two
   copies of a 100KB file on failure buries the one line that matters. */
for (const f of ['operator.js', 'operator.css', 'index.html', 'manifest.webmanifest']) {
  const a = read('operator/' + f), b = read('deploy/operator/' + f);
  ok(f + ' is identical in deploy/', a === b,
    a === b ? undefined : { source_bytes: a.length, deployed_bytes: b.length });
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
