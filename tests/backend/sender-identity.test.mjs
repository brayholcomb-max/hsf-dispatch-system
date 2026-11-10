/* WHO A CUSTOMER TEXT SAYS IT IS FROM (5.0H.67).

   the operator runs the Operator app day to day. Every customer message he sent
   introduced him as somebody else:

     - the 24-hour check-in hard-coded "this is Bray with High School Firewood";
     - everything else said "this is High School Firewood", which is a company,
       and the customer is about to text a person back.

   A wrong name here is not cosmetic. It is the difference between "oh, Lyle"
   and "who is this", on a text asking somebody how their delivery went.

   THE INTERNAL IDENTITY IS NOT RENAMED. Auth and audit still attribute writes
   to the real account. This is only about the sentence a customer reads.

   OWNER RULE 2026-11-10 (today-truth-1): every customer text the Operator app drafts signs as Bray, whoever is signed
   in. Lyle (OPERATOR) still shows as Lyle Ashcroft in the app and in the audit; only the sentence a customer reads says
   Bray. ADMIN still falls back to the company, and driver texts are untouched.

   Synthetic data only.
*/

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { customerFacingSenderName, senderPhrase } from '../../functions/_lib/sender-identity.mjs';
import { acknowledgmentText, acknowledgmentVariants } from '../../functions/_lib/acknowledgment.mjs';
import { followUpText } from '../../functions/_lib/customer-follow-up.mjs';
import { thankYouText, serviceFollowUpText } from '../../functions/_lib/review-match.mjs';
import { dayBeforeRouteText, dayBeforeUpdateText } from '../../functions/_lib/day-before.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const LYLE = { identity: 'OPERATOR' };
const BRAY = { identity: 'BRAY' };
const ADMIN = { identity: 'ADMIN' };

console.log('\n== the mapping, once ==');
{
  eq('the day-to-day Operator (Lyle) signs customer texts as Bray (owner 11/10)', customerFacingSenderName(LYLE), 'Bray');
  eq('the owner is Bray', customerFacingSenderName(BRAY), 'Bray');
  /* ADMIN is the emergency secret, not a person signed in. */
  eq('the admin secret is nobody', customerFacingSenderName(ADMIN), null);
  eq('  and so is no session at all', customerFacingSenderName(null), null);
  eq('a bare identity string works too', customerFacingSenderName('OPERATOR'), 'Bray');
  eq('  and is case-insensitive', customerFacingSenderName('bray'), 'Bray');

  eq('the sentence names Bray for Lyle', senderPhrase(LYLE),
     'this is Bray with High School Firewood.');
  eq('  and for Bray', senderPhrase(BRAY), 'this is Bray with High School Firewood.');
  eq('  and falls back to the company, never a guessed person',
     senderPhrase(ADMIN), 'this is High School Firewood.');
}

console.log('\n== the same unsent message, opened by either of them ==');
{
  const order = { customer_name: 'ZZ Sample Customer', phone: '(555) 010-0000' };

  /* THE OBLIGATION IS THE SAME OBLIGATION. Only the name changes, and it is
     resolved when the draft is READ — because either of them might be the one
     who actually sends it. */
  const cases = [
    ['acknowledgment', (a) => acknowledgmentText(order, { actor: a })],
    ['day-after check-in', (a) => followUpText({
      order: { customer_name: 'ZZ Sample Customer' }, driverFirstName: 'ZZ Driver', actor: a,
      deliveredDate: '2026-10-03', today: '2026-10-04' })],
    ['review thank-you', (a) => thankYouText('ZZ Sample', a)],
    ['service recovery', (a) => serviceFollowUpText('ZZ Sample', a)],
    ['Friday delivery text', (a) => dayBeforeRouteText({
      customerName: 'ZZ Sample Customer', driverFirstName: 'ZZ Driver', when: 'tomorrow',
      rangeStart: 540, rangeEnd: 615, actor: a })],
    ['Friday update', (a) => dayBeforeUpdateText({
      customerName: 'ZZ Sample Customer', driverFirstName: 'ZZ Driver', when: 'tomorrow',
      rangeStart: 600, rangeEnd: 675, actor: a })]
  ];

  for (const [what, build] of cases) {
    const lyle = build(LYLE), bray = build(BRAY), nobody = build(ADMIN);
    ok(what + ': Lyle\'s draft signs as Bray (owner 11/10)',
       /this is Bray with High School Firewood\./.test(lyle), lyle.slice(0, 80));
    ok('  Bray sees Bray',
       /this is Bray with High School Firewood\./.test(bray), bray.slice(0, 80));
    ok('  no draft says Lyle', !/this is Lyle|it.s Lyle/.test(lyle + bray), lyle.slice(0, 80));
    ok('  and an unattributed session invents nobody',
       /this is High School Firewood\./.test(nobody) && !/this is (Lyle|Bray)/.test(nobody),
       nobody.slice(0, 80));
    /* THE REST OF THE MESSAGE IS THE SAME MESSAGE. */
    eq('  and the two drafts are the same text', lyle, bray);
  }

  /* Every acknowledgment variant, not just the default. */
  for (const v of acknowledgmentVariants(order, LYLE)) {
    ok('the ' + v.id + ' acknowledgment variant (Lyle signed in) says Bray',
       /this is Bray with High School Firewood\./.test(v.text), v.text.slice(0, 70));
  }
}

console.log('\n== an Operator template never speaks as a Driver ==');
{
  /* When Conrad texts a customer his ETA, that is Conrad writing to them. The
     Driver app builds those from the DRIVER's own name, and no Operator
     identity may be substituted into one. */
  const sop = readFileSync(join(ROOT, 'sop-data.js'), 'utf8');
  const eta = sop.slice(sop.indexOf('with High School Firewood. I am headed your way') - 400,
                        sop.indexOf('with High School Firewood. I am headed your way') + 200);
  ok('the driver ETA is built from the driver\'s own name',
     /d\.driver|driverName|d\.name/.test(eta), eta.slice(0, 200));
  ok('  and no Operator sender policy reaches it',
     !/sender-identity|senderPhrase|customerFacingSenderName/.test(sop), null);
}

console.log('\n== no Operator template hard-codes a person ==');
{
  /* THE CONTRACT. `this is Bray with High School Firewood` was a literal in
     `follow-up.mjs` for three passes, and every test asserted on it, so the
     defect was locked in by its own coverage. This walks the tree so it cannot
     come back anywhere. */
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', '.git', '.wrangler', 'deploy', 'artifacts'].includes(name)) continue;
      const p = join(dir, name);
      let isDir = false;
      try { isDir = statSync(p).isDirectory(); } catch { continue; }
      if (isDir) { walk(p); continue; }
      if (/\.(mjs|js)$/.test(name)) files.push(p);
    }
  };
  walk(join(ROOT, 'functions'));
  walk(join(ROOT, 'operator'));

  const offenders = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    /* A literal person's name welded into a customer sentence. The policy
       module itself is where the names are ALLOWED to appear. */
    if (/sender-identity\.mjs$/.test(f)) continue;
    if (/this is (Bray|Lyle) with High School Firewood/.test(src)) {
      offenders.push(f.replace(ROOT + '/', ''));
    }
  }
  eq('no customer template hard-codes a sender name', offenders.length, 0, offenders);

  /* AND THE COMPANY-ONLY OPENING IS GONE FROM OPERATOR TEMPLATES TOO. */
  const operatorTemplates = [
    'functions/_lib/acknowledgment.mjs',
    'functions/_lib/review-match.mjs',
    'functions/_lib/customer-follow-up.mjs',
    'functions/_lib/day-before.mjs'
  ];
  for (const rel of operatorTemplates) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ');
    ok(rel + ' asks the policy who is sending',
       /senderPhrase\(/.test(code), null);
    ok('  and no longer opens with the company name',
       !/', this is High School Firewood\./.test(code), null);
  }
}

console.log('\n== the app shows the same human it signs as ==');
{
  /* THE DEFECT: the Operator app displayed "Harlan Ashcroft" beside the OPERATOR
     identity in five places, while this policy signed that identity's customer
     texts as Lyle. One identity, two different people — in a product whose
     entire point is that a customer replying to a text is replying to a
     person. It was visible in a screenshot for three passes. */
  const { FULL_NAMES, displayName } = await import('../../functions/_lib/sender-identity.mjs');

  for (const identity of ['OPERATOR', 'BRAY']) {
    const full = displayName(identity);
    const sender = customerFacingSenderName(identity);
    ok(identity + ' has a display name', !!full, full);
    ok('  and a customer-facing name', !!sender, sender);
    /* THE CONTRACT, AS OF 2026-11-10 (owner): the customer reads Bray whoever is signed in; the app still shows the
       person who is signed in. So Bray's display name starts with the name customers read, and Lyle's does not. */
    eq('  and the customer reads Bray', sender, 'Bray');
  }
  eq('  Bray: the same human', String(displayName('BRAY')).split(' ')[0], customerFacingSenderName('BRAY'));
  eq('the day-to-day Operator is Lyle', FULL_NAMES.OPERATOR, 'Lyle Ashcroft');
  eq('  and the owner is Bray', FULL_NAMES.BRAY, 'Bray Holcomb');

  /* AND NO FILE STILL NAMES THE OLD PERSON. Five places had to change; a sixth
     added later must not quietly reintroduce the mismatch. */
  const roots = ['operator', 'functions'];
  const offenders = [];
  const walkDir = (dir) => {
    for (const name of readdirSync(dir)) {
      if (['node_modules', '.git'].includes(name)) continue;
      const p = join(dir, name);
      let isDir = false;
      try { isDir = statSync(p).isDirectory(); } catch { continue; }
      if (isDir) { walkDir(p); continue; }
      if (!/\.(js|mjs|html)$/.test(name)) continue;
      const src = readFileSync(p, 'utf8');
      const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
      /* Only where a NAME is bound to the OPERATOR identity. */
      if (/OPERATOR['"]?\s*:\s*['"]Harlan/.test(code) ||
          /value="OPERATOR"[^>]*>\s*Harlan/.test(code)) {
        offenders.push(p.replace(ROOT + '/', ''));
      }
    }
  };
  for (const r of roots) walkDir(join(ROOT, r));
  eq('no file still names the OPERATOR identity Harlan', offenders.length, 0, offenders);
}

console.log('\n== the internal identity is untouched ==');
{
  /* Renaming the auth identity to make the copy read right would have made
     every audit row lie about who did something. */
  const auth = readFileSync(join(ROOT, 'functions/_lib/auth.mjs'), 'utf8');
  ok('auth still resolves OPERATOR, BRAY and ADMIN',
     /identity: 'ADMIN'/.test(auth) && /row\.identity/.test(auth), null);
  ok('  and knows nothing about customer-facing names',
     !/Lyle/.test(auth), null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
