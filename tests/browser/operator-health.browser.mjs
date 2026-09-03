/* THE SCREEN THE RUNBOOK PROMISES (5.0H.52, Part 28.)
 *
 * `HSF_LAUNCH_RUNBOOK.md` tells the owner one thing to do when a Saturday looks
 * wrong: open MORE → System health, read six lines. That document is now the
 * thing a non-developer reaches for under pressure, so a screen that is
 * declared but does not render is a worse defect than no runbook at all.
 *
 * This suite therefore does exactly what the runbook says, through the real
 * menu and the real buttons, and reads what is on the screen:
 *
 *   - MORE lists System health, and it is the first thing there
 *   - the six lines the runbook names are all present
 *   - each line that is not healthy says what STILL WORKS, because the purpose
 *     of the screen is to end a panic rather than start one
 *   - it never draws a red state for the two things that are normal today
 *     (app-open-only location, and a road service that is merely estimating)
 */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

console.log('\n== Harlan opens the app on a morning that looks wrong ==');
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Health ' + Date.now();
    document.getElementById('newPin').value='3232';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='3232';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);

console.log('\n== MORE → System health, exactly as the runbook says ==');
{
  const opened = String(await chrome.eval(`(function(){
    var m=document.getElementById('moreBtn');
    if(!m || m.hidden) return 'NO MORE TAB'; m.click(); return 'OK'; })()`));
  ok('there is a MORE tab', opened === 'OK', opened);
  await wait(700);

  const menu = String(await chrome.eval(
    `(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
  ok('MORE offers System health', /System health/i.test(menu), menu.slice(0, 200));

  /* IT IS THE FIRST THING. Under pressure the owner should not have to scroll
     past drivers, prices and exports to reach the one screen that answers the
     question they actually have. */
  ok('  and it is above the settings', menu.search(/System health/i) < menu.search(/Package & pricing/i),
     { health: menu.search(/System health/i), prices: menu.search(/Package & pricing/i) });

  await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="more-open"][data-id="health"]');
    if(b) b.click(); return b?1:0; })()`);
  await wait(1800);
}

const text = String(await chrome.eval(
  `(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));

console.log('\n== the six lines the runbook names ==');
for (const line of ['Orders', 'Road routing', 'Map', 'Data backup', 'Driver location', 'Source recovery']) {
  ok('“' + line + '” is on the screen', new RegExp(line, 'i').test(text), text.slice(0, 400));
}

console.log('\n== and every unhappy line says what still works ==');
{
  /* THE RULE THIS SCREEN EXISTS FOR. A missing map, an estimating router and a
     phone that only reports while open are all NORMAL. If any of them is on
     screen, the reassurance must be on screen with it. */
  if (/\bOff\b/.test(text) && /Map/i.test(text)) {
    ok('a map that will not draw says drivers never see it',
       /drivers never see the map/i.test(text), text.slice(0, 600));
  } else {
    ok('the map is working, so there is nothing to reassure about', true);
  }

  if (/Estimating/.test(text)) {
    ok('an estimating router says the day still plans and sends',
       /still plans and sends/i.test(text), text.slice(0, 600));
  } else {
    ok('road routing is live', true);
  }

  ok('driver location always says the route does not depend on it',
     /never depends on this/i.test(text), text.slice(0, 800));

  ok('and orders never claim anything was lost',
     !/orders? (were|are) lost/i.test(text), null);
}

console.log('\n== the whole maintenance list, and it is short ==');
{
  ok('the screen says what HSF asks of a person', /What HSF asks of you/i.test(text), null);
  /* NOT the word "weekly" — the screen says the list contains nothing weekly, so
     matching the word would pass on that sentence alone. What must be absent is
     a recurring item: every owner job is once, seasonal, or event-driven. */
  ok('  and no job on it recurs weekly or daily',
     !/(Every|Each) (week|day|Saturday)\b/i.test(text), null);
  ok('  billing activation is named as the owner’s', /Activate billing/i.test(text), null);
  ok('  and HSF says the decision is not its to make',
     /owner.{0,3}s decision, never the app/i.test(text), text.slice(-700));
}

console.log('\n== the sentence at the top agrees with the lines under it ==');
{
  /* The screen's own summary must never say everything is fine while a line
     below it says otherwise. Both directions are checked. */
  const claimsFine = /Everything that has to work is working/i.test(text);
  const hasProblem = /(Not set up|Stopped|Estimating|\bOff\b)/.test(text);
  ok('it does not claim all is well while something is not',
     !(claimsFine && hasProblem),
     { claimsFine, hasProblem, head: text.slice(0, 200) });
  ok('and when something needs a look it says so and how many',
     claimsFine || /needs? a look/i.test(text), text.slice(0, 200));
}

console.log('\n== it says which way HSF can be run right now ==');
{
  /* A BROKEN ENHANCEMENT IS NOT A BROKEN BUSINESS (5.0H.54, Part 47). The
     screen has to distinguish "the app can plan this Saturday" from "a person
     can run this Saturday" — the second has never depended on HSF at all. */
  ok('both operating modes are named', /APP MODE/i.test(text) && /MANUAL MODE/i.test(text),
     text.slice(0, 300));
  ok('  and manual is always available', /MANUAL MODE\s*always available/i.test(text),
     text.slice(0, 300));
  ok('  and nothing here implies the business stops',
     !/business (is )?(down|stopped|halted)|cannot deliver/i.test(text), null);
}

console.log('\n== nothing secret reached the page ==');
{
  ok('no bearer token is rendered', text.indexOf(OP) === -1, null);
  ok('no Google key is rendered', !/AIza[0-9A-Za-z_\-]{10,}/.test(text), null);
}

try { await chrome.close(); } catch { /* the browser is not the subject */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
