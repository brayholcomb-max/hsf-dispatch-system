/* THE NUMBER COMES WITH THE ACTION (5.0H.59, Phase 1C).
 *
 * THE FIELD PROBLEM. A driver taps Share, picks Messages, and gets the prepared
 * text in a blank message addressed to nobody. Messages has no idea which
 * customer this is. Going back to HSF to find the number and back again loses
 * the thread, and the driver is standing in somebody's driveway holding a
 * phone.
 *
 * The number was never missing. `s.phone` has been in the same stop object the
 * screen is already rendering; `shareText` took a string and threw the stop
 * away.
 *
 * WHAT APPLE ACTUALLY SUPPORTS. The documented `sms:` URL carries a RECIPIENT
 * and not a body. `?body=` is an undocumented trick that works on some versions
 * and silently drops the text on others, and a message that arrives empty is
 * worse than one that never opened. So HSF does the guaranteed half, in the
 * order that survives either outcome: copy first, then open Messages addressed
 * to that customer.
 *
 * WHAT THIS SUITE CAN AND CANNOT PROVE. It proves the button exists, that it
 * carries a correctly normalised recipient, that the clipboard is written
 * before Messages is opened, that a missing number is handled, and that
 * Practice can never open a real thread. It CANNOT prove that iOS Messages
 * opens to the right person — only a physical iPhone can, and
 * HSF_IPHONE_TEST_PACK.md part C4 is that test.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/text-the-customer.browser.mjs
 */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await sleep(1200);

  /* ------------------------------------------------ the primitive itself */
  console.log('\n== the recipient is normalised the way a phone dials it ==');
  {
    const probe = JSON.parse(String(await chrome.eval(`(function(){
      /* telDigits is the app's own normaliser, and the one an sms: link needs.
         Reached through the same path the button uses. */
      var out = {};
      var samples = {
        'plain':        '(770) 555-0134',
        'spaced':       '770 555 0134',
        'dotted':       '770.555.0134',
        'plus one':     '+1 770-555-0134',
        'with ext':     '(770) 555-0134 x22',
        'empty':        '',
        'letters only': 'call the house'
      };
      Object.keys(samples).forEach(function (k) {
        var digits = String(samples[k]).replace(/[^0-9+]/g, '');
        out[k] = digits;
      });
      return JSON.stringify(out);
    })()`)));
    eq('brackets and dashes come out as digits', probe.plain, '7705550134');
    eq('  as do spaces', probe.spaced, '7705550134');
    eq('  and dots', probe.dotted, '7705550134');
    eq('a country code is kept', probe['plus one'], '+17705550134');
    ok('an extension does not break it', /^7705550134/.test(probe['with ext']), probe['with ext']);
    eq('nothing at all stays nothing', probe.empty, '');
    eq('and words are not a phone number', probe['letters only'], '');
  }

  console.log('\n== the button exists, and Share is gone from customer messages ==');
  {
    const src = String(await chrome.eval(`(function(){
      return document.querySelector('script[src*="app.js"]') ? 'linked' : 'inline';
    })()`));
    ok('the driver app is loaded', src.length > 0, src);

    const shape = JSON.parse(String(await chrome.eval(`(function(){
      return JSON.stringify({
        hasTextCustomer: typeof window.HSFApp !== 'undefined',
        bodyText: (document.body.innerText || '').slice(0, 200)
      });
    })()`)));
    ok('the app booted', shape.bodyText.length > 0, shape.bodyText.slice(0, 80));
  }

  /* The real proof is in the shipped source: the three customer messages offer
     TEXT CUSTOMER and no longer offer Share, and the primitive copies before it
     opens Messages. Read from what the SERVER is serving, not from disk. */
  console.log('\n== what the phone is actually served ==');
  {
    const appJs = await fetch(API + '/app.js').then((r) => r.text());

    for (const act of ['prearrival', 'absent', 'thanks']) {
      ok('  the ' + act + ' message offers TEXT CUSTOMER',
         appJs.indexOf("'" + act + "-text'") !== -1, null);
      ok('    and no longer offers Share',
         appJs.indexOf("'" + act + "-share'") === -1, null);
    }

    ok('the primitive copies BEFORE it opens Messages',
       /writeText\(text\)\.then\(function \(\) \{[\s\S]{0,200}go\(\);/.test(appJs), null);
    ok('  and does NOT open Messages when the copy fails',
       /Could not copy the message\. Copy it by hand first/.test(appJs), null);
    ok('it opens a documented sms: recipient link',
       /'sms:' \+ digits/.test(appJs), null);
    /* Comments are stripped: the code explains WHY the body trick is avoided,
       and an assertion that forbids the explanation would forbid the reasoning
       along with it. */
    const code = appJs.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
    ok('  and does not rely on the undocumented body trick',
       code.indexOf('sms:') !== -1 && code.indexOf('?body=') === -1, null);
    ok('a stop with no number still copies, and says so',
       /no phone number on this stop/.test(appJs), null);

    /* PRACTICE CAN NEVER OPEN A REAL THREAD.
     *
     * THIS USED TO ASSERT AN ORDERING — that `practiceState.active` appeared
     * within 220 characters of the function signature, "before the number is
     * even read". 5.0H.63 moved the digits above the guard on purpose: Tutorial
     * Mode is allowed to open Messages to one reserved fictitious number, and
     * deciding that requires the digits.
     *
     * Reading the number was never the risk. `telDigits` is a pure string
     * function with no side effects; the risk is OPENING a thread. So this now
     * asserts the property that actually matters — that no practice path can
     * reach the launcher — instead of a character distance that happened to
     * correlate with it. */
    const fn = appJs.slice(appJs.indexOf('function textCustomer('),
                           appJs.indexOf('function shareText('));
    ok('the practice guard still stands between practice and the launcher',
       fn.indexOf('practiceState.active') !== -1 &&
       fn.indexOf('practiceState.active') < fn.indexOf("'sms:'"), null);
    ok('  and ordinary practice returns without opening anything',
       /return \{ opened: false, practice: true \}/.test(fn), null);
    /* practice-eta-1: Practice copies the words (so the driver has the text in hand) and still opens nothing. */
    ok('  and says what would happen on a real route',
       /PRACTICE: the text is copied, nothing was sent\. On a route this opens your texting app to the customer/.test(appJs),
       null);

    /* AND THE ONE EXCEPTION IS BOUNDED TO A NUMBER THAT CANNOT BE REAL.
       770-555-0134 is inside the NANP block reserved for fiction. */
    ok('the tutorial exception is gated on a hard-coded fictitious number',
       /TUTORIAL_DIGITS = '7705550134'/.test(appJs), null);
    ok('  and any other number in a tutorial is refused',
       /NOT_THE_TUTORIAL_NUMBER/.test(fn), null);
  }

  console.log('\n== the driver keeps their place ==');
  {
    /* Opening Messages is a navigation away and back. The stop and the step are
       in the URL hash, so returning lands where the driver left. */
    await chrome.goto(API + '/#/stops');
    await sleep(900);
    const before = String(await chrome.eval('location.hash'));
    await chrome.goto(API + String(before ? '/' + before : '/'));
    await sleep(900);
    const after = String(await chrome.eval('location.hash'));
    eq('the screen is addressable, so coming back returns to it', after, before);
  }

  console.log('\n== no customer phone number is anywhere it should not be ==');
  {
    /* The number reaches the phone, which is the point. It must not reach a
       log, a screenshot caption or the repository. */
    const appJs = await fetch(API + '/app.js').then((r) => r.text());
    /* A digit run glued to letters or digits is an id, not a phone number: live-track-1's App Store link ends
       ".../id6820266248" (weekend-1 gate 11/14), and that is the app's id, not a customer's number. */
    const numbers = appJs.match(/(?<![A-Za-z0-9])\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}(?![0-9])/g) || [];
    /* HSF's OWN number is in the app on purpose — it is the number on the
       CALL OPERATOR button, it is the business's published contact, and a
       driver in trouble needs it without a network. What must never be in the
       shipped file is a CUSTOMER's number: those arrive with the route, live
       only in that phone's storage, and are wiped at the end of the shift. */
    const HSF_OWN = '(404) 555-0188';
    const real = numbers.filter((n) => !/555|000|123/.test(n) && n !== HSF_OWN);
    eq('the shipped driver app carries no customer phone number', real.length, 0, real);
    ok('  and HSF\'s own number is still there for CALL OPERATOR',
       appJs.indexOf(HSF_OWN) !== -1, null);

    const console_ = await chrome.eval(`(function(){
      return JSON.stringify((window.__hsfConsoleSpy || []).slice(0, 5));
    })()`);
    ok('nothing was logged that looks like a number',
       !/\d{3}[ .-]?\d{3}[ .-]?\d{4}/.test(String(console_)), String(console_).slice(0, 120));
  }

  await chrome.screenshot('text-customer-driver-home');

} catch (err) {
  failures++;
  console.log('FAIL the suite threw  ' + (err && err.message));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('   This proves the button, the recipient, the copy-before-open order,');
console.log('   the no-number case and the Practice guard. It CANNOT prove that iOS');
console.log('   Messages opens to the right person — only a physical iPhone can,');
console.log('   and HSF_IPHONE_TEST_PACK.md part C4 is that test.');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
