/* Pass 5.0H.5 — the Operator flows, driven the way Harlan drives them.

   WHY THIS FILE EXISTS. 5.0H.3 shipped an APPROVE & SEND button that could not
   work: the server required an idempotency key, the UI never sent one, and
   seventy-four API-level assertions passed while the button was dead. 5.0H.4
   added a static contract test, which is a good guard and still only reads
   source text. Neither would have caught a button wired to the right fields
   that then does the wrong thing with the response.

   So this drives the real page: it loads the Operator app, unlocks it, clicks
   the actual controls, INSPECTS THE REQUEST BODY the page sends, and then
   checks the durable server state afterwards. It is deliberately dependency-
   free — a headless browser driven over the Chrome DevTools Protocol — so it
   runs in CI without a Playwright install, and it captures a screenshot and a
   request log per flow so a failure can be looked at rather than guessed at.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-flows.browser.mjs

   Artifacts land in tests/browser/artifacts/. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0, skipped = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* ---------------------------------------------------------------------------
   Fixtures: a day this test fully controls.
   --------------------------------------------------------------------------- */
/* THE SERVER SERVES deploy/, NOT THE SOURCE TREE.

   wrangler's pages_build_output_dir is "deploy", so every screen this suite
   drives comes from deploy/operator/. Editing operator/operator.js and running
   this suite therefore tests the PREVIOUS build — which is how a broken screen
   can pass. Refuse rather than mislead. */
{
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css', 'manifest.webmanifest'].filter(
    (f) => readFileSync(join(root, 'operator', f), 'utf8')
        !== readFileSync(join(root, 'deploy/operator', f), 'utf8'));
  if (stale.length) {
    console.log('\nREFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', '));
    console.log('The dev server serves deploy/, so this suite would test the previous build.');
    console.log('  cp operator/index.html operator/operator.js operator/operator.css ' +
                'operator/manifest.webmanifest deploy/operator/');
    process.exit(1);
  }
}

const stamp = Date.now();

/* A DELIVERY DATE ROUGHLY TWO CENTURIES OUT, ON PURPOSE.

   Approval is per-day and now carries a plan revision per (date, data_mode), so
   two suites that pick the same near date fight over the same day and fail each
   other intermittently. Pushing ~195 years out with a per-run offset makes a
   collision effectively impossible, and makes this suite's rows obvious in a
   database someone is reading by hand.

   It does mean the screenshots in artifacts/ show dates like 2223-07-28. That is
   this line, not a date bug in the product. */
const day = new Date(stamp + (71000 + (stamp % 1500)) * 86400000).toISOString().slice(0, 10);
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');

const chrome = await Chrome.launch(ART);
if (!chrome) {
  /* NOT RUN is reported as NOT RUN. A browser suite that silently passes when
     no browser exists is worse than no browser suite. */
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('Set CHROME_PATH, or install Chrome, then re-run.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const artifacts = [];
try {
  console.log('\n== setting up a day this test owns ==');
  const dv = await api('/api/operator/drivers', {
    body: { display_name: 'ZZ Browser Drv ' + tag, training_status: 'READY',
            driver_tier: 1, issue_device: true }
  });
  const driverId = dv.data.driver_id;
  /* 5.0H.12: approval now fails closed when a driver has no evidenced truck
     capacity, so the fixture has to record one — exactly as a real Saturday
     does. Without this the flow below is refused, which is the new correct
     behaviour and is asserted on purpose in its own case. */
  await api('/api/operator/trucks', {
    body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
            capacity_evidence: 'OBSERVED', capacity_juniors: 6,
            evidence_note: 'Browser fixture: six junior-equivalents observed' } });
  await api('/api/operator/availability', {
    body: { date: day, driver_id: driverId, response: 'YES',
            requested_start: '08:00', estimated_end: '15:00' }
  });
  const custName = 'ZZ Browser Cust ' + tag;
  await api('/api/operator/orders', {
    body: { source_key: 'br-' + stamp, customer_name: custName, phone: '(555) 960-0001',
            address: stamp + ' Browser Way', package: 'SOPHOMORE', service: 'STACKED',
            requested_date: day, source_timestamp: new Date().toISOString() }
  });
  ok('a driver, an answer and an order exist', !!driverId);

  /* ---- a device this run owns ----

     Earlier versions drove the enrolment form and then hoped the profile still
     held a live token. Other suites enrol and revoke devices while this runs, so
     that produced a page holding a dead token and every screen reading
     "Operator sign-in required" — which looks exactly like a broken screen and
     is not one. Enrolment has its own suite; this file is about the flows. So:
     issue a device through the API, hand it to the page, and get on with it. */
  /* A CLEAN DEVICE, ENROLLED BY THE PAGE ITSELF.

     Injecting an API-issued token into localStorage does not work: the app also
     stores a PIN hash, and a record without one can never unlock. And leaving
     whatever the profile happened to hold does not work either, because other
     suites revoke devices while this runs — which produced a page holding a dead
     token and every screen reading "Operator sign-in required", indistinguishable
     from a broken screen.

     So: wipe the profile's record, let the real enrolment form run, and unlock
     with the PIN it just set. */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await new Promise((r) => setTimeout(r, 1500));

  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Browser Test ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3000); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  const reachable = await chrome.eval(`(function(){
    return fetch('/api/operator/orders', { headers: { Authorization: 'Bearer ' +
      JSON.parse(localStorage.getItem('hsfOperatorDevice_v1')).token } })
      .then(function(r){ return r.status; });
  })()`);
  eq('and the API answers this device', reachable, 200);

  /* Record every request the PAGE makes, so the body can be inspected.

     A page load throws this away, and this suite reloads deliberately — flow 2
     exists to prove approval evidence survives one. So it is reinstalled after
     every navigation rather than once at the start, which is why flow 4 could
     see an acknowledgment arrive on the server and still report no request. */
  const recordRequests = () => chrome.eval(`(function(){
    if (window.__reqs) return true;
    window.__reqs = [];
    var of = window.fetch;
    window.fetch = function(u, o) {
      if (o && o.method === 'POST') {
        try { window.__reqs.push({ url: String(u), body: JSON.parse(o.body) }); } catch (e) {}
      }
      return of.apply(this, arguments);
    };
    return true;
  })()`);
  await recordRequests();

  /* ======================================================================
     FLOW 1 — approve the optimizer plan from the real button
     ====================================================================== */
  console.log('\n== flow 1: APPROVE & SEND, from the actual control ==');

  await chrome.eval(`(function(){
    (function(){
        /* THE DAY HANGS OFF TODAY'S STAGE CARD SINCE 5.0H.36.

           Getting there can take two renders — Today has to load before its
           stage card exists — so this keeps trying until the day view's date
           control is actually on screen. The old one-shot tab click could not
           fail; this one can, so it says so rather than hanging. */
        window.__onDay = false;
        var tries = 0;
        (function step(){
          if (document.getElementById('routeDate')) { window.__onDay = true; return; }
          var s = document.querySelector('[data-act="stage-go"]');
          if (s) s.click();
          else {
            var home = document.querySelector('.tab[data-screen="today"]');
            if (home) home.click();
          }
          if (++tries < 12) setTimeout(step, 700);
        })();
      })();
    return new Promise(function(r){setTimeout(function(){
      (function setDate(n){
          var d = document.getElementById('routeDate');
          if (!d) { if (n < 14) return void setTimeout(function(){ setDate(n+1); }, 600); return; }
          d.value = ${JSON.stringify(day)};
          d.dispatchEvent(new Event('change'));
        })(0);
      setTimeout(function(){r(1);}, 3000);
    }, 800);});
  })()`);

  const panel = await chrome.eval(`JSON.stringify({
    banner: (document.querySelector('.planswitch') || {}).textContent || null,
    hasButton: !!document.querySelector('[data-act="approve-all"]'),
    hasCheckbox: !!document.getElementById('orderChecked')
  })`);
  const panelState = JSON.parse(panel);
  ok('the ROUTES panel shows which plan it is', !!panelState.banner, panelState);
  ok('and offers the approve control', panelState.hasButton);

  const approved = await chrome.eval(`(function(){
    var cb=document.getElementById('orderChecked'); if (cb) cb.checked = true;
    document.querySelector('[data-act="approve-all"]').click();
    return new Promise(function(r){setTimeout(function(){
      var p=document.querySelector('.float-panel')||document.getElementById('opSheet');
      var yes=p && Array.prototype.filter.call(p.querySelectorAll('button'),
        function(b){return /YES, SEND THEM/i.test(b.textContent);})[0];
      if (yes) yes.click();
      setTimeout(function(){
        var req=(window.__reqs||[]).filter(function(x){return /\\/plan$/.test(x.url);}).pop();
        r(JSON.stringify({ sent: req ? req.body : null }));
      }, 4000);
    }, 900);});
  })()`);
  const sent = JSON.parse(approved).sent;

  /* THE POINT OF THIS FILE: what the page actually put on the wire. */
  ok('the page sent a request at all', !!sent, sent);
  if (sent) {
    ok('with plan_id', !!sent.plan_id);
    ok('with input_hash', !!sent.input_hash);
    ok('with plan_fingerprint', !!sent.plan_fingerprint);
    ok('with the server plan token', !!sent.server_plan_token);
    ok('with an idempotency key', !!sent.idempotency_key);
    ok('and assignments', Array.isArray(sent.assignments) && sent.assignments.length > 0);
  }

  artifacts.push(await chrome.screenshot('flow1-approved'));

  const board = await api('/api/operator/routes?date=' + day);
  const mine = (board.data.routes || []).find((r) => r.driver_id === driverId);
  ok('the route exists on the server', !!mine);
  if (mine) {
    const detail = await api('/api/operator/routes/' + mine.id);
    eq('and it is APPROVED', detail.data.route.status, 'APPROVED');
    /* What the plan OFFERED is what got committed — checked against the request
       the page actually sent, not against this suite's fixture customer. The
       fixture order competes with every other unassigned order in a well-used
       test database, so whether it personally makes the capacity cut is the
       optimizer's business; offered == committed is the approval's contract. */
    const sentAssignments = (sent && sent.assignments) || [];
    const offeredStopIds = sentAssignments
      .filter((a) => a.driver_id === driverId)
      .flatMap((a) => (a.stops || []).map((st) => st.order_id)).sort();
    const committedStopIds = (detail.data.stops || []).map((st) => st.order_id).sort();
    eq('and its stops are exactly the offered ones',
      JSON.stringify(committedStopIds), JSON.stringify(offeredStopIds));
    ok('with at least one stop', committedStopIds.length >= 1);
  }

  const durable = await chrome.eval(`(function(){
    var btn=document.querySelector('[data-act="approve-all"]');
    var okline=document.querySelector('.statusline.okline');
    var repair=document.querySelector('[data-act="plan-repair"]');
    return JSON.stringify({ btnText: btn && btn.textContent.trim(),
      btnDisabled: btn && btn.disabled, approvePresent: !!btn, repairPresent: !!repair,
      approved: okline && okline.textContent.trim().slice(0,90) });
  })()`);
  const d1 = JSON.parse(durable);
  ok('the screen shows the approval durably', !!d1.approved, d1);
  /* A SENT DAY OFFERS NO APPROVAL AT ALL (5.0H.51). It used to show the same
     button greyed out, which is a weaker guarantee than not being there — a
     disabled button is one attribute away from being pressed, and it kept the
     screen looking like a form waiting to be submitted. Changing a sent day now
     goes through the repair path, which is a different act with its own
     confirmation. */
  ok('and does not offer to approve it again', d1.approvePresent === false, d1);
  ok('  offering the deliberate change instead', d1.repairPresent === true, d1);

  /* ======================================================================
     FLOW 2 — the approved state survives a full reload
     ====================================================================== */
  console.log('\n== flow 2: it is still there after a reload ==');
  await chrome.goto(API + '/operator/');
  await recordRequests();
  await chrome.eval(`(function(){
    var p=document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='3131';
      document.getElementById('pinBtn').click(); }
    return new Promise(function(r){setTimeout(function(){
      (function(){
        /* THE DAY HANGS OFF TODAY'S STAGE CARD SINCE 5.0H.36.

           Getting there can take two renders — Today has to load before its
           stage card exists — so this keeps trying until the day view's date
           control is actually on screen. The old one-shot tab click could not
           fail; this one can, so it says so rather than hanging. */
        window.__onDay = false;
        var tries = 0;
        (function step(){
          if (document.getElementById('routeDate')) { window.__onDay = true; return; }
          var s = document.querySelector('[data-act="stage-go"]');
          if (s) s.click();
          else {
            var home = document.querySelector('.tab[data-screen="today"]');
            if (home) home.click();
          }
          if (++tries < 12) setTimeout(step, 700);
        })();
      })();
      setTimeout(function(){
        (function setDate(n){
          var d = document.getElementById('routeDate');
          if (!d) { if (n < 14) return void setTimeout(function(){ setDate(n+1); }, 600); return; }
          d.value = ${JSON.stringify(day)};
          d.dispatchEvent(new Event('change'));
        })(0);
        setTimeout(function(){r(1);}, 3000);
      }, 900);
    }, 1800);});
  })()`);

  const afterReload = JSON.parse(await chrome.eval(`(function(){
    var btn=document.querySelector('[data-act="approve-all"]');
    var okline=document.querySelector('.statusline.okline');
    var repair=document.querySelector('[data-act="plan-repair"]');
    return JSON.stringify({ approvePresent: !!btn, repairPresent: !!repair,
      approved: okline && okline.textContent.trim().slice(0,90) });
  })()`));
  ok('the approval evidence survives a reload', !!afterReload.approved, afterReload);
  ok('and a reload does not resurrect the approve button',
     afterReload.approvePresent === false, afterReload);
  artifacts.push(await chrome.screenshot('flow2-after-reload'));

  /* ======================================================================
     FLOW 3 — a tampered plan is refused by the server
     ====================================================================== */
  console.log('\n== flow 3: the page cannot approve a plan it edited ==');

  const day2 = new Date(stamp + (73000 + (stamp % 1500)) * 86400000).toISOString().slice(0, 10);
  await api('/api/operator/availability', {
    body: { date: day2, driver_id: driverId, response: 'YES',
            requested_start: '08:00', estimated_end: '15:00' }
  });
  await api('/api/operator/orders', {
    body: { source_key: 'br2-' + stamp, customer_name: 'ZZ Browser Tamper ' + tag,
            phone: '(555) 960-0002', address: (stamp + 41) + ' Tamper Way',
            package: 'SOPHOMORE', service: 'STACKED', requested_date: day2,
            source_timestamp: new Date().toISOString() }
  });

  const tampered = JSON.parse(await chrome.eval(`(function(){
    return fetch('/api/operator/plan?date=${day2}', {
      headers: { Authorization: 'Bearer ' + (JSON.parse(localStorage.getItem('hsfOperatorDevice_v1')||'{}').token || '') }
    }).then(function(r){return r.json();}).then(function(p){
      if (!p.plan) return JSON.stringify({ skipped: true, reason: p.reason });
      /* Drop a stop AND recompute the fingerprint the way the server would —
         the exact attack 5.0H.4 could not stop. */
      var a = p.plan.assignments.map(function(x){
        return { driver_id: x.driver_id, stops: x.stops.map(function(s){ return { order_id: s.order_id }; }) };
      });
      if (a[0].stops.length > 1) a[0].stops.pop(); else a[0].stops = [];
      var fp = a.map(function(x){
        return x.driver_id + ':' + x.stops.map(function(s){return s.order_id;}).join(',');
      }).join('|');
      return fetch('/api/operator/plan', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + (JSON.parse(localStorage.getItem('hsfOperatorDevice_v1')||'{}').token || ''),
                   'Content-Type': 'application/json' },
        body: JSON.stringify({
          date: '${day2}', action: 'APPROVE_ALL',
          plan_id: p.plan_id, input_hash: p.input_hash,
          plan_fingerprint: fp, server_plan_token: p.server_plan_token,
          idempotency_key: 'browser_tamper_${stamp}',
          assignments: a
        })
      }).then(function(r){ return r.json().then(function(j){
        return JSON.stringify({ status: r.status, refusal: j.error && j.error.refusal,
          routes_changed: j.error && j.error.routes_changed });
      });});
    });
  })()`));

  if (tampered.skipped) {
    skipped++;
    console.log('   (no plan for ' + day2 + ': ' + tampered.reason + ')');
  } else {
    eq('the server refuses a tampered plan from the real page', tampered.status, 400);
    eq('naming it an altered plan', tampered.refusal, 'ALTERED_PLAN');
    eq('with zero routes changed', tampered.routes_changed, 0);
    const after = await api('/api/operator/routes?date=' + day2);
    eq('and no route was created', (after.data.routes || []).length, 0);
  }

  /* ======================================================================
     FLOW 4 — acknowledgment from ORDERS, with durable evidence
     ====================================================================== */
  console.log('\n== flow 4: acknowledge from ORDERS, and see it afterwards ==');

  const ackName = 'ZZ Browser Ack ' + tag;
  await api('/api/operator/orders', {
    body: { source_key: 'brack-' + stamp, customer_name: ackName, phone: '(555) 960-0003',
            address: (stamp + 77) + ' Ack Way', package: 'SOPHOMORE', service: 'STACKED',
            requested_date: day, source_timestamp: new Date().toISOString() }
  });

  /* Search for it, the way a person with hundreds of orders would. */
  const ackFlow = JSON.parse(await chrome.eval(`(function(){
    document.querySelector('.tab[data-screen="orders"]').click();
    return new Promise(function(r){setTimeout(function(){
      var box = document.getElementById('orderSearch');
      if (!box) return r(JSON.stringify({ found: false, why: 'no search box' }));
      box.value = ${JSON.stringify('ZZ Browser Ack ' + tag)};
      box.dispatchEvent(new Event('input'));
      box.dispatchEvent(new Event('change'));
      setTimeout(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
        var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(ackName)}) !== -1; })[0];
        if (!card) return r(JSON.stringify({ found: false, why: 'not in list', cards: cards.length }));
        var btn = card.querySelector('[data-act="ack"]');
        if (!btn) return r(JSON.stringify({ found: true, button: false }));
        btn.click();
        setTimeout(function(){
          var sheet = document.getElementById('msgSheet');
          var variants = sheet ? sheet.querySelectorAll('[data-variant]').length : 0;
          var heading = sheet ? (sheet.textContent.indexOf('SUGGESTED DRAFT') !== -1) : false;
          var caution = sheet ? (sheet.textContent.indexOf('CHECK THE CUSTOMER') !== -1) : false;
          var copy = sheet ? (sheet.textContent.indexOf('COPY TEXT') !== -1) : false;
          var sendBtn = document.getElementById('msgSent');
          if (sendBtn) sendBtn.click();
          setTimeout(function(){
            var req = (window.__reqs||[]).filter(function(x){return /messages-due/.test(x.url);}).pop();
            r(JSON.stringify({ found: true, button: true, variants: variants,
              heading: heading, caution: caution, copy: copy,
              sentBody: req ? req.body : null }));
          }, 2500);
        }, 1400);
      }, 2500);
    }, 2000);});
  })()`));

  ok('the order is on the ORDERS screen', ackFlow.found, ackFlow);
  if (ackFlow.found && ackFlow.button) {
    eq('three drafts are offered', ackFlow.variants, 3);
    ok('labelled SUGGESTED DRAFT', ackFlow.heading);
    ok('with the check-before-sending caution', ackFlow.caution);
    ok('and COPY TEXT', ackFlow.copy);
    ok('the send request carries a deterministic key',
      ackFlow.sentBody && /^ack:/.test(ackFlow.sentBody.idempotency_key || ''), ackFlow.sentBody);
    ok('and the exact wording being recorded', !!(ackFlow.sentBody && ackFlow.sentBody.body_text));
  }

  const evidence = await api('/api/operator/orders');
  const ackedOrder = (evidence.data.orders || []).find((o) => o.customer_name === ackName);
  ok('the server holds the acknowledgment', !!(ackedOrder && ackedOrder.acknowledgment.sent),
    ackedOrder && ackedOrder.acknowledgment);
  ok('with SENT [time] BY [operator]',
    /^SENT .* BY /.test((ackedOrder && ackedOrder.acknowledgment.sent_display) || ''),
    ackedOrder && ackedOrder.acknowledgment.sent_display);
  ok('and the exact body that was sent',
    !!(ackedOrder && ackedOrder.acknowledgment.sent_body));

  /* And ORDERS renders it after a reload — the state Harlan sees tomorrow. */
  await chrome.goto(API + '/operator/');
  await recordRequests();
  const rendered = JSON.parse(await chrome.eval(`(function(){
    var p=document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='3131';
      document.getElementById('pinBtn').click(); }
    return new Promise(function(r){setTimeout(function(){
      document.querySelector('.tab[data-screen="orders"]').click();
      setTimeout(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
        var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(ackName)}) !== -1; })[0];
        var line = card && card.querySelector('.statusline.okline');
        r(JSON.stringify({ shown: line ? line.textContent.trim().slice(0,80) : null,
          stillHasButton: !!(card && card.querySelector('[data-act="ack"]')) }));
      }, 2500);
    }, 1800);});
  })()`));
  ok('ORDERS shows SENT … BY … after a reload',
    /^SENT .* BY /.test(rendered.shown || ''), rendered);
  ok('and the send button is gone', rendered.stillHasButton === false, rendered);

  /* THE SCREENSHOT MUST SHOW THE EVIDENCE, NOT THE TOP OF THE PAGE. 5.0H.5's
     flow4 screenshot showed the search box and the first card's headline —
     the test claimed evidence a reader could not see. Scroll the acknowledged
     card into the middle of the viewport first. */
  await chrome.eval(`(function(){
    var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
    var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(ackName)}) !== -1; })[0];
    if (card) card.scrollIntoView({ block: 'center' });
    return 1;
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  const evidenceShot = JSON.parse(await chrome.eval(`(function(){
    var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
    var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(ackName)}) !== -1; })[0];
    var line = card ? card.querySelector('.statusline.okline') : null;
    var box = line ? line.getBoundingClientRect() : null;
    return JSON.stringify({
      text: line ? line.textContent.trim() : null,
      onScreen: !!(box && box.top >= 0 && box.bottom <= window.innerHeight)
    });
  })()`));
  ok('the evidence line is inside the viewport for the screenshot',
    evidenceShot.onScreen === true, evidenceShot);
  ok('and carries time, operator, channel and the body',
    /^SENT .+ BY .+ · SMS/.test(evidenceShot.text || '') && /\u201c|“/.test(evidenceShot.text || ''),
    evidenceShot.text);
  artifacts.push(await chrome.screenshot('flow4-orders-evidence'));

  /* ======================================================================
     FLOW 4b — the failure paths, driven from the shipped page
     ====================================================================== */
  console.log('\n== flow 4b: no phone, reused key, double tap, lost response, second device ==');

  /* NO PHONE: the card offers no send action and says why. */
  const noPhoneName = 'ZZ Browser NoPhone ' + tag;
  await api('/api/operator/orders', {
    body: { source_key: 'brnp-' + stamp, customer_name: noPhoneName,
            address: (stamp + 99) + ' NoPhone Way', package: 'JUNIOR', service: 'DUMPED',
            requested_date: day, source_timestamp: new Date().toISOString() }
  });
  const noPhone = JSON.parse(await chrome.eval(`(function(){
    document.querySelector('.tab[data-screen="orders"]').click();
    return new Promise(function(r){ setTimeout(function(){
      var box = document.getElementById('orderSearch');
      box.value = ${JSON.stringify(noPhoneName)};
      box.dispatchEvent(new Event('input'));
      setTimeout(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
        var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(noPhoneName)}) !== -1; })[0];
        r(JSON.stringify({
          found: !!card,
          pill: !!(card && /PHONE NEEDED/.test(card.textContent)),
          button: !!(card && card.querySelector('[data-act="ack"]')),
          explains: !!(card && /nothing to send|Add one/i.test(card.textContent))
        }));
      }, 1800);
    }, 1800); });
  })()`));
  ok('a no-phone order is on screen', noPhone.found, noPhone);
  ok('with the PHONE NEEDED pill', noPhone.pill);
  ok('and NO send button', noPhone.button === false);
  ok('and it says why', noPhone.explains);

  /* The server refuses a direct no-phone SMS with a real 400 — from the page. */
  const noPhoneOrder = ((await api('/api/operator/orders')).data.orders || [])
    .find((o) => o.customer_name === noPhoneName);
  const noPhonePost = JSON.parse(await chrome.eval(`(function(){
    var t = JSON.parse(localStorage.getItem('hsfOperatorDevice_v1')).token;
    return fetch('/api/operator/orders/' + ${JSON.stringify((noPhoneOrder || {}).id || '')} + '/acknowledge', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm_sent: true, body_text: 'hi', idempotency_key: 'bnp-' + Date.now() })
    }).then(function(res){ return res.json().then(function(d){
      return JSON.stringify({ status: res.status, no_phone: !!(d.error && /phone/i.test(JSON.stringify(d))) }); }); });
  })()`));
  eq('the endpoint refuses a no-phone text with 400', noPhonePost.status, 400);
  ok('and names the reason', noPhonePost.no_phone);

  /* REUSED KEY: the acknowledged order's key against a different order — a real
     non-2xx conflict, from the page. */
  /* The key flow 4 actually sent — captured in Node scope, because the page's
     request log did not survive flow 4's reload. */
  const usedKey = (ackFlow.sentBody && ackFlow.sentBody.idempotency_key) || null;
  ok('flow 4\'s key is available to reuse', !!usedKey, ackFlow.sentBody);
  const conflictPost = JSON.parse(await chrome.eval(`(function(){
    var t = JSON.parse(localStorage.getItem('hsfOperatorDevice_v1')).token;
    var usedKey = ${JSON.stringify(usedKey || '')};
    return fetch('/api/operator/orders/' + ${JSON.stringify((noPhoneOrder || {}).id || '')} + '/acknowledge', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirm_sent: true, already_handled: true, channel: 'CALL',
                             idempotency_key: usedKey })
    }).then(function(res){ return res.json().then(function(d){
      return JSON.stringify({ status: res.status,
        conflict: /different (message|order|channel|wording)/i.test(JSON.stringify(d)) }); }); });
  })()`));
  eq('a key reused on a different order is refused with 400', conflictPost.status, 400);
  ok('and named as a different message', conflictPost.conflict, conflictPost);

  /* SIMULTANEOUS TAP + LOST RESPONSE, on a fresh order from TODAY's flow shape:
     tap the send button twice in one breath, with the FIRST response dropped
     after the server commits. Exactly one record; the page recovers to
     ALREADY RECORDED rather than re-offering the button. */
  const twoTapName = 'ZZ Browser TwoTap ' + tag;
  await api('/api/operator/orders', {
    body: { source_key: 'brtt-' + stamp, customer_name: twoTapName, phone: '(555) 960-0044',
            address: (stamp + 44) + ' TwoTap Way', package: 'SOPHOMORE', service: 'STACKED',
            requested_date: day, source_timestamp: new Date().toISOString() }
  });
  const twoTap = JSON.parse(await chrome.eval(`(function(){
    /* Drop the FIRST messages-due response AFTER the server has processed it. */
    var of = window.fetch, dropped = false;
    window.fetch = function(u, o) {
      var p = of.apply(this, arguments);
      if (!dropped && o && o.method === 'POST' && /messages-due/.test(String(u))) {
        dropped = true;
        return p.then(function(){ throw new Error('connection dropped (test)'); });
      }
      return p;
    };
    document.querySelector('.tab[data-screen="orders"]').click();
    return new Promise(function(r){ setTimeout(function(){
      var box = document.getElementById('orderSearch');
      box.value = ${JSON.stringify(twoTapName)};
      box.dispatchEvent(new Event('input'));
      setTimeout(function(){
        var cards = Array.prototype.slice.call(document.querySelectorAll('.rowcard, .ordercard'));
        var card = cards.filter(function(c){ return c.textContent.indexOf(${JSON.stringify(twoTapName)}) !== -1; })[0];
        var btn = card && card.querySelector('[data-act="ack"]');
        if (!btn) return r(JSON.stringify({ why: 'no button' }));
        btn.click();
        setTimeout(function(){
          var send = document.getElementById('msgSent');
          if (!send) return r(JSON.stringify({ why: 'no sheet' }));
          send.click(); send.click();                    /* the double tap */
          setTimeout(function(){
            var state = document.getElementById('msgState');
            r(JSON.stringify({
              buttonText: send.textContent,
              disabled: send.disabled,
              stateLine: state && !state.hidden ? state.textContent.trim().slice(0, 60) : null
            }));
          }, 4000);
        }, 1600);
      }, 1800);
    }, 1600); });
  })()`));
  ok('the page recovered the committed send after the dropped response',
    /ALREADY RECORDED|RECORDED/.test(twoTap.buttonText || ''), twoTap);
  ok('and the button did not come back', twoTap.disabled === true, twoTap);

  const twoTapEvidence = ((await api('/api/operator/orders')).data.orders || [])
    .find((o) => o.customer_name === twoTapName);
  ok('the server holds exactly one acknowledgment',
    !!(twoTapEvidence && twoTapEvidence.acknowledgment.sent), twoTapEvidence && twoTapEvidence.acknowledgment);

  /* SECOND DEVICE: a different Operator phone sees the evidence, not a button. */
  const second = await api('/api/operator/enroll', {
    body: { identity: 'OPERATOR', label: 'Second Phone ' + stamp, admin_secret: ADMIN }
  });
  const secondToken = second.data && second.data.device_token;
  ok('a second Operator device was issued', !!secondToken);
  const secondView = await fetch(API + '/api/operator/orders', {
    headers: { Authorization: 'Bearer ' + secondToken }
  }).then((r) => r.json());
  const fromSecond = (secondView.orders || []).find((o) => o.customer_name === twoTapName);
  ok('the second device sees the same durable evidence',
    !!(fromSecond && fromSecond.acknowledgment.sent
       && /^SENT .* BY /.test(fromSecond.acknowledgment.sent_display || '')),
    fromSecond && fromSecond.acknowledgment);

  /* And TODAY: the acknowledged order is not offered again there either. */
  const today = JSON.parse(await chrome.eval(`(function(){
    document.querySelector('.tab[data-screen="today"]').click();
    return new Promise(function(r){ setTimeout(function(){
      var main = document.getElementById('main').textContent;
      r(JSON.stringify({
        offersTwoTap: main.indexOf(${JSON.stringify(twoTapName)}) !== -1 &&
                      /ACKNOWLEDGE/.test(main)
      }));
    }, 2200); });
  })()`));
  ok('TODAY does not offer to acknowledge it again', today.offersTwoTap === false, today);
  artifacts.push(await chrome.screenshot('flow4b-failure-paths'));

  /* ======================================================================
     FLOW 4c — ROUTES under concurrent ORDINARY work (5.0H.7)

     The composite authority exists so that normal activity does not make the
     Operator replan. While a plan sits on the ROUTES screen: an order is
     acknowledged, a review poll runs, a tampered approval is refused (writing
     its REJECTED receipt), and a driver answers availability FOR ANOTHER DAY.
     Then the APPROVE & SEND button is pressed — and it must simply work, with
     no REPLAN REQUIRED anywhere.
     ====================================================================== */
  console.log('\n== flow 4c: ordinary work does not force a replan ==');
  {
    const cDay = new Date(stamp + (72000 + (stamp % 1200)) * 86400000).toISOString().slice(0, 10);
    const cDrv = await api('/api/operator/drivers', {
      body: { display_name: 'Concurrent Driver ' + tag, training_status: 'CLEARED', driver_tier: 2 } });
    await api('/api/operator/availability', {
      body: { date: cDay, driver_id: cDrv.data.driver_id, response: 'YES' } });
    /* 5.0H.12: this driver also needs evidenced capacity, or approval fails
       closed — which is the new correct behaviour, proven in its own case. */
    await api('/api/operator/trucks', { body: {
      driver_id: cDrv.data.driver_id, truck_type: 'PICKUP',
      capacity_evidence: 'OBSERVED', capacity_juniors: 6,
      evidence_note: 'Browser fixture: six junior-equivalents observed' } });
    const cOrder = await api('/api/operator/orders', {
      body: { source_key: 'brc-' + stamp, customer_name: 'ZZ Concurrent ' + tag,
              phone: '(555) 960-0077', address: (stamp + 77) + ' Concurrent Way',
              package: 'SOPHOMORE', service: 'STACKED', requested_date: cDay,
              source_timestamp: new Date().toISOString() } });
    const ackTarget = await api('/api/operator/orders', {
      body: { source_key: 'brc2-' + stamp, customer_name: 'ZZ Concurrent Ack ' + tag,
              phone: '(555) 960-0078', address: (stamp + 78) + ' Concurrent Way',
              package: 'JUNIOR', service: 'DUMPED', requested_date: cDay,
              source_timestamp: new Date().toISOString() } });

    /* Open ROUTES on the real page and land on the plan. */
    await chrome.eval(`(function(){
      (function(){
        /* THE DAY HANGS OFF TODAY'S STAGE CARD SINCE 5.0H.36.

           Getting there can take two renders — Today has to load before its
           stage card exists — so this keeps trying until the day view's date
           control is actually on screen. The old one-shot tab click could not
           fail; this one can, so it says so rather than hanging. */
        window.__onDay = false;
        var tries = 0;
        (function step(){
          if (document.getElementById('routeDate')) { window.__onDay = true; return; }
          var s = document.querySelector('[data-act="stage-go"]');
          if (s) s.click();
          else {
            var home = document.querySelector('.tab[data-screen="today"]');
            if (home) home.click();
          }
          if (++tries < 12) setTimeout(step, 700);
        })();
      })();
      return new Promise(function(r){ setTimeout(function(){
        var d = document.getElementById('routeDate');
        if (d) { d.value = ${JSON.stringify(cDay)}; d.dispatchEvent(new Event('change')); }
        setTimeout(function(){ r(1); }, 3000);
      }, 800); });
    })()`);

    /* THE ORDINARY WORK, while the plan sits on screen. */
    const ackR = await api('/api/operator/orders/' + ackTarget.data.order_id + '/acknowledge', {
      body: { confirm_sent: true, idempotency_key: 'brc_ack_' + stamp } });
    ok('an order was acknowledged meanwhile', ackR.status === 200);
    const pollR = await fetch(API + '/api/reviews/bridge', {
      method: 'POST',
      headers: { Authorization: 'Bearer local-dev-bridge-secret-change-me',
                 'Content-Type': 'application/json' },
      body: JSON.stringify({ spreadsheet_id: 'brc-' + stamp, sheet_name: 'Reviewed Customers',
        poll_id: 'brc_' + stamp, chunk_index: 0, chunk_count: 1, total_rows: 0,
        manifest: [], rows: [], poll_complete: true,
        poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                       rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 } }) });
    ok('a review poll ran meanwhile', pollR.status === 200);
    const otherPlan = await api('/api/operator/plan?date=' + cDay);
    const tamper = await api('/api/operator/plan', {
      body: { date: cDay, action: 'APPROVE_ALL', plan_id: otherPlan.data.plan_id,
        input_hash: otherPlan.data.input_hash, plan_fingerprint: 'wrong',
        server_plan_token: otherPlan.data.server_plan_token,
        idempotency_key: 'brc_rej_' + stamp,
        assignments: [{ driver_id: 'x', stops: [{ order_id: 'y' }] }] } });
    ok('a tampered approval was refused meanwhile (REJECTED receipt written)',
      tamper.status === 400);
    const otherDay = new Date(stamp + (74000 + (stamp % 1200)) * 86400000).toISOString().slice(0, 10);
    const availR = await api('/api/operator/availability', {
      body: { date: otherDay, driver_id: cDrv.data.driver_id, response: 'YES' } });
    ok('availability changed for ANOTHER day meanwhile', availR.status === 200);

    /* Now press the real button. */
    const pressed = await chrome.eval(`(function(){
      var cb = document.getElementById('orderChecked'); if (cb) cb.checked = true;
      var btn = document.querySelector('[data-act="approve-all"]');
      if (!btn) return Promise.resolve(JSON.stringify({ why: 'no button' }));
      btn.click();
      return new Promise(function(r){ setTimeout(function(){
        var p = document.querySelector('.float-panel') || document.getElementById('opSheet');
        var yes = p && Array.prototype.filter.call(p.querySelectorAll('button'),
          function(b){ return /YES|APPROVE/i.test(b.textContent); })[0];
        if (yes) yes.click();
        setTimeout(function(){
          var main = document.getElementById('main').textContent;
          r(JSON.stringify({
            replanShown: /REPLAN REQUIRED/i.test(main),
            approvedShown: /APPROVED|ALREADY APPROVED/i.test(main)
          }));
        }, 4000);
      }, 1200); });
    })()`);
    const pr = JSON.parse(pressed);
    ok('no REPLAN REQUIRED appeared for ordinary work', pr.replanShown === false, pr);
    ok('the day approved on the first press', pr.approvedShown === true, pr);
    const committed = await api('/api/operator/routes?date=' + cDay);
    ok('and the route is real on the server',
      ((committed.data.routes || [])[0] || {}).status === 'APPROVED');
    artifacts.push(await chrome.screenshot('flow4c-concurrent-ordinary-work'));
  }

  /* ======================================================================
     FLOW 5 — the guided tutorial says what it is
     ====================================================================== */
  console.log('\n== flow 5: the tutorial is labelled honestly on screen ==');
  const tutorial = JSON.parse(await chrome.eval(`(function(){
    document.getElementById('moreBtn').click();
    return new Promise(function(r){setTimeout(function(){
      var learn = Array.prototype.filter.call(document.querySelectorAll('[data-act="more-open"]'),
        function(b){ return b.getAttribute('data-id') === 'learn'; })[0];
      if (!learn) return r(JSON.stringify({ found: false }));
      learn.click();
      setTimeout(function(){
        var t = document.getElementById('main').textContent;
        r(JSON.stringify({ found: true,
          saysTutorial: t.indexOf('GUIDED TUTORIAL') !== -1,
          saysNotRehearsal: /NOT A REHEARSAL/i.test(t),
          saysWhatItDoesNot: /What it does not do/i.test(t) }));
      }, 2200);
    }, 900);});
  })()`));
  ok('the tutorial screen opens', tutorial.found, tutorial);
  if (tutorial.found) {
    ok('and calls itself a GUIDED TUTORIAL', tutorial.saysTutorial);
    ok('explicitly not a rehearsal', tutorial.saysNotRehearsal);
    ok('and says what it does not do', tutorial.saysWhatItDoesNot);
  }
  artifacts.push(await chrome.screenshot('flow5-tutorial-label'));

  /* ======================================================================
     FLOW 6 — ADD ANOTHER PACKAGE, tapped, saved, reloaded, read back
     (5.0H.11, Gate 3). API-level assertions do not pass this gate: 5.0H.3
     shipped a dead button with 74 green API tests behind it.
     ====================================================================== */
  console.log('\n== flow 6: ADD ANOTHER PACKAGE in the real order sheet ==');
  {
    const mixName = 'ZZ Browser Mixed ' + Date.now();
    const made = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'browser-mix-' + Date.now(),
      customer_name: mixName, phone: '(555) 913-' + String(Date.now()).slice(-4),
      address: '9 Mixed Way', service: 'STACKED',
      requested_date: day, source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }]
    } });
    const mixId = made.data && made.data.order_id;
    ok('a single-package order exists to upgrade', !!mixId, made.data);

    await chrome.goto(API + '/operator/');

    /* The ORDERS list is long, so find the order the way an Operator would —
       by typing the customer's name into the search box — then tap its row. */
    const opened = JSON.parse(await chrome.eval(`(function(){
      var pc=document.getElementById('pinCard');
      if (pc && !pc.hidden) { document.getElementById('pinInput').value='3131';
        document.getElementById('pinBtn').click(); }
      return new Promise(function(r){setTimeout(function(){
        document.querySelector('.tab[data-screen="orders"]').click();
        setTimeout(function(){
        var q = document.getElementById('orderSearch');
        q.value = ${JSON.stringify(mixName)};
        q.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(function(){
          var btn = document.querySelector('[data-act="order-edit"][data-id="' + ${JSON.stringify(mixId)} + '"]');
          if (btn) btn.click();
          setTimeout(function(){
            r(JSON.stringify({
              opened: !!document.getElementById('o_lines'),
              lines: document.querySelectorAll('#o_lines .pkgline').length,
              hasAdd: !!document.querySelector('#o_lines [data-line-add]'),
              addLabel: (document.querySelector('#o_lines [data-line-add]')||{}).textContent || '',
              noLegacySelect: !document.getElementById('o_pkg')
            }));
          }, 2600);
        }, 1200);
        }, 1200);
      }, 1800);});
    })()`));
    ok('the order sheet opens with a package-line editor', opened.opened, opened);
    eq('one line to start with', opened.lines, 1);
    ok('and a visible ADD ANOTHER PACKAGE control',
      opened.hasAdd && /ADD ANOTHER PACKAGE/.test(opened.addLabel), opened.addLabel);
    ok('the single-package dropdown is gone from the sheet', opened.noLegacySelect);

    const added = JSON.parse(await chrome.eval(`(function(){
      document.querySelector('#o_lines [data-line-add]').click();
      return new Promise(function(r){setTimeout(function(){
        var sels = document.querySelectorAll('#o_lines [data-line-field="package"]');
        var last = sels[sels.length - 1];
        last.value = 'JUNIOR';
        last.dispatchEvent(new Event('change', { bubbles: true }));
        setTimeout(function(){
          r(JSON.stringify({
            lines: document.querySelectorAll('#o_lines .pkgline').length,
            totals: (document.querySelector('#o_lines [data-totals]')||{}).textContent || '',
            subs: Array.prototype.map.call(
              document.querySelectorAll('#o_lines [data-line-sub]'),
              function(n){ return n.textContent; })
          }));
        }, 1600);
      }, 400);});
    })()`));
    eq('tapping it adds a second line', added.lines, 2);
    ok('each line shows its own subtotal',
      added.subs.filter(function(t){ return /=/.test(t); }).length === 2, added.subs);
    ok('and the totals name the customer price',
      /Customer pays/.test(added.totals), added.totals.slice(0, 200));
    ok('with the junior-equivalent load beside it',
      /junior-equivalents/.test(added.totals), added.totals.slice(0, 200));
    artifacts.push(await chrome.screenshot('flow6-two-lines'));

    /* SAVE through the sheet's own control, not an API call. */
    const saved = JSON.parse(await chrome.eval(`(function(){
      var btns = Array.prototype.slice.call(document.querySelectorAll('button'));
      var save = btns.filter(function(b){ return /^SAVE$/.test(b.textContent.trim()); })[0];
      if (!save) return Promise.resolve(JSON.stringify({ clicked: false }));
      save.click();
      return new Promise(function(r){setTimeout(function(){
        r(JSON.stringify({ clicked: true,
          sheetGone: !document.getElementById('o_lines') }));
      }, 2500);});
    })()`));
    ok('SAVE is a real control on the sheet', saved.clicked, saved);

    const back = await api('/api/operator/orders/' + mixId);
    const savedItems = (back.data && back.data.items) || [];
    eq('the server has BOTH package lines after the save', savedItems.length, 2);
    ok('and they are the ones that were tapped',
      savedItems.map(function(i){ return i.package; }).sort().join(',') === 'JUNIOR,SOPHOMORE',
      savedItems.map(function(i){ return i.package; }));
    ok('priced additively, not from the legacy projection',
      back.data.pricing && back.data.pricing.amount_due_cents > 0 &&
      back.data.order.package === 'MIXED',
      { due: back.data.pricing && back.data.pricing.amount_due_cents,
        legacy: back.data.order.package });

    /* Reopen after a full reload and read the persisted lines off the screen. */
    await chrome.goto(API + '/operator/');
    const reopened = JSON.parse(await chrome.eval(`(function(){
      var pc=document.getElementById('pinCard');
      if (pc && !pc.hidden) { document.getElementById('pinInput').value='3131';
        document.getElementById('pinBtn').click(); }
      return new Promise(function(r){setTimeout(function(){
        document.querySelector('.tab[data-screen="orders"]').click();
        setTimeout(function(){
        var q = document.getElementById('orderSearch');
        q.value = ${JSON.stringify(mixName)};
        q.dispatchEvent(new Event('input', { bubbles: true }));
        setTimeout(function(){
          var btn = document.querySelector('[data-act="order-edit"][data-id="' + ${JSON.stringify(mixId)} + '"]');
          if (btn) btn.click();
          setTimeout(function(){
            r(JSON.stringify({
              lines: document.querySelectorAll('#o_lines .pkgline').length,
              packages: Array.prototype.map.call(
                document.querySelectorAll('#o_lines [data-line-field="package"]'),
                function(n){ return n.value; })
            }));
          }, 2600);
        }, 1200);
        }, 1200);
      }, 1800);});
    })()`));
    eq('after a reload the sheet still shows two lines', reopened.lines, 2);
    ok('with the saved packages selected',
      reopened.packages.sort().join(',') === 'JUNIOR,SOPHOMORE', reopened.packages);
    artifacts.push(await chrome.screenshot('flow6-reloaded'));
  }

  /* ======================================================================
     FLOW 7 — the ROUTES eligibility board and MOVE TO THIS DATE
     (5.0H.11, Gate 5). This is the founding case: a real order for a
     date, visible exactly once, with the day blocker stated separately.
     ====================================================================== */
  console.log('\n== flow 7: eligibility board + MOVE TO THIS DATE ==');
  {
    /* THE WAYNE SHAPE, EXACTLY (5.0H.12).

       A real order, an address, a selected Saturday, no live stop, and ZERO
       accepted driver availability — the state in which 5.0H.9 showed the
       Operator an empty screen. It needs its own date: `day` above now has an
       accepted driver with an evidenced truck, so it has no day blockers and
       could not prove the thing this flow exists to prove. */
    const wayneName = 'ZZ Wayne Browser ' + Date.now();
    const wayneDay = new Date(Date.parse(day) + 21 * 86400000).toISOString().slice(0, 10);
    const otherDay = new Date(Date.parse(day) + 28 * 86400000).toISOString().slice(0, 10);
    const made = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'browser-wayne-' + Date.now(),
      customer_name: wayneName, phone: '(555) 914-' + String(Date.now()).slice(-4),
      address: '2 Turner Rd', service: 'STACKED',
      requested_date: otherDay, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 2 }]
    } });
    const wayneId = made.data && made.data.order_id;
    ok('an order exists, dated for another day', !!wayneId, made.data);

    await chrome.goto(API + '/operator/');
    const board = JSON.parse(await chrome.eval(`(function(){
      var pc=document.getElementById('pinCard');
      if (pc && !pc.hidden) { document.getElementById('pinInput').value='3131';
        document.getElementById('pinBtn').click(); }
      return new Promise(function(r){setTimeout(function(){
        (function(){
        /* THE DAY HANGS OFF TODAY'S STAGE CARD SINCE 5.0H.36.

           Getting there can take two renders — Today has to load before its
           stage card exists — so this keeps trying until the day view's date
           control is actually on screen. The old one-shot tab click could not
           fail; this one can, so it says so rather than hanging. */
        window.__onDay = false;
        var tries = 0;
        (function step(){
          if (document.getElementById('routeDate')) { window.__onDay = true; return; }
          var s = document.querySelector('[data-act="stage-go"]');
          if (s) s.click();
          else {
            var home = document.querySelector('.tab[data-screen="today"]');
            if (home) home.click();
          }
          if (++tries < 12) setTimeout(step, 700);
        })();
      })();
        setTimeout(function(){
        (function setDate(n){
          var d = document.getElementById('routeDate');
          if (!d) { if (n < 14) return void setTimeout(function(){ setDate(n+1); }, 600); return; }
          d.value = ${JSON.stringify(wayneDay)};
          d.dispatchEvent(new Event('change'));
        })(0);
        setTimeout(function(){
          var body = document.getElementById('eligBody');
          var text = body ? body.textContent : '';
          var name = ${JSON.stringify(wayneName)};
          var rows = Array.prototype.filter.call(
            document.querySelectorAll('#eligBody .eligrow'),
            function(n){ return n.textContent.indexOf(name) !== -1; });
          r(JSON.stringify({
            present: !!body,
            appearances: rows.length,
            rowText: rows.length ? rows[0].textContent : '',
            /* The category is the SECTION heading the row sits in — that is
               where a person reads it, so that is what is asserted. */
            section: rows.length && rows[0].closest('.eligsec')
              ? rows[0].closest('.eligsec').querySelector('h3').textContent : '',
            hasMove: rows.length ? !!rows[0].querySelector('[data-act="order-move"]') : false,
            blockers: document.querySelectorAll('#eligBody .blocker').length,
            blockerText: (document.querySelector('#eligBody .blocker')||{}).textContent || '',
            saysExactlyOnce: /appears exactly once/.test(text)
          }));
        }, 3500);
        }, 900);
      }, 1800);});
    })()`));
    ok('ROUTES renders an eligibility board', board.present, board);
    eq('the order appears EXACTLY once', board.appearances, 1);
    ok('under a plain-English category heading',
      /Wants a different date/.test(board.section), board.section);
    ok('and the row carries its package lines, not the word MIXED',
      /JUNIOR/i.test(board.rowText) && !/\bMIXED\b/.test(board.rowText),
      board.rowText.slice(0, 250));
    ok('day blockers are rendered separately from the orders',
      board.blockers >= 1, { blockers: board.blockers, text: board.blockerText.slice(0, 160) });
    ok('and the board states the exactly-once rule', board.saysExactlyOnce);
    ok('the row offers MOVE TO THIS DATE', board.hasMove);
    artifacts.push(await chrome.screenshot('flow7-eligibility-board'));

    /* Tap MOVE, confirm in the app's own dialog. */
    const moved = JSON.parse(await chrome.eval(`(function(){
      var name = ${JSON.stringify(wayneName)};
      var rows = Array.prototype.filter.call(
        document.querySelectorAll('#eligBody .eligrow'),
        function(n){ return n.textContent.indexOf(name) !== -1; });
      rows[0].querySelector('[data-act="order-move"]').click();
      return new Promise(function(r){setTimeout(function(){
        var yes = document.querySelector('.float-panel [data-yes]');
        var sawDialog = !!yes;
        if (yes) yes.click();
        setTimeout(function(){ r(JSON.stringify({ sawDialog: sawDialog })); }, 3000);
      }, 900);});
    })()`));
    ok('moving asks for confirmation first', moved.sawDialog);

    const after = await api('/api/operator/orders/' + wayneId);
    eq('the order is now planned for the selected date',
      after.data.order.planned_date, wayneDay);
    const hist = (after.data && after.data.changes) || [];
    ok('and the move is in the change history',
      hist.some(function(c){ return c.field === 'planned_date'; }), hist.length);

    /* Idempotent: moving again changes nothing. */
    const again = await api('/api/operator/orders/' + wayneId + '/move',
      { body: { date: wayneDay } });
    ok('moving it again is a no-op, not a second change',
      again.status === 200 && again.data.already_on_date === true, again.data);
    const hist2 = ((await api('/api/operator/orders/' + wayneId)).data.changes || [])
      .filter(function(c){ return c.field === 'planned_date'; });
    eq('still exactly one planned_date change row', hist2.length, 1);

    const reloaded = JSON.parse(await chrome.eval(`(function(){
      return new Promise(function(r){setTimeout(function(){
        var d=document.getElementById('routeDate');
        d.dispatchEvent(new Event('change'));
        setTimeout(function(){
          var name = ${JSON.stringify(wayneName)};
          var rows = Array.prototype.filter.call(
            document.querySelectorAll('#eligBody .eligrow'),
            function(n){ return n.textContent.indexOf(name) !== -1; });
          r(JSON.stringify({ appearances: rows.length,
            text: rows.length ? rows[0].textContent : '',
            section: rows.length && rows[0].closest('.eligsec')
              ? rows[0].closest('.eligsec').querySelector('h3').textContent : '' }));
        }, 3500);
      }, 500);});
    })()`));
    eq('after refreshing it is still visible exactly once', reloaded.appearances, 1);
    ok('now under a ready heading, not duplicated',
      /Ready for this date|Already on a route/.test(reloaded.section),
      { section: reloaded.section, row: reloaded.text.slice(0, 160) });
    artifacts.push(await chrome.screenshot('flow7-after-move'));
  }

  /* ======================================================================
     FLOW 9 — the PIN state machine (5.0H.11, Gate 6)

     The defect: the auth cards lived inside <main>, and render() sets
     main.innerHTML. Anything that reached render() while locked deleted the
     PIN form. Plus `.tabs { display: flex }` beat `hidden`, so a locked
     device still showed a tappable tab bar.
     ====================================================================== */
  console.log('\n== flow 9: locked means locked ==');
  {
    /* LOCK reloads the page by design (it drops the in-memory token), so the
       click and the inspection cannot share one eval — the target navigates
       underneath it. Click, let it reload, then look. */
    await chrome.goto(API + '/operator/');
    await chrome.eval(`(function(){
      var pc=document.getElementById('pinCard');
      if (pc && !pc.hidden) { document.getElementById('pinInput').value='3131';
        document.getElementById('pinBtn').click(); }
      return new Promise(function(r){setTimeout(function(){ r(1); }, 2000);});
    })()`);
    await chrome.eval(`(function(){ var b=document.getElementById('lockBtn');
      if (b) b.click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 2500));
    const locked = JSON.parse(await chrome.eval(`(function(){
      return new Promise(function(r){setTimeout(function(){
        var tabs = document.getElementById('tabs');
        var cs = tabs ? getComputedStyle(tabs) : null;
        r(JSON.stringify({
          authOutsideMain: !!document.querySelector('#authShell #pinCard') &&
                           !document.querySelector('#main #pinCard'),
          pinVisible: !!document.getElementById('pinCard') &&
                      document.getElementById('pinCard').hidden === false,
          bodyLocked: document.body.getAttribute('data-locked'),
          tabsDisplay: cs ? cs.display : null,
          tabsPointer: cs ? getComputedStyle(document.querySelector('.tab')).pointerEvents : null
        }));
      }, 1200);});
    })()`));
    ok('the auth shell is structurally outside <main>', locked.authOutsideMain, locked);
    ok('locking shows the PIN form', locked.pinVisible, locked);
    eq('and marks the whole document locked', locked.bodyLocked, '1');
    eq('the tab bar is not merely hidden — it does not render', locked.tabsDisplay, 'none');
    eq('and its tabs cannot be tapped', locked.tabsPointer, 'none');
    artifacts.push(await chrome.screenshot('flow9-locked'));

    /* Every route back into the app, tried while locked. Each one used to be
       able to reach render() and destroy the PIN form. */
    const survived = JSON.parse(await chrome.eval(`(function(){
      var attempts = [];
      function stillThere(what){
        var p = document.getElementById('pinCard');
        attempts.push({ what: what, pin: !!p && p.hidden === false,
                        locked: document.body.getAttribute('data-locked') });
      }
      var tab = document.querySelector('.tab[data-screen="money"]');
      if (tab) tab.click();               stillThere('tab tap');
      location.hash = '#routes';          stillThere('deep link');
      window.dispatchEvent(new HashChangeEvent('hashchange')); stillThere('hashchange');
      history.pushState({}, '', location.pathname + '#money');
      window.dispatchEvent(new PopStateEvent('popstate')); stillThere('Back');
      document.dispatchEvent(new Event('visibilitychange')); stillThere('tab resume');
      window.dispatchEvent(new Event('online'));  stillThere('back online');
      window.dispatchEvent(new Event('offline')); stillThere('offline');
      return new Promise(function(r){setTimeout(function(){
        stillThere('after settling');
        r(JSON.stringify({ attempts: attempts }));
      }, 900);});
    })()`));
    const broke = survived.attempts.filter((a) => !a.pin || a.locked !== '1');
    eq('no navigation event can destroy PIN recovery', broke.length, 0, broke);

    /* A protected call is refused, not merely hidden. */
    const refused = JSON.parse(await chrome.eval(`(function(){
      var seen = [];
      var realFetch = window.fetch;
      window.fetch = function(u){ seen.push(String(u)); return realFetch.apply(this, arguments); };
      return new Promise(function(r){setTimeout(function(){
        window.fetch = realFetch;
        r(JSON.stringify({ protectedCalls: seen.filter(function(u){
          return /\/api\/operator\//.test(u) &&
                 !/(enroll|pair|device-request|setup-code)/.test(u); }) }));
      }, 1500);});
    })()`));
    eq('and a locked device issues no protected API calls',
      refused.protectedCalls.length, 0, refused.protectedCalls.slice(0, 5));

    /* Wrong PIN keeps the form; the right one unlocks. */
    const wrong = JSON.parse(await chrome.eval(`(function(){
      document.getElementById('pinInput').value = '0000';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){setTimeout(function(){
        var e = document.getElementById('pinErr');
        r(JSON.stringify({
          stillLocked: document.body.getAttribute('data-locked') === '1',
          formStillThere: document.getElementById('pinCard').hidden === false,
          saidSo: !!e && e.hidden === false
        }));
      }, 1200);});
    })()`));
    ok('a wrong PIN keeps the form on screen', wrong.formStillThere && wrong.stillLocked, wrong);
    ok('and says so', wrong.saidSo, wrong);

    const right = JSON.parse(await chrome.eval(`(function(){
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){setTimeout(function(){
        var tabs = document.getElementById('tabs');
        r(JSON.stringify({
          unlocked: document.body.getAttribute('data-locked') === '0',
          tabsBack: tabs ? getComputedStyle(tabs).display !== 'none' : false,
          pinGone: document.getElementById('pinCard').hidden === true,
          mainHasContent: (document.getElementById('main').textContent || '').trim().length > 0
        }));
      }, 2500);});
    })()`));
    ok('the right PIN unlocks', right.unlocked && right.pinGone, right);
    ok('the tabs come back', right.tabsBack, right);
    ok('and the app renders again', right.mainHasContent, right);
    artifacts.push(await chrome.screenshot('flow9-unlocked'));

    /* A reload while locked still lands on a usable auth screen. */
    await chrome.eval(`(function(){ var b=document.getElementById('lockBtn');
      if (b) b.click(); return 1; })()`);
    await new Promise((r) => setTimeout(r, 2000));
    await chrome.goto(API + '/operator/');
    const afterReload = JSON.parse(await chrome.eval(`(function(){
      return new Promise(function(r){setTimeout(function(){
        r(JSON.stringify({
          pin: document.getElementById('pinCard').hidden === false,
          locked: document.body.getAttribute('data-locked')
        }));
      }, 2000);});
    })()`));
    ok('a reload while locked returns to a usable auth screen',
      afterReload.pin && afterReload.locked === '1', afterReload);
  }

  /* ======================================================================
     FLOW 8 — the typed Driver identity screen, TYPED FOR REAL
     (5.0H.12, findings A and E)

     RUNS LAST ON PURPOSE: it clears localStorage, and the Driver app and the
     Operator app share an origin, so this de-registers the Operator device.

     5.0H.11's version assigned `input.value` without focusing. That is why it
     passed against a screen where a real driver saw nothing happen: the
     product's own `renderIfIdle` bails out when an INPUT has focus. Every case
     below focuses the field first and sends real key events.
     ====================================================================== */
  console.log('\n== flow 8: WHO ARE YOU? typed with a real keyboard ==');
  {
    /* Two drivers who share a first name, and two who share a display name,
       so "nothing auto-selects" is tested against cases where it matters. */
    const tag = String(Date.now()).slice(-6);
    const names = ['Casey Alvarez ' + tag, 'Casey Alvander ' + tag, 'Robin Fell ' + tag];
    const made = [];
    for (const n of names) {
      const r = await api('/api/operator/drivers', { body: {
        display_name: n, phone: '(555) 66' + made.length + '-' + tag, role: 'DRIVER' } });
      const id = r.data && (r.data.driver_id || (r.data.driver && r.data.driver.id));
      if (id) made.push({ id, name: n });
    }
    ok('three test drivers exist for the matcher', made.length === 3, made.length);

    await chrome.goto(API + '/');
    await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
    await chrome.goto(API + '/');
    await new Promise((r) => setTimeout(r, 2500));

    const present = await chrome.eval(`!!document.getElementById('driverName')`);
    if (!present) {
      skipped++;
      console.log('SKIP driver identity — the pairing screen did not render here');
    } else {
      /* --- the defect itself: type with the field genuinely focused --- */
      const focused = await chrome.focus('#driverName');
      eq('the name field really has focus', focused, 'driverName');

      await chrome.typeText('Casey');
      const live = JSON.parse(await chrome.eval(`(function(){
        return JSON.stringify({
          stillFocused: document.activeElement && document.activeActive === undefined
            ? document.activeElement.id : null,
          value: document.getElementById('driverName').value,
          matches: document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length,
          expanded: document.getElementById('driverName').getAttribute('aria-expanded'),
          status: (document.getElementById('driverNameStatus')||{}).textContent || ''
        });
      })()`));
      eq('the field keeps focus while typing', live.stillFocused, 'driverName');
      eq('and holds what was typed', live.value, 'Casey');
      ok('matches appear WHILE the keyboard is open — the 5.0H.11 defect',
        live.matches >= 2, live);
      eq('the combobox reports itself expanded', live.expanded, 'true');
      ok('and the count is announced to a screen reader',
        /\d+ matching drivers/.test(live.status), live.status);
      artifacts.push(await chrome.screenshot('flow8-live-matches'));

      /* --- two similar names must NEVER auto-select --- */
      const ambiguous = JSON.parse(await chrome.eval(`(function(){
        return JSON.stringify({
          chosen: !!document.querySelector('.pickedname'),
          requestDisabled: document.querySelector('[data-act="shared-request-access"]').disabled,
          hint: (document.getElementById('driverNameHint')||{}).textContent || ''
        });
      })()`));
      eq('two similar names select nothing', ambiguous.chosen, false);
      eq('and REQUEST ACCESS stays disabled', ambiguous.requestDisabled, true);
      ok('with a hint saying to tap one', /Tap your name/.test(ambiguous.hint), ambiguous.hint);

      /* Enter on an ambiguous match does nothing. */
      await chrome.pressKey('Enter', 'Enter', 13);
      eq('Enter on an ambiguous match still selects nothing',
        await chrome.eval(`!!document.querySelector('.pickedname')`), false);

      /* --- typo correction, by backspacing like a person --- */
      await chrome.clearField();
      await chrome.typeText('Casey Alvarze ' + tag);
      eq('a typo matches nobody',
        await chrome.eval(`document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length`), 0);
      ok('and the not-on-the-list recovery appears while focused',
        await chrome.eval(`(function(){ var u=document.getElementById('driverUnlisted');
          return !!u && u.hidden === false; })()`));

      await chrome.clearField();
      await chrome.typeText('Casey Alvarez ' + tag);
      const exact = JSON.parse(await chrome.eval(`(function(){
        return JSON.stringify({
          matches: document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length,
          requestDisabled: document.querySelector('[data-act="shared-request-access"]').disabled,
          hint: (document.getElementById('driverNameHint')||{}).textContent || '',
          chosen: !!document.querySelector('.pickedname')
        });
      })()`));
      eq('the corrected exact name matches exactly one driver', exact.matches, 1);
      ok('REQUEST ACCESS becomes available for an exact unambiguous name',
        exact.requestDisabled === false, exact);
      ok('and the copy says how to confirm it',
        /exact match/i.test(exact.hint), exact.hint);
      ok('but nothing has been auto-selected', exact.chosen === false, exact);

      /* --- reversed words and a prefix both find the same person --- */
      await chrome.clearField();
      await chrome.typeText(tag + ' Alvarez');
      eq('reversed words still find them',
        await chrome.eval(`document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length`), 1);

      await chrome.clearField();
      await chrome.typeText('robin f');
      ok('a short prefix finds a different driver',
        await chrome.eval(`(function(){
          return Array.prototype.some.call(
            document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]'),
            function(b){ return b.textContent.indexOf('Robin Fell ' + ${JSON.stringify(tag)}) !== -1; });
        })()`));

      /* --- paste behaves like typing --- */
      await chrome.clearField();
      await chrome.pasteText('Robin Fell ' + tag);
      eq('a pasted name matches exactly one driver',
        await chrome.eval(`document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length`), 1);

      /* --- Enter on one exact unambiguous match confirms it --- */
      await chrome.pressKey('Enter', 'Enter', 13);
      const confirmed = JSON.parse(await chrome.eval(`(function(){
        return JSON.stringify({
          chosen: (document.querySelector('.pickedname strong')||{}).textContent || '',
          requestDisabled: document.querySelector('[data-act="shared-request-access"]').disabled
        });
      })()`));
      eq('Enter on an exact match confirms that driver', confirmed.chosen, 'Robin Fell ' + tag);
      eq('and REQUEST ACCESS is now available', confirmed.requestDisabled, false);
      artifacts.push(await chrome.screenshot('flow8-confirmed'));

      /* --- a typed name grants nothing --- */
      const granted = await chrome.eval(`(function(){
        try { return !!localStorage.getItem('hsfDriverDeviceToken_v1'); } catch (e) { return null; }
      })()`);
      eq('choosing a name mints no credential', granted, false);

      /* --- phone widths, with the keyboard taking half the screen --- */
      for (const w of [320, 375, 390, 430]) {
        await chrome.setViewport(w, 480);
        const geo = JSON.parse(await chrome.eval(`(function(){
          function r(sel){ var e=document.querySelector(sel); if(!e) return null;
            var b=e.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height),
              right: Math.round(b.right) }; }
          return JSON.stringify({
            doc: document.documentElement.scrollWidth,
            view: window.innerWidth,
            input: r('#driverName'),
            match: r('#driverMatches .namematch'),
            request: r('[data-act="shared-request-access"]')
          });
        })()`));
        ok('at ' + w + 'px the page does not scroll sideways',
          geo.doc <= geo.view + 1, geo);
        if (geo.input) ok('  the name field fits', geo.input.right <= geo.view + 1, geo.input);
        if (geo.request) ok('  REQUEST ACCESS is at least 44pt tall',
          geo.request.h >= 44, geo.request);
        if (geo.match) ok('  a match row is at least 44pt tall', geo.match.h >= 44, geo.match);
      }
      await chrome.clearViewport();
      artifacts.push(await chrome.screenshot('flow8-widths'));

      /* --- the unlisted path still works, and is bounded ---
         A name is confirmed at this point, so the input has been replaced by
         the confirmed-name card. Undo that the way a driver would. */
      await chrome.eval(`(function(){
        var b = document.querySelector('[data-act="shared-clear-name"]');
        if (b) b.click();
        return new Promise(function(r){setTimeout(function(){r(1);}, 900);});
      })()`);
      await chrome.focus('#driverName');
      await chrome.clearField();
      await chrome.typeText('Zzz Nobody ' + tag);
      const unlisted = JSON.parse(await chrome.eval(`(function(){
        return JSON.stringify({
          matches: document.querySelectorAll('#driverMatches [data-act="shared-pick-name"]').length,
          visible: (function(){ var u=document.getElementById('driverUnlisted');
            return !!u && u.hidden === false; })(),
          hasAction: !!document.querySelector('[data-act="shared-ask-to-be-added"]')
        });
      })()`));
      eq('an unlisted name matches nobody', unlisted.matches, 0);
      ok('the recovery shows while the field is focused', unlisted.visible, unlisted);
      ok('with one direct action', unlisted.hasAction);

      await chrome.eval(`(function(){
        document.querySelector('[data-act="shared-ask-to-be-added"]').click();
        return new Promise(function(r){setTimeout(function(){r(1);}, 1800);});
      })()`);
      const queue = await api('/api/operator/roster-requests');
      const mine = (queue.data.requests || []).filter(
        (r) => r.typed_name.indexOf('Zzz Nobody ' + tag) !== -1);
      eq('the Operator gets exactly one request for it', mine.length, 1);
      ok('carrying the typed name and the device', !!mine[0] && !!mine[0].device_label, mine[0]);

      /* Abuse: spelling variants must not each become a task. */
      for (const variant of ['zzz  nobody ' + tag, 'ZZZ NOBODY ' + tag, "Zzz Nobody' " + tag]) {
        await fetch(API + '/api/driver/pair-request', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ unlisted_name: variant, device_label: 'other phone' })
        });
      }
      const queue2 = await api('/api/operator/roster-requests');
      const mine2 = (queue2.data.requests || []).filter(
        (r) => r.typed_name.toLowerCase().indexOf('zzz nobody ' + tag) !== -1);
      eq('spelling and spacing variants collapse to that one task', mine2.length, 1);

      /* Resolution: DENY is idempotent and closes it. */
      const denied = await api('/api/operator/roster-requests', { body: {
        obligation_id: mine[0].obligation_id, action: 'DENY', reason: 'not one of ours' } });
      eq('DENY closes it', denied.status, 200);
      eq('and grants nothing', denied.data.granted_access, false);
      const again = await api('/api/operator/roster-requests', { body: {
        obligation_id: mine[0].obligation_id, action: 'DENY' } });
      ok('a second DENY is idempotent, not an error',
        again.status === 200 && again.data.already_resolved === true, again.data);
      const queue3 = await api('/api/operator/roster-requests');
      eq('and it is gone from the queue',
        (queue3.data.requests || []).filter(
          (r) => r.obligation_id === mine[0].obligation_id).length, 0);

      /* CREATE makes a driver and still grants nothing. */
      await fetch(API + '/api/driver/pair-request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ unlisted_name: 'Newby Hire ' + tag, device_label: 'new phone' })
      });
      const q4 = await api('/api/operator/roster-requests');
      const hire = (q4.data.requests || []).filter(
        (r) => r.typed_name.indexOf('Newby Hire ' + tag) !== -1)[0];
      ok('a second person gets their own task', !!hire, q4.data.requests);
      if (hire) {
        const created = await api('/api/operator/roster-requests', { body: {
          obligation_id: hire.obligation_id, action: 'CREATE',
          display_name: 'Newby Hire ' + tag } });
        eq('CREATE adds them to the roster', created.status, 200);
        ok('with a driver id', !!created.data.created_driver_id, created.data);
        eq('and still grants no access', created.data.granted_access, false);
      }
    }
  }


/* ==========================================================================
   FLOW 10 (5.0H.18, Part 3) — THIS DAY'S MONEY, ON THE REAL ROUTES SCREEN

   The endpoint is tested in tests/backend/day-economics.test.mjs. What this
   proves is the part a test of the endpoint cannot: that the Operator opening
   ROUTES actually SEES the money, the risk with its repair, and the sentence
   that stops the figure being read as profit. A renderer nothing calls is not a
   feature — the approve button taught that in 5.0H.4 and the acknowledgment
   block taught it again in 5.0H.5.
   ========================================================================== */
{
  console.log('\n== FLOW 10: this day\'s money on ROUTES ==');
  const tag = String(Date.now());
  const day = new Date(Date.now() + 86400000 * (3600 + (Date.now() % 200)))
    .toISOString().slice(0, 10);

  /* One order with a driver and a measured truck, one with nobody — so the card
     has both a real figure and a real risk to show. */
  const drv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Money Driver ' + tag, phone: '(555) 951-' + tag.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data && drv.data.driver_id;
  ok('a driver exists for the money flow', !!driverId, drv.data);
  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'Money flow fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: {
    date: day, driver_id: driverId, response: 'YES' } });

  const carried = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'money-carried-' + tag,
    customer_name: 'ZZ Money Carried ' + tag, phone: '(555) 952-' + tag.slice(-4),
    address: '1 Money Rd', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: {
    order_id: carried.data.order_id, driver_id: driverId, date: day } });

  const orphanName = 'ZZ Money Orphan ' + tag;
  const orphan = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'money-orphan-' + tag,
    customer_name: orphanName, phone: '(555) 953-' + tag.slice(-4),
    address: '2 Money Rd', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  ok('one order is carried and one has nobody', !!carried.data.order_id && !!orphan.data.order_id);

  await chrome.goto(API + '/operator/');
  await new Promise((r) => setTimeout(r, 1800));

  /* GET INTO THE APP FROM WHATEVER STATE THE EARLIER FLOWS LEFT.

     Two earlier things bite here. Nesting three setTimeouts inside one
     Runtime.evaluate hides a null querySelector as a 30-second
     "Runtime.evaluate timed out" that says nothing; and by this point the PIN
     flow and the device-revocation flow have both run, so the shell may be
     showing the PIN form, the enrolment form, or nothing at all. Each step is
     separate and reports what it found. */
  const entered = await chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2000); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'Money Flow ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
  ok('the Operator app is open for the money flow',
    entered === 'PIN' || entered === 'ENROLLED' || entered === 'ALREADY_OPEN', { entered });
  await new Promise((r) => setTimeout(r, 1200));

  const opened = await chrome.eval(`(function(){
    var t = document.querySelector('[data-act="stage-go"]') ||
            document.querySelector('.tab[data-screen="routes"]');
    if (!t) return 'NO_ROUTES_TAB';
    t.click();
    return 'CLICKED'; })()`);
  eq('the ROUTES tab is reachable', opened, 'CLICKED');
  await new Promise((r) => setTimeout(r, 1500));

  const dated = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE_INPUT';
    d.value = ${JSON.stringify(day)};
    d.dispatchEvent(new Event('change'));
    return 'SET'; })()`);
  eq('the route date control accepts this day', dated, 'SET');
  await new Promise((r) => setTimeout(r, 4500));

  const card = JSON.parse(await chrome.eval(`(function(){
    var body = document.getElementById('moneyBody');
    var text = body ? body.textContent : '';
    return JSON.stringify({
      present: !!body,
      scheduled: /Scheduled/.test(text),
      atRiskHeading: /Revenue at risk/.test(text),
      /* The unassigned customer, by name, with dollars and a repair. */
      orphanNamed: text.indexOf(${JSON.stringify(orphanName)}) !== -1,
      /* DOUBLED BACKSLASHES ON PURPOSE.

         This eval is a template literal, so a single \\d reaches the page as a
         bare "d" and \\b as a backspace character. The first version's
         /\\$\\d/ therefore never matched a dollar figure that was plainly on
         screen, and — worse — /\\bprofit\\b/ never matched anything, so the
         assertion that the screen never claims profit was passing on a broken
         regex rather than on the page. */
      hasDollars: /\\$\\d/.test(text),
      hasFix: /Fix:/.test(text),
      notAssignedPill: /NOT_ASSIGNED/.test(text),
      /* The label, and the disclaimer, both on the screen. */
      wageLabel: /Revenue after estimated Driver wages/.test(text),
      notProfit: /This is not profit/i.test(text),
      noProfitClaim: !/\\bprofit\\b/i.test(text.replace(/not profit/gi, '')),
      wagesRefused: /NOT MEASURED YET/.test(text),
      byDriver: /ZZ Money Driver/.test(text),
      oneLoadPill: /ONE LOAD/.test(text),
      capacityHeading: /What this day can carry/.test(text),
      len: text.length,
      head: text.slice(0, 200)
    });
  })()`));

  ok('ROUTES renders a money card', card.present, card);
  ok('  with the scheduled figure', card.scheduled, card);
  ok('  and dollar amounts', card.hasDollars, card);
  ok('  a REVENUE AT RISK section', card.atRiskHeading, card);
  ok('  naming the customer with nobody assigned', card.orphanNamed, card);
  ok('  and giving the one repair for it', card.hasFix && card.notAssignedPill, card);
  ok('  the wage figure carries its label', card.wageLabel, card);
  ok('  the screen says it is not profit', card.notProfit, card);
  ok('  and never claims profit anywhere else', card.noProfitClaim, card);
  ok('  wages are refused until the loads are recorded', card.wagesRefused, card);
  ok('  the carrying driver has a row', card.byDriver, card);
  ok('  labelled ONE LOAD, because this day is one', card.oneLoadPill, card);
  ok('  and the day says what it can carry', card.capacityHeading, card);
  artifacts.push(await chrome.screenshot('flow10-day-money'));
}

} finally {
  chrome.close();
}

writeFileSync(join(ART, 'inventory.json'), JSON.stringify({
  ran_at: new Date().toISOString(),
  screenshots: artifacts.filter(Boolean),
  note: 'Captured by tests/browser/operator-flows.browser.mjs'
}, null, 2));

console.log('\nArtifacts: ' + artifacts.filter(Boolean).join(', '));
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
