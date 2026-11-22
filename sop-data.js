/* HSF Driver Tool - SOP content.
   Originally extracted from the v2.1 DOCX exports, which are now HISTORICAL.
   The CURRENT source of truth is the live Driver SOP v2.2 plus the owner's
   pass prompts, tracked in source-sops/CURRENT_RULES_v2.2.md. Business rules
   are not invented here; every rule below reflects the current SOP. */

window.HSF = window.HSF || {};

/* ---------------------------------------------------------------
   Package standards (Driver SOP "PACKAGE VISUAL STANDARD")
   Counts/prices are overridable in Settings by the operator.
   THE PRICE LIST FROM 2026-11-09 (price-change-1, owner Bray): $49 / $145 / $345 (Senior $1,299 is pricing.js).
   A real stop is never priced from these: it carries its own standards revision from HSF. These are what the phone
   shows with no route (Practice, Help's custom counter, the standards line). HSF.PACKAGE_PRICES_BEFORE is the list
   phones shipped with until then, so app.js can move a phone that still holds it (and only one that does).
   --------------------------------------------------------------- */
HSF.PACKAGE_DEFAULTS = {
  FRESHMAN:  { label: 'Freshman',  count: 20,  price: 49,  exact: true  },
  SOPHOMORE: { label: 'Sophomore', count: 70,  price: 145, exact: false },
  JUNIOR:    { label: 'Junior',    count: 210, price: 345, exact: false }
};
HSF.PACKAGE_PRICES_BEFORE = { FRESHMAN: 39, SOPHOMORE: 109, JUNIOR: 295 };
/* The production standards revision the list above (with the counts below) IS: rev 9, saved 2026-11-10 03:05 UTC
   (price-change-1). price-calc-1: Help's Order calculator and Practice price from the newest list the phone knows, and
   a route on the phone stamped with an OLDER revision (rev 8, $295) must never win over the shipped list. HSF's own
   active revision, saved from the last route check, wins over both. */
HSF.STANDARDS_SHIPPED_REV = 9;

/* The secondary wood's counts when no route has brought the revision's own (wood-practice-1, owner 2026-10-30):
   Practice and the Help custom counter. Counts only; prices are the packages above. The same numbers as the
   server's DEFAULT_WOOD_COUNTS and production standards revs 8-9 (owner 11/6: Sophomore 53, a third of the 160 Junior;
   it was 60 on revs 6-7, which is what this said until price-calc-1). */
HSF.WOOD_COUNT_DEFAULTS = {
  MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } }
};

HSF.DUMP_DISCOUNT = 0.025; // 2.5% no-stacking discount, pre-selected orders only

HSF.PACKAGE_ORDER = ['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM'];

/* Rules deliberately avoid literal counts/prices: the operator-configured
   settings are the single source of truth and every screen interpolates the
   current values at render time. */
HSF.PACKAGE_META = {
  FRESHMAN: {
    label: 'Freshman',
    photo: './assets/img/ref-freshman.jpg',
    visualGate: false,
    sections: 1,
    rule: 'The configured exact count controls. Count every piece; the photo is a reference.'
  },
  SOPHOMORE: {
    label: 'Sophomore',
    photo: './assets/img/ref-sophomore.jpg',
    visualGate: true,
    sections: 1,
    rule: 'Count toward the configured target, then compare the delivered VOLUME to the official Sophomore photo. It is a quantity reference — the customer\u2019s rack or space can be a different height, width, or shape.'
  },
  JUNIOR: {
    label: 'Junior',
    photo: './assets/img/ref-junior.jpg',
    visualGate: true,
    sections: 1,
    rule: 'Count toward the configured target, then compare the delivered VOLUME to the official Junior photo. It is a quantity reference — the customer\u2019s rack or space can be a different height, width, or shape.'
  },
  SENIOR: {
    label: 'Senior',
    photo: './assets/img/ref-junior.jpg',
    visualGate: true,
    sections: 3,
    basePackage: 'JUNIOR',
    rule: 'Always three current Junior-sized sections. Compare each section\u2019s VOLUME to the Junior reference photo as you go — quantity, not an exact shape.'
  },
  CUSTOM: {
    label: 'Custom order',
    photo: null,
    visualGate: false,
    sections: 1,
    rule: 'HSF keeps stacking until the customer asks you to stop. The final count sets the price via the approved formula.'
  }
};

/* ---------------------------------------------------------------
   Start-of-shift checklist (Driver SOP "QUICK RUN" + section 2/3,
   Operator SOP section 6)
   --------------------------------------------------------------- */
/* v4.6: split into what happens BEFORE the drive to the barn and what
   happens AT the barn. Same items, same auto-save — the sections stop a
   first-time driver from doing barn steps at home (or vice versa). */
/* YOU BRING (owner 2026-10-14: "the boys are all required to bring a strap, wheelbarrow, and
   blower/broom"). HSF provides none of them. One sentence, shown word for word on the
   setup screen, at the start of Practice Mode and on READY FOR TOMORROW, so a new driver
   never has to text anyone to ask, with three tick boxes under it that a driver must tick
   (setup, Practice and the night-before check). It matches the START_CHECKLIST items below,
   which stay the required check-off at the barn (the server departure list).
   THE WHEELBARROW AND THE STRAP COME FIRST (owner 2026-10-17, after Bowman came to the barn with no
   wheelbarrow): `must` items are drawn first, big and red, under the `must` words; the leaf blower
   or broom stays, quieter, after them. */
/* THE LEAF BLOWER IS GONE FROM HERE (driver-walkthrough-fixes-1, owner walkthrough 2026-10-22: the words still said "and a
   leaf blower or broom" over two ticks, since the owner removed the blower tick on 10/18). The blower or broom is still
   named on the cleanup tick at every stop and stays the optional BLOWER_BROOM departure item. The red line says
   "means", never an equals sign. SUPERSEDED 2026-10-24 by the owner (below): the blower or broom is a third must tick. */
/* THE BLOWER OR BROOM IS BACK, ON THE SAME LEVEL (owner 2026-10-24: "Make sure bringing a blower/broom is on the same
   level as bringing a strap and wheelbarrow. Those are all three very important."). Three `must` ticks, equal, under one
   red line; a missing one stops YOU'RE READY and START TODAY the same way. */
HSF.YOU_BRING = {
  title: 'YOU BRING',
  text: 'You bring these. HSF does not provide them: your own wheelbarrow, your own tie-down strap and your own leaf blower or broom.',
  must: 'No wheelbarrow, strap or blower/broom means you can\u2019t drive',
  /* The tick boxes under the sentence (owner 2026-10-14: "make them have to check off what
     they have to bring"). Ids are the Driver's own; START TODAY keeps its server items. */
  items: [
    { id: 'barrow', text: 'I have my own wheelbarrow', short: 'My wheelbarrow', must: true },
    { id: 'strap',  text: 'I have my own tie-down strap', short: 'My strap', must: true },
    { id: 'blower', text: 'I have my own leaf blower or broom', short: 'My blower or broom', must: true }
  ]
};

/* HSF GIVES YOU (owner Bray 2026-11-22: "remember we provide HSF shirt, and moisture meter, and envelope for payment").
   The other half of YOU BRING: what HSF hands each working driver at the barn and what he must have with him on every
   route. Shown under YOU BRING (Practice, setup) and on Prepare for tomorrow, never as tick boxes there: he gets them at
   the barn, so they are ticked at the barn (START TODAY: the meter with the wheelbarrow, the strap and the blower or
   broom; the shirt and the envelope on the rest of the checklist, the server's HSF_SHIRT, MOISTURE_METER and
   PAYMENT_ENVELOPE). Each item says, in a few words, what it is for. */
HSF.HSF_GIVES = {
  title: 'HSF GIVES YOU',
  text: 'HSF hands you these at the barn. Have all three with you on every route. They go back at the end of the day.',
  items: [
    { id: 'shirt',    text: 'HSF shirt',        how: 'Wear it the whole route.' },
    { id: 'meter',    text: 'Moisture meter',   how: 'At the door, the customer tests a piece with it.' },
    { id: 'envelope', text: 'Payment envelope', how: 'Cash and checks go in it. Hand it in at the end of the day.' }
  ]
};

/* DP1 (2026-09-30): `departure` names the item on the server's departure list
   (functions/_lib/readiness.mjs) that records the same fact. The Driver app asks
   those once, as the departure list, and draws only the items without one here,
   so a driver no longer confirms fuel, straps or the shirt twice in a morning. */
HSF.START_CHECKLIST = [
  { id: 'shaven',    stage: 'pre', text: 'Clean-shaven, no piercings, and customer-ready' },
  { id: 'tank',      stage: 'pre', departure: 'FUEL', text: 'Full tank of gas' },
  { id: 'phone',     stage: 'pre', departure: 'PHONE', text: 'Charged phone' },
  { id: 'charger',   stage: 'pre', departure: 'PHONE', text: 'Phone charger' },
  { id: 'water',     stage: 'pre', departure: 'WATER', text: 'Water' },
  { id: 'gloves',    stage: 'pre', departure: 'GLOVES_BOOTS', text: 'YOUR OWN gloves' },
  { id: 'footwear',  stage: 'pre', departure: 'GLOVES_BOOTS', text: 'Proper footwear' },
  /* AT THE BARN, RIGHT NOW (owner 2026-10-17). Asked fresh on the route's morning in START TODAY's red
     block, never satisfied by a tick from the night before (`today`: a tick counts only on the business
     day it was made). The server's WHEELBARROW and STRAPS items record them (readiness.mjs today_only). */
  { id: 'barrow',    stage: 'barn', departure: 'WHEELBARROW', text: 'Wheelbarrow is in my truck right now', required: true, today: true,
    hint: 'Look in your truck. A tick from last night does not count.' },
  { id: 'strap',     stage: 'barn', departure: 'STRAPS', text: 'Strap is in my truck right now', required: true, today: true,
    hint: 'Look in your truck. A tick from last night does not count.' },
  /* Asked fresh at the barn with the wheelbarrow and the strap (owner 2026-10-24: all three on the same level). */
  { id: 'cleanup',   stage: 'barn', departure: 'BLOWER_BROOM', text: 'Blower or broom is in my truck right now', required: true, today: true,
    hint: 'Look in your truck. A tick from last night does not count. One working cleanup tool: leaf blower OR broom.' },
  { id: 'weather',   stage: 'pre', departure: 'WEATHER_GEAR', text: 'Needed weather gear / weather checked' },
  { id: 'flashlight', stage: 'pre', departure: 'WEATHER_GEAR',
    text: 'Dark-route flashlight: not needed today OR my own flashlight is in the truck',
    hint: 'A flashlight is only needed if this Operator-coordinated route starts before about 30 minutes after sunrise or may continue after sunset. On a normal daylight route, tapping this simply means “not needed today.”' },
  { id: 'shirt',     stage: 'barn', departure: 'HSF_SHIRT', text: 'ONE HSF shirt received from the Operator — and ON',
    hint: 'The Operator hands each working driver one HSF shirt. It goes back after the shift. No visible earbuds around customers. No gum while interacting with customers.' },
  /* driver-redesign-1 (2026-10-18): asked with the wheelbarrow and the strap on START TODAY, fresh that morning. */
  { id: 'meter',     stage: 'barn', departure: 'MOISTURE_METER', text: 'Moisture meter is in my truck right now', required: true, today: true,
    hint: 'Keep this assigned meter for the full route. It goes back with the shirt after the shift.' },
  /* HSF GIVES YOU (owner 2026-11-22): the payment envelope, handed out with the shirt and the meter. */
  { id: 'envelope',  stage: 'barn', departure: 'PAYMENT_ENVELOPE', text: 'HSF payment envelope received from the Operator',
    hint: 'Every cash and check payment goes in this envelope. Hand in the envelope, with the money in it, at the end of the day.' },
  { id: 'findmy',    stage: 'barn', departure: 'LOCATION', text: 'SHARE LOCATION WITH OPERATOR — (404) 555-0188',
    hint: 'Apple Find My → share with the Operator → “Until End of Day.” Required for the shift.', needsNet: true },
  { id: 'photos',    stage: 'barn', text: 'Package photos available offline' },
  { id: 'reviewqr',  stage: 'barn', text: 'Google review QR available offline' },
  { id: 'venmoqr',   stage: 'barn', text: 'Venmo QR available offline' },
  { id: 'zelle',     stage: 'barn', text: 'HSF ZELLE QR READY (the official QR image shows)',
    hint: 'Pre-shift you only confirm the image renders. It pays highschool.firewood@gmail.com, never our phone number. The recipient-name check happens when a customer actually pays by Zelle.' },
  { id: 'load',      stage: 'barn', text: 'Loaded as fully as practical, load stacked, wheelbarrow strapped' }
];

/* ---------------------------------------------------------------
   Customer-present delivery steps (Driver SOP "EVERY DELIVERY: 12 CHECKS"
   and section 7-11)
   --------------------------------------------------------------- */
HSF.PRESENT_STEPS = [
  { id: 'placement', text: 'Confirmed exact placement',
    help: 'Greet the customer, confirm exactly where the wood goes, and take control of the process naturally.' },
  { id: 'agenda', text: 'Explained the agenda in your own words',
    help: 'Cover the concepts, do not read a script:\n• placement first\n• customer picks a random piece and uses the moisture meter themselves\n• quick seasoning / burn-test explanation\n• complete the delivery\n• show the finished result and make reasonable changes\n• then payment and review\n\nIf the customer is already leading the conversation, do not force a memorized script.' },
  { id: 'moisture', text: 'Moisture demonstration done',
    help: 'Do this before unloading whenever practical. The customer chooses a random already-split seasoned piece and PERSONALLY uses the HSF moisture meter with your guidance — you show them where to test, they take the reading. Never create a fresh-splitting step at the customer’s house. Explain that properly seasoned firewood should generally be around 20% moisture or less, and that HSF also burn-tests batches. This is the HSF differentiator: we verify seasoning instead of asking customers to trust the claim.\n\nIf a piece reads high, consider recent rain or surface moisture, remove that piece from the delivery, and let them test another. This should be rare. If it is raining, keep the customer comfortable and explain that rain can temporarily affect surface readings.' },
  { id: 'delivered', text: 'Delivered and counted carefully',
    help: 'Keep moving while you talk, but protect your count. If you lose the count, restart rather than guess.' },
  { id: 'neat', text: 'Stacked or dumped neatly',
    help: 'Make the stack look best from the customer’s normal viewing angle. Align visible faces and build a stable, intentional shape. When stacking on the ground, use support pieces underneath when practical so the main stack is raised.\n\nA dumped order still needs one consolidated, clean pile. Pick up pieces that bounced or rolled away.' },
  { id: 'cleanup', text: 'Area cleaned with blower or broom',
    help: 'Cleanup is a normal delivery step, not optional because a tool was forgotten. Clean loose bark, chips, dirt and debris from the stack area, unloading area, and path where appropriate.\n\nLeave the area better than you found it. Do not create unnecessary work or damage landscaping.' },
  { id: 'visual', text: 'Package visual check passed', gated: true,
    help: 'For Sophomore and Junior, compare the finished delivery to the official reference photo before you get the customer. For a Senior, compare each Junior-sized section as you complete it.' },
  { id: 'photo', text: 'Completion photo taken for the operator', required: true,
    help: 'One attractive completion photo, taken in the normal Camera app and texted to the Operator at (404) 555-0188. PHOTO PENDING is fine with no signal.' },
  { id: 'shown', text: 'Showed result, explained above-and-beyond, made reasonable changes',
    help: 'Describe one real way HSF went above and beyond on this delivery: neat stacking, raising the wood off the ground, cleanup, organizing older wood, or making sure the visual amount met the package standard. Then ask if the customer is satisfied.' }
];

/* Absent-customer video checklist (Driver SOP "Absent-customer video") */
HSF.VIDEO_STEPS = [
  { id: 'show',    text: 'Showed the finished delivery and placement' },
  { id: 'meter',   text: 'Demonstrated the moisture meter on camera' },
  { id: 'under20', text: 'Explained the under-20% seasoning standard' },
  { id: 'burn',    text: 'Mentioned that HSF burn-tests batches' },
  { id: 'above',   text: 'Explained one or two real ways HSF went above and beyond' },
  { id: 'thanks',  text: 'Thanked the customer' }
];

/* End-of-route checklist (Driver SOP section 15) */
HSF.END_CHECKLIST = [
  { id: 'shirt',   text: 'Returned HSF shirt' },
  { id: 'gear',    text: 'Returned moisture meter and other HSF equipment' },
  { id: 'wood',    text: 'Returned ANY EXTRA HSF FIREWOOD to the barn/load point',
    hint: 'Never leave HSF route wood in a personal truck overnight unless the Operator directs otherwise.' },
  { id: 'cash',    text: 'Turned in the payment envelope with the cash and checks in it' },
  { id: 'digital', text: 'Confirmed Venmo / Zelle payer names and amounts' },
  { id: 'photos',  text: 'Operator has all completion photos' },
  { id: 'report',  text: 'Reported complaints, damage, payment issues, reloads, unpaid deliveries' },
  { id: 'improve', text: 'Shared one useful SOP improvement observation' },
  { id: 'findmy',  text: 'Location sharing may end now that the shift is complete',
    hint: '“Until End of Day” also ends automatically.' }
];

/* When to call the operator (Driver SOP section 13) */
HSF.CALL_OPERATOR_REASONS = [
  'Customer request will add more than 25 minutes',
  'Moving old wood will take more than 15 minutes',
  'An order change creates a real inventory/reload or next-customer timing problem',
  'A price is genuinely unusual, special, or unclear',
  'Customer cancels after unloading has begun',
  'Customer disputes quantity after the reference-photo comparison',
  'Customer is genuinely upset or wants management',
  'Customer refuses payment',
  'Customer requests a discount, refund, replacement, free product, or future-delivery promise',
  'You may not have enough wood',
  'No reasonable or safe placement is available',
  'Unexpected absent customer with insufficient instructions or access',
  'Meaningful property damage, or the customer does not quickly accept a minor issue',
  'Weather creates a major route problem',
  'You are unsure and the decision could affect the customer, payment, property, or route',
  'You believe the operator knows an important customer detail missing from your route'
];

/* PLANNING targets (Driver SOP section 14).

   Named carefully. These exist so the Operator can build a day that actually
   fits, not so a driver can beat them. HSF now measures real timings, and the
   one thing that must never follow from that is a race: a delivery done four
   minutes faster and one degree worse costs more than it saves. */
HSF.SPEED_TARGETS = [
  ['Freshman stacked', 'about 15 minutes'],
  ['Sophomore stacked', 'about 30 minutes'],
  ['Junior stacked', 'about 55 minutes'],
  ['Senior stacked', 'up to about 120 minutes total; often needs more than one truck load / a reload'],
  ['Dumped orders', 'plan roughly 50\u201360% of the comparable stacked time'],
  ['If speed and quality ever conflict', 'quality wins. These are planning numbers so the ' +
   'Operator can build a realistic day \u2014 they are not a race and nobody is scored on them.']
];

/* ---------------------------------------------------------------
   Message templates.
   Exact SOP wording is preserved. Anything the SOPs do not specify
   is marked draft:true and shown to the driver as editable.
   --------------------------------------------------------------- */
/* Customer-facing greeting pieces (v4.6): natural lowercase part of day. */
HSF.greetPart = function (partOfDay) { return String(partOfDay || '').toLowerCase(); };

/* HOW THE DRIVER ADDRESSES A CUSTOMER (owner rule, FINAL 2026-10-12; restores the 2026-10-08 rule
   and supersedes the 2026-10-09 "never infer" rule).

   This is the BROWSER COPY of functions/_lib/customer-name.mjs, because this file is a classic
   script and cannot import a module. The rules are the same and tests/backend/customer-name.test.mjs
   runs one table of names through both (the whole answer, `inferred` included, and the two name
   lists), so change them together:
     - a recorded title (Mr./Mrs./Ms./Miss/Dr., or one typed into the name) + the surname:
       "Mrs. Smith", "Dr. Lee"; a recorded title outranks a typed one;
     - NO title, a surname, and a first name that is OBVIOUSLY a man's or a woman's (the lists
       below): "Mr. Mercer" (Silas), "Ms. Rimm" (Martha); the answer says `inferred: true`;
     - anything else with no title (an unisex or unlisted name, initials, a couple or household,
       no surname): the FIRST name alone, capitalised properly ("Pat", "Kris", "JP", "Nancy");
     - a recorded title and only a first name: "Miss Nancy", "Mr. Cassius";
     - multi-word surnames keep their particles ("Mrs. Du Pienaar"); suffixes are dropped;
     - a blank, a lone initial or a household with no first name ("The Smith Family") has nothing
       honest to say: { ok: false }.

   WHY THE DRIVER IS NOT BLOCKED. On the Operator side an unusable name stops the draft and says
   CUSTOMER LAST NAME NEEDED. A driver is mid-route with a customer waiting for an ETA, so blocking
   the text would cost the customer the one message that matters most. The Driver texts therefore
   fall back to a neutral greeting (no name at all) and the screen flags CUSTOMER LAST NAME NEEDED
   so the Operator can fix the order. */
/* THE OBVIOUS GUESSES: common first names that are CLEARLY one sex in the United States, and nothing
   else (no Pat, Jordan, Taylor, Casey, Chris, Kris, Jamie, Kelly, Robin...). The same two lists as
   functions/_lib/customer-name.mjs; the parity test compares them. */
HSF.OBVIOUS_MALE_NAMES =
    'james lyle robert michael william david richard joseph thomas charles christopher daniel garrick ' +
    'anthony mark donald steven paul ansel joshua kenneth kevin brian george edward ronald timothy ' +
    'jason jeffrey ryan jacob gary nicholas eric jonathan stephen larry justin scott brandon benjamin ' +
    'samuel gregory frank alexander raymond patrick jack dennis jerry tyler aaron jose adam nathan ' +
    'henry douglas zachary peter kyle walter ethan jeremy harold keith christian roger noah gerald ' +
    'carl silas alton arthur lawrence dylan bryan joe billy bruce albert willie gabriel lowell alan ' +
    'juan wayne roy ralph randy eugene vincent russell elijah louis bobby philip johnny bradley ' +
    'cassius mason caleb luke owen evan cole conrad colby wyatt hunter landon carter grayson jaxon ' +
    'lucas liam oliver rusty dave mike tom jim bob bill steve tim tony greg jeff chuck rick doug hank ' +
    'stan simon victor wade zeke gus ian ben dan don ron ted ray earl neil glenn todd shane clint ' +
    'grant trevor travis troy chad brent derek dustin marcus wendell lloyd leonard floyd howard ' +
    'calvin clifford herbert melvin norman warren leroy lester homer shawn colin will brad kirk dean ' +
    'jay darren gavin nolan joel marvin dwight luis carlos miguel jorge pedro';
HSF.OBVIOUS_FEMALE_NAMES =
    'mary patricia jennifer linda elizabeth barbara susan jessica sarah karen lisa nancy betty ' +
    'margaret sandra kimberly emily donna michelle carol amanda dorothy melissa deborah stephanie ' +
    'rebecca sharon laura cynthia kathleen amy angela shirley anna brenda pamela emma nicole helen ' +
    'samantha katherine christine debra rachel carolyn janet catherine maria heather diane ruth julie ' +
    'olivia joyce virginia victoria lauren christina joan evelyn judith megan andrea cheryl hannah ' +
    'jacqueline martha gloria teresa ann sara madison frances kathryn janice abigail alice judy ' +
    'sophia grace denise amber doris marilyn danielle beverly isabella theresa diana natalie brittany ' +
    'charlotte marie kayla lori ella faith faye hope iris rita tess una yvonne holly lena rosa priya ' +
    'marta clara paula wendy gail gwen tina tammy vicki wanda beth ellen erin kristen kristin leah ' +
    'nora norma peggy penny phyllis ramona renee roberta rhonda sally sue sylvia terri vanessa velma ' +
    'vera wilma jane jill joanne molly nina pam patty sherry shelly connie carla dawn eileen elaine ' +
    'florence harriet irene lillian loretta mabel mildred pauline rosemary stella ada audrey bonnie ' +
    'cora edith ethel esther lucille lucy ruby ava mia chloe zoe lily hailey ariana brooke paige ' +
    'sadie piper maya naomi doreen kathy katie kate cindy debbie';
HSF.obviousTitleFor = function (firstName) {
  if (!HSF._obviousMale) {
    HSF._obviousMale = {}; HSF._obviousFemale = {};
    HSF.OBVIOUS_MALE_NAMES.split(' ').forEach(function (n) { if (n) HSF._obviousMale[n] = 1; });
    HSF.OBVIOUS_FEMALE_NAMES.split(' ').forEach(function (n) { if (n) HSF._obviousFemale[n] = 1; });
  }
  var n = String(firstName || '').replace(/^\s+|\s+$/g, '').toLowerCase().replace(/[^a-z\u00e0-\u024f'\u2019\-]/g, '');
  if (!n || n.length < 3) return null;
  var male = HSF._obviousMale.hasOwnProperty(n), female = HSF._obviousFemale.hasOwnProperty(n);
  return male && !female ? 'Mr.' : (female && !male ? 'Ms.' : null);
};
HSF.LAST_NAME_NEEDED_WORDS = 'CUSTOMER LAST NAME NEEDED';
HSF.customerSalutation = function (fullName, title) {
  var TITLES = { mr: 'Mr.', mrs: 'Mrs.', ms: 'Ms.', miss: 'Miss', dr: 'Dr.' };
  var SUFFIXES = { jr: 1, sr: 1, ii: 1, iii: 1, iv: 1, esq: 1, md: 1, phd: 1, dds: 1, dvm: 1, cpa: 1 };
  var HOUSEHOLD = { family: 1, household: 1, residence: 1 };
  var PARTICLES = { van: 1, von: 1, de: 1, del: 1, della: 1, der: 1, den: 1, du: 1, da: 1, di: 1,
    dos: 1, das: 1, la: 1, le: 1, st: 1, ste: 1, saint: 1, bin: 1, ibn: 1, al: 1, el: 1, ter: 1,
    ten: 1, vander: 1 };
  var needed = { ok: false, salutation: null, lastName: null, title: null, inferred: false };
  var bare = function (w) { return String(w || '').toLowerCase().replace(/[.,]/g, ''); };
  var norm = function (t) { return TITLES.hasOwnProperty(bare(t)) ? TITLES[bare(t)] : null; };
  /* "o'NEIL" -> "O'Neil", "garcia-lopez" -> "Garcia-Lopez". */
  var titleCase = function (word) {
    return String(word).toLowerCase().replace(/(^|[\s\-'’])([a-z])/g, function (m, p, c) { return p + c.toUpperCase(); });
  };
  /* ONE WORD, PROPERLY CAPITALISED: a one-case word is title-cased; a mixed-case word is the
     person's own spelling and is kept ("McDonald"), except a lower-case letter straight after a
     hyphen or apostrophe in a word that starts with a capital is lifted ("Mary-kate"). */
  var properWord = function (word) {
    var w = String(word);
    if (!/[A-Za-zÀ-ɏ]/.test(w)) return w;
    if (w === w.toLowerCase() || w === w.toUpperCase()) return titleCase(w);
    if (/^[A-ZÀ-Þ]/.test(w)) {
      return w.replace(/([\-'’])([a-zà-ÿ])/g, function (m, p, c) { return p + c.toUpperCase(); });
    }
    return w;
  };
  /* A first name: an ALL-CAPS name of exactly two letters ("JP", "TJ") looks like initials and is
     kept as typed; "BOB" is "Bob". */
  var firstNameCase = function (word) {
    var w = String(word);
    var letters = w.replace(/[^A-Za-zÀ-ɏ]/g, '');
    if (letters.length === 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return w;
    return properWord(w);
  };
  /* A surname, word by word. A lower-case particle stays lower-case when a later word carries the name. */
  var lastNameCase = function (list) {
    return list.map(function (w, i) {
      var keep = i < list.length - 1 && PARTICLES.hasOwnProperty(bare(w)) && w === w.toLowerCase() &&
        list.slice(i + 1).some(function (x) { return x !== x.toLowerCase(); });
      return keep ? w : properWord(w);
    }).join(' ');
  };
  var validFirst = function (w) {
    var x = String(w || '').replace(/\./g, '');
    return /^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’\-]+$/.test(x) ? x : null;
  };
  var s = String(fullName || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/"[^"]*"|“[^”]*”/g, ' ')
    .replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  if (!s) return needed;
  var recorded = norm(title);
  /* A couple ("Lyle and Mary Smith") or a household ("The Smith Family") is not one man or one woman:
     no title is read from the first name. */
  var noInference = /(\s(and|&)\s|[&+\/])/i.test(s);
  var surnameFromComma = null;
  var firstWord = null;      /* the first name, or null when HSF has no first name */
  var lastWords = null;      /* the surname words, or null when HSF has no surname */
  var words, w, i;
  if (s.indexOf(',') !== -1) {
    var parts = s.split(',').map(function (p) { return p.replace(/^\s+|\s+$/g, ''); })
      .filter(function (p) { return !!p; });
    while (parts.length > 1 && parts[parts.length - 1].split(' ').every(function (x) {
      return SUFFIXES.hasOwnProperty(bare(x)); })) { parts.pop(); }
    if (parts.length >= 2) {
      surnameFromComma = parts[0];
      lastWords = surnameFromComma.split(' ').filter(function (x) { return !!x; });
      while (lastWords.length > 1 && norm(lastWords[0])) {
        if (!recorded) recorded = norm(lastWords[0]);
        lastWords.shift();
      }
      var given = parts[1].split(' ').filter(function (x) { return x && !norm(x); });
      firstWord = validFirst(given[0]);
    } else s = parts[0] || '';
  }
  if (surnameFromComma === null) {
    words = s.split(' ').filter(function (x) { return !!x; });
    /* SURNAME-ONLY SHAPES ("Mr. Smith", "The Smith Family"): the one word left IS the surname.
       Without a title or household word a lone word is a first name. */
    var surnameOnly = false, hadThe = false;
    while (words.length && norm(words[0])) {
      if (!recorded) recorded = norm(words[0]);
      words.shift();
      surnameOnly = true;
    }
    if (words.length > 1 && bare(words[0]) === 'the') { words.shift(); hadThe = true; noInference = true; }
    while (words.length) {
      w = words[words.length - 1];
      if (HOUSEHOLD.hasOwnProperty(bare(w)) && words.length > 1) { words.pop(); surnameOnly = true; noInference = true; continue; }
      if (SUFFIXES.hasOwnProperty(bare(w)) || !/[A-Za-zÀ-ɏ]/.test(w)) { words.pop(); continue; }
      break;
    }
    if (!words.length) return needed;
    if (words.length < 2 && !surnameOnly) {
      /* "Family", "The Smiths": a household, not a first name. */
      if (hadThe || HOUSEHOLD.hasOwnProperty(bare(words[0]))) return needed;
      firstWord = validFirst(words[0]);
      if (!firstWord) return needed;
    } else if (words.length < 2) {
      lastWords = words;               /* "Mr. Smith", "The Smith Family": the one word is the surname */
    } else {
      i = words.length - 1;
      /* After a title the first word may itself be a particle: "Mr. Du Pienaar". */
      var floor = surnameOnly ? 0 : 1;
      while (i - 1 >= floor && PARTICLES.hasOwnProperty(bare(words[i - 1]))) i--;
      lastWords = words.slice(i);
      firstWord = i > 0 ? validFirst(words[0]) : null;
    }
  }
  /* An initial is not a name: "Lyle S." has no surname to say. */
  var last = null;
  if (lastWords && lastWords.length) {
    var core = lastWords.join('').replace(/\./g, '');
    if (/[A-Za-zÀ-ɏ]/.test(core) && !/^[A-Za-zÀ-ɏ]$/.test(core)) last = lastWords.join(' ');
  }
  if (last) last = lastNameCase(last.split(' '));
  /* 1. A title HSF has, and a surname: "Mrs. Smith". */
  if (recorded && last) {
    return { ok: true, salutation: recorded + ' ' + last, lastName: last, title: recorded, firstNameOnly: false, inferred: false };
  }
  /* 1b. NO title, a surname, and a first name that is OBVIOUSLY a man's or a woman's (owner rule
         2026-10-12): "Mr. Mercer", "Ms. Rimm". Marked `inferred`. */
  if (!recorded && last && firstWord && !noInference) {
    var g = HSF.obviousTitleFor(firstWord);
    if (g) return { ok: true, salutation: g + ' ' + last, lastName: last, title: g, firstNameOnly: false, inferred: true };
  }
  if (!firstWord) return needed;
  var nm = firstNameCase(firstWord);
  /* 2. A title HSF has and only a first name (owner rule 2026-10-03): Mrs./Ms./Miss read
        "Miss Nancy", Mr. reads "Mr. Cassius". */
  if (recorded) {
    var ft = (recorded === 'Mrs.' || recorded === 'Ms.' || recorded === 'Miss') ? 'Miss' : recorded;
    return { ok: true, salutation: ft + ' ' + nm, lastName: last, title: ft, firstNameOnly: true, inferred: false };
  }
  /* 3. No title anywhere and no obvious first name: the first name alone. Never "Mr." or "Ms." for an
        ambiguous, unlisted or initial-only name, or for a first name with no surname. */
  return { ok: true, salutation: nm, lastName: last, title: null, firstNameOnly: true, inferred: false };
};

/* The name part of a greeting, or null. `fullName` is the whole customer name as the order has it. */
HSF.greetName = function (title, fullName) {
  var a = HSF.customerSalutation(fullName, title);
  return a.ok ? a.salutation : null;
};
/* ", Mrs. Webb", ", Martha" or nothing, so a template reads "Good morning, Mrs. Webb.", "Good morning, Martha." or "Good morning." */
HSF.greetSuffix = function (d) {
  var n = HSF.greetName(d.title, d.name);
  return n ? ', ' + n : '';
};

/* HSF's public number, as the website gives it (highschoolfirewood.com: 404-698-1463). Customer-facing only. */
HSF.PUBLIC_PHONE = '(404) 698-1463';

/* WE PREFER CASH (cash-first-1, owner 2026-10-27: "Cash, cash, cash... It's the most important thing."). A customer text
   that says anything about paying leads with cash, on its own line (the server's functions/_lib/zelle.mjs cashLine, the
   same words). Zelle only where cash cannot work (they were not home and did not pay): ZELLE_FALLBACK.
   ZELLE GOES TO THE EMAIL, NEVER THE PHONE (pay-wood-1, owner 2026-10-25). The public number above is a VoIP line that
   Chase refuses as a Zelle ID: Zelle sent to it sits pending and is cancelled after 14 days. */
HSF.ZELLE_EMAIL = 'highschool.firewood@gmail.com';
HSF.cashLine = function (who) {
  return 'We prefer cash, paid to ' + (who || 'your driver') + ' once it\'s delivered.';
};
HSF.CASH_LINE = HSF.cashLine();
HSF.ZELLE_FALLBACK = 'We prefer cash. If cash won\'t work, you can Zelle ' + HSF.ZELLE_EMAIL + '.';
/* HOW WOULD YOU LIKE TO PAY? (pay-later-1, owner 2026-11-07: "When they send a text to these guys, they say, 'Hey, how
   would you like to pay? We can send you a QR code accordingly.'"). The driver's done text to a customer who did not pay
   at the door ends with this ask, cash first; whatever they answer, he sends that code (Help > Send a payment code). */
HSF.PAY_ASK = 'How would you like to pay? We prefer cash, but we can send you a Zelle or Venmo QR code.';
/* NOT HOME, PAYING LATER (owner 2026-11-07, Bowman and Alton: customers who want Venmo and were not home). Nobody is there
   to hand cash to, so this ask leads with Zelle and Venmo, not cash. */
HSF.payLaterAsk = function (notHome) {
  return (notHome ? 'Since you weren\'t home, Zelle or Venmo is easiest.' : 'Zelle or Venmo is easiest.') +
    ' How would you like to pay? We can send you a Zelle or Venmo QR code.';
};
/* The thank-you after the pay link went: no second ask, it points at the link text. */
HSF.payLinkSentLine = function (venmo) {
  return 'The ' + (venmo ? 'Zelle and Venmo details are' : 'Zelle details are') + ' in my earlier text.';
};

HSF.MESSAGES = {
  /* v4.6: sent only as a remote-start exception — the ETA segment appears
     only if the driver actually entered one; never a guessed time. */
  startingRoute: function (d) {
    return 'STARTING ROUTE | Driver: ' + d.driver + ' | First customer: ' + d.customer +
           (d.eta ? ' | ETA: ' + d.eta : ' | ETA: in the customer’s ETA text');
  },

  /* v4.4: Next ETA removed - the next stop's ETA is created at the START of
     that stop from live Maps/Waze, never guessed at the end of this one. */
  complete: function (d) {
    return 'COMPLETE | ' + d.customer + ' | ' + d.pkg +
           ' | Payment: ' + d.payment +
           ' | Review: ' + d.review +
           ' | Issue: ' + d.issue;
  },

  routeComplete: function (d) {
    return 'ROUTE COMPLETE | Driver: ' + d.driver +
           ' | Cash: $' + d.cash +
           ' | Checks: $' + d.checks +
           ' | Venmo: $' + d.venmo +
           ' | Zelle: $' + d.zelle +
           ' | Reviews expected: ' + d.reviews +
           ' | Issues: ' + d.issues +
           ' | Returning to: ' + d.returning;
  },

  helpReload: function (d) {
    return 'HELP/RELOAD NEEDED | Driver: ' + d.driver +
           ' | Location: ' + d.location +
           ' | Issue: ' + d.issue +
           ' | Requested decision: ' + d.decision;
  },

  /* Customer ETA text — sent from NAVIGATE / SEND ETA before driving (v4.4).
     The eta passed in already includes the +5 minute HSF customer buffer. */
  preArrival: function (d) {
    return 'Good ' + HSF.greetPart(d.partOfDay) + HSF.greetSuffix(d) + '. This is ' + d.driver +
           ' with High School Firewood. I am headed your way now and expect to arrive around ' + d.eta +
           '.\n\nI am looking forward to completing your delivery!' +
           /* cash-first-1: a stop that pays hears that we prefer cash, paid to the driver himself. */
           (d.pays ? '\n\n' + HSF.cashLine('me') : '');
  },

  /* Driver SOP, UNEXPECTED ABSENCE, ENOUGH INFORMATION */
  absentEnough: function (d) {
    return 'Good ' + HSF.greetPart(d.partOfDay) + HSF.greetSuffix(d) +
           '. I stopped by for your High School Firewood delivery but was not able to reach you.' +
           /* links-last-1 (owner 2026-10-31): a blank line between lines, so Messages keeps the spacing. */
           '\n\nI have enough information to place it where you requested, so I am going to go ahead and complete the delivery.' +
           '\n\nI will send you a video when I finish.';
  },

  /* Driver SOP, UNEXPECTED ABSENCE, NOT ENOUGH INFORMATION */
  absentNotEnough: function (d) {
    return 'Good ' + HSF.greetPart(d.partOfDay) + HSF.greetSuffix(d) +
           '. I stopped by for your High School Firewood delivery but was not able to reach you,' +
           ' and I do not have enough information to confidently access or place the wood.' +
           '\n\nI am going to continue to my next delivery so I do not hold up the route.' +
           '\n\nPlease let us know the best access and placement instructions, and we will get you taken care of.';
  },

  /* Driver SOP section 11, REVIEW REQUEST */
  reviewRequest: 'Would you be willing to leave a review today?',

  /* Driver SOP, absent-customer video */
  reviewRequestVideo: 'Would you be willing to leave a review?',

  /* Driver SOP section 7, AGENDA EXAMPLE */
  /* Owner 2026-10-15 (livefix-3-store-4): the five key points, one example. Not a script to memorize. */
  agendaExample: 'In order to make the best use of your time, I\'d love to show you to the truck and talk a little bit about the wood. ' +
    'Then I\'d love for you to show me where you want the wood. ' +
    'I\'ll do the stacking, and after you\'re 100% satisfied, we\'ll collect payment. We prefer cash. ' +
    'Does that work for you? Let me know if you have any questions.',

  /* Driver SOP, moisture demonstration: the SOP's own example wording, shown on the moisture step to say out
     loud (livefix-3-store-4). The same words as the reference card's quote. Owner 2026-10-20 (driver-parity-1): it says
     that other companies sell unseasoned wood and that we test so we can guarantee ours is seasoned. */
  moistureExample: 'We try to differentiate ourselves by showing you how we verify the firewood instead of just asking you to trust us. A lot of firewood companies sell wood that is not seasoned. We burn-test our batches and we check the moisture, so we can guarantee our wood is seasoned. Properly seasoned firewood should be around 20% moisture or less. Pick any piece you want. I’ll show you where to test it, and I want you to use the moisture meter yourself so you can see the reading.',

  /* NOT SPECIFIED BY EITHER SOP. Driver SOP section 12 requires a
     thank-you message but gives no wording. Editable draft. */
  thankYouDraft: function (d) {
    return 'Thank you' + HSF.greetSuffix(d) +
           '. Your High School Firewood delivery is complete. We appreciate your business and your support of our students.' +
           /* cash-first-1: Zelle only where cash did not happen (they did not pay at the door). */
           (d.unpaid ? '\n\n' + HSF.ZELLE_FALLBACK : '');
  },

  /* NOT SPECIFIED BY EITHER SOP. Used when a customer agrees to review
     and the driver sends the link. Editable draft. */
  reviewLinkDraft: function (d) {
    /* links-last-1 (owner 2026-10-31): the link goes alone on the last line, so it arrives as its own tap target. */
    return 'Thank you again' + HSF.greetSuffix(d) +
           '. Here is the link to leave a review for High School Firewood:\n\n' + d.link;
  },

  /* REFERRALS (owner 2026-10-20). Asked of a customer who has reviewed, in the owner's own words. No discount is
     offered. referral-any-1 (owner 2026-10-31): a driver who asked for a referral without a review (the owner told him
     not to ask for one, or they did not commit) records it too, with the same words. */
  referralAsk: 'Would you be willing to refer us to your friends? If so, we can send you our contact information.',

  /* THE REFERRAL QUESTION FOR A CUSTOMER WHO ALREADY REVIEWED: always asked at the door, never a second review ask.
     driver-flow-next-1 (owner 2026-10-25) asked it when they SAY they already left one ("Do you know anyone who might want
     firewood?"); review-ref-1 (owner Bray 2026-11-13/14: "Since we have the connection to the Google reviews, tell the guys
     'just ask for a referral instead of a review'") also asks it when HSF already KNOWS, and both use these words. The
     lead line is what the page says above them when HSF knows. */
  priorReviewLead: 'They already left us a review. Thank them for it and ask for a referral instead:',
  referralAskReviewed: 'Thank you so much for the review you left us! Do you know anyone else who could use firewood this winter?',

  /* THE THANK-YOU FOR A CUSTOMER WHO ALREADY REVIEWED (driver-flow-next-1, owner 2026-10-25): thanks for the delivery and
     for the review, and HSF's information to pass along. The sharing sentence is SHARE_ASK_TEXT's (Lyle's step-3 words,
     functions/_lib/referral-followup.mjs). Nothing about the driver, no "tell them who sent you", no discount (owner
     decision 2026-10-25). One blank line between lines, so it pastes clean. */
  reviewedThankYou: function (d) {
    var n = HSF.greetName(d.title, d.name);
    var topic = String(d.topic || '').trim().replace(/[.!?\s]+$/, '');
    var lines = ['Thank you' + (n ? ', ' + n : '') + '! Your High School Firewood delivery is complete.'];
    if (topic) lines.push('I enjoyed talking with you about ' + topic + '.');
    lines.push('Thank you for leaving us a review. It means a lot to our students.');
    lines.push('Thanks for supporting our students!');
    /* links-last-1 (owner 2026-10-31): our info last, the website alone on the very last line. */
    return lines.concat(HSF.MESSAGES.referralShareLines()).join('\n\n');
  },

  /* HSF'S INFO TO PASS ALONG, AS LINES (referral-any-1, owner 2026-10-31): the reviewed thank-you's own words, shared by
     it and by the plain thank-you when a customer said yes to referring friends (app.js composeThankYou). The phone,
     then the website alone on its own line. Nothing about the driver, no discount. */
  referralShareLines: function () {
    return ['If you have a friend or neighbor who could use some firewood, we\'d be grateful if you passed along our info:',
      HSF.PUBLIC_PHONE, 'highschoolfirewood.com'];
  },

  /* The note the customer shares (owner 2026-10-20): simply HSF's contact information. Nothing about the driver and
     nothing about a discount. One blank line between lines, so it pastes clean. */
  referralNote: function (d) {
    var n = HSF.greetName(d.title, d.name);
    return 'Hi' + (n ? ' ' + n : '') + '! Here\u2019s our contact information. Would you be willing to share this with a couple friends?\n\n' +
           'High School Firewood: local high school students delivering seasoned firewood, stacked where you want it.\n\n' +
           /* links-last-1 (owner 2026-10-31): the website alone on the last line, never mid-sentence. */
           'Call or text ' + HSF.PUBLIC_PHONE + ', or order online:\n\n' +
           'highschoolfirewood.com';
  }
};

HSF.DRAFT_NOTE = 'Not specified in the SOPs. Edit before sending.';

/* ---------------------------------------------------------------
   Searchable offline reference, derived from the Driver SOP.
   --------------------------------------------------------------- */
HSF.REFERENCE = [
  {
    id: 'job',
    title: 'Your job in one sentence',
    tags: 'purpose mission',
    body: [
      { t: 'quote', v: 'Deliver the correct visual amount, make the customer feel taken care of, protect the route, and complete every payment, review, photo, and update without creating unnecessary work for the operator.' }
    ]
  },
  {
    id: 'fivestar',
    title: 'What a great delivery looks like',
    tags: 'five star service quality customer care standard courtesy resolution',
    body: [
      { t: 'p', v: 'Almost every customer who is unhappy is unhappy about one of five ' +
        'things. Get these right and the review takes care of itself.' },
      { t: 'ul', v: [
        'THEY FEEL LOOKED AFTER. Greet them, use their name if you know it, and let them ' +
        'finish talking before you answer. If they think something is wrong, look at it with ' +
        'them and check it against the reference photo \u2014 do not argue with a customer.',
        'THEIR HOME IS RESPECTED. Watch the lawn, the drive and the beds. Leave the area ' +
        'cleaner than you found it, every time, not only when it looks bad.',
        'IT IS RIGHT THE FIRST TIME. Correct package, correct service, correct placement, ' +
        'correct amount. A second trip costs more than getting it right once.',
        'THEY UNDERSTAND WHAT HAPPENED. A short, plain explanation of what you delivered ' +
        'and what happens next. They should never have to work out what is going on.',
        'IT HAPPENS WHEN WE SAID. If you are going to be late, say so early. A customer told ' +
        'in advance is inconvenienced; a customer left waiting is annoyed.'
      ] },
      { t: 'p', v: 'Finish the whole thing before you leave. If something is outside what you ' +
        'can decide, call the Operator rather than improvising \u2014 a wrong customer or ' +
        'payment fact is much harder to unwind later than a phone call is to make now.' }
    ]
  },
  {
    id: 'speakup',
    title: 'Saying something early',
    tags: 'communication call operator problem question safety phone',
    body: [
      { t: 'ul', v: [
        'If you see a problem, say something. Early and small beats late and large, every time.',
        'If you are unsure, ask. Guessing about a customer, a price or a payment creates work ' +
        'for somebody else and is harder to fix afterwards.',
        'Answer quickly while you are working. The Operator is often holding a decision that ' +
        'depends on you.',
        'When you report something, say what happened, where, and what you need. ' +
        '\u201cSomething is wrong at Miller\u201d is not enough to act on.',
        'Phone only when you are safely parked. Nothing on this route is worth a wreck.',
        'If another driver is stuck and you can help, help.'
      ] }
    ]
  },
  {
    id: 'shift',
    title: 'Quick run: every shift',
    tags: 'start checklist equipment strap blower broom shirt find my location load offline resources',
    body: [
      { t: 'ul', v: [
        'Arrive clean-shaven, with no piercings, and customer-ready with a full tank, charged phone, charger, water, YOUR OWN gloves, proper footwear, YOUR OWN wheelbarrow, YOUR OWN tie-down strap, and one working cleanup tool: leaf blower OR broom. Bring weather gear as needed, and your own flashlight only if the route may run before sunrise-plus-30-minutes or after sunset.',
        'At the barn the Operator hands each working driver ONE HSF shirt, ONE HSF moisture meter and ONE HSF payment envelope. Confirm all three are physically in hand before departure, keep that assigned meter for the full route, put every cash and check payment in the envelope, and return all three after the shift. Shirt on; no visible earbuds around customers; no gum while interacting with customers.',
        'Share your live location with the operator’s designated phone in Apple Find My using “Until End of Day.” This is required for the shift.',
        'In Settings, run PREPARE FOR OFFLINE USE and CHECK OFFLINE RESOURCES: all six field resources (Freshman, Sophomore, and Junior package photos, plus the Google review, Venmo, and Zelle QRs) must show on your phone with no signal.',
        'You do not need to memorize the whole route before leaving. Each stop opens on NAVIGATE / SEND ETA and shows the full customer card — package, amount due, STACKED/DUMPED, placement, expected-home status, and review status — when you need it.',
        'If a stop says ASK FOR REVIEW, plan to ask. If it says ALREADY REVIEWED, do not ask that person again.',
        'At the barn the app tells you how to load, on the load screen. NO COUNT: fill the truck — you come back for more wood later, so nothing is counted; tap LOAD READY, then GO. COUNT FINAL LOAD (your last load of the day): count one total into the counter to the target the app shows, which already includes 5% extra; tap LOAD READY, then GO. Leftover wood comes home. Either way, stack the wood in the truck and strap the wheelbarrow securely. Every customer is still counted at their house.',
        'No routine start text is needed when the Operator sees you off at the barn — live location sharing and your first customer ETA text cover it. Starting away from the barn? Send the start notice from Start shift.'
      ] }
    ]
  },
  {
    id: 'twelve',
    title: 'Every delivery: 12 checks',
    tags: 'delivery steps order flow navigate eta buffer park driving',
    body: [
      { t: 'ol', v: [
        'Open the stop. It starts on NAVIGATE / SEND ETA: tap Waze or Google Maps, read the navigation arrival time, and enter it in the app.',
        'Send the customer their ETA text BEFORE you start driving. The app adds the +5 minute HSF customer buffer on purpose (navigation arrival 10:22 → the text says 10:27) so small delays never make you late. If the new ETA is 45+ minutes from what the customer was last told, call instead of relying on a text.',
        'Tap START DRIVING and follow navigation. Phone down while driving.',
        'Park safely a couple of houses before the stop, then tap I AM PARKED SAFELY. The service timer starts here — not before.',
        'Review the customer card while parked and confirm you have enough wood. If unsure, reload rather than risk an incomplete delivery.',
        'Determine whether the customer is present. Follow the absent-customer flow if needed.',
        'Confirm exact placement. Give the agenda in your own words. When the customer is present, complete the moisture demonstration before unloading whenever practical.',
        'Deliver and count carefully. Keep moving while talking, but protect your count.',
        'For Sophomore and Junior deliveries, step back and compare the finished delivery to the official reference photo. For a Senior, compare each Junior-sized section as you complete it. Add or remove wood until the visual result matches; if you truly cannot tell, be slightly generous rather than short.',
        'Stack or dump neatly, clean the area with the blower or broom you brought, and take the completion photo for the operator BEFORE the final customer conversation.',
        'Show the customer the finished result, explain a real way HSF went above and beyond, make reasonable adjustments, then collect payment. Record the payment method always; record the amount only if you actually verified it. Ask for the review unless this person already reviewed, or something went wrong that is not fixed yet (then tell the Operator, and HSF asks after it is put right). Ask everyone else the same way.',
        'Pull away, park safely out of the customer’s direct view, check payment, send the thank-you message, and send the COMPLETE update immediately. COMPLETE has no Next ETA — the next customer’s ETA is created when you open their stop on NAVIGATE / SEND ETA.'
      ] },
      { t: 'note', v: 'The COMPLETE message must be sent immediately after every delivery once you have pulled away and parked. The timestamp on this message is used to improve future route, travel, and delivery-time estimates.' }
    ]
  },
  {
    id: 'visual',
    title: 'Package visual standard',
    tags: 'freshman sophomore junior senior count photo generous 20 53 70 160 210 secondary normal wood standards current',
    body: [
      { t: 'current' },
      { t: 'quote', v: 'The count gets you close. The official package photo is the final VOLUME control for Sophomore and Junior deliveries. Customers are buying an amount of wood, not a shape. When uncertain, err slightly generous rather than short.' },
      { t: 'p', v: 'The photos are VOLUME/QUANTITY references \u2014 they show how much wood the package is, never an exact rack or stack shape you must reproduce. Customer racks and spaces can have a different height, width, or shape.' },
      { t: 'ul', v: [
        'Freshman: exactly 20 pieces. Count every piece. Photo is available as a reference but the exact count controls.',
        'Sophomore: about 53 pieces of secondary wood, the usual wood (about 70 when the order says normal wood). Count carefully, then compare the overall delivered VOLUME to the official Sophomore photo. If it looks materially short, add wood.',
        'Junior: about 160 pieces of secondary wood, the usual wood (about 210 when the order says normal wood). Count carefully, then compare the overall delivered VOLUME to the official Junior photo. If it looks materially short, add wood.',
        'Senior: complete as three Junior-sized sections. Compare each section\u2019s VOLUME to the Junior reference photo as you go.'
      ] },
      { t: 'p', v: 'Current package counts and public prices should be reconfirmed by the operator whenever wood size or website pricing changes. As of November 9, 2026, the website shows approximately 20 sticks for $49, 70 for $145, and 210 for $345 (a Senior is $1,299).' }
    ]
  },
  {
    id: 'absent',
    title: 'Customer is not there',
    tags: 'absent missing knock wait 5 minutes 8am video expected',
    body: [
      { t: 'note', v: 'If the customer told HSF ahead of time that they would not be home: do not knock, call, or wait. If the placement/access information is sufficient and safe, complete the delivery normally, record the absent-customer video, send the operator a finished photo, and update payment/review status.' },
      { t: 'h', v: 'If the absence was NOT expected' },
      { t: 'ol', v: [
        'Before 8:00 AM: do not knock or call unless the customer specifically expected contact. If you already have enough safe placement information, complete the delivery quietly. If you do not have enough information, move on and update the customer and operator.',
        'At or after 8:00 AM: knock first. If there is no answer, call once.',
        'Wait up to 5 minutes. Use the time to re-check placement notes and access.',
        'Send a text telling the customer exactly what you are about to do.',
        'If placement and access are clear, proceed with the delivery. You do not need to wait longer.',
        'If placement or access is not clear enough to be confident, do not guess. Continue the route, notify the operator, and tell the customer what information is needed to complete the delivery.'
      ] },
      { t: 'p', v: 'Absent payment: customers are not required to prepay. If the delivery is completed and payment is still outstanding, report Payment: UNPAID $[AMOUNT] in the COMPLETE update. The operator owns follow-up.' }
    ]
  },
  {
    id: 'access',
    title: 'Access judgment',
    tags: 'gate fence lock key code backyard property damage',
    body: [
      { t: 'ul', v: [
        'If the customer already authorized a backyard or gated placement and the gate is unlocked or normally accessible, use reasonable judgment and proceed.',
        'You may try another obvious, safe access path around the property when appropriate.',
        'Never force a gate, climb a fence, damage property, or bypass a lock. If a key, code, or special access is required and you do not have it, contact the customer and operator and move on if necessary.',
        'If you are unsure whether it is too early, whether the placement is appropriate, or whether the operator may know extra details, call the operator.'
      ] }
    ]
  },
  {
    id: 'video',
    title: 'Absent-customer video',
    tags: 'video 30 60 seconds moisture review',
    body: [
      { t: 'ul', v: [
        'Aim for roughly 30 to 60 seconds. Speak naturally. This is not a script-reading exercise.',
        'Show the finished delivery and where it was placed.',
        'Demonstrate the moisture meter on camera. Explain that properly seasoned firewood should be under 20% moisture and that HSF also burn-tests batches.',
        'Explain one or two real ways you went above and beyond on this delivery, such as neat stacking, raising wood off the ground, cleanup, organizing older wood, or making sure the visual amount met the package standard.',
        'Thank the customer. After sending the video, ask one plain question: “Would you be willing to leave a review?”',
        'If the customer says yes while you are driving, pull over at the next safe opportunity and send the review link promptly.'
      ] }
    ]
  },
  {
    id: 'dumped',
    title: 'Dumped orders and the 2.5% discount',
    tags: 'dump stacking discount price 2.5 141.37 336.37 106.27 287.62',
    body: [
      { t: 'ul', v: [
        'The 2.5% no-stacking discount applies only when the customer selected dumping/no stacking before the delivery.',
        'The operator should give you the exact amount due and clearly mark the stop DUMPED. Collect the amount shown on the route.',
        'At current prices, a preselected dumped Sophomore would normally show $141.37 instead of $145, and a dumped Junior would normally show $336.37 instead of $345. These are the same figures the website quotes the customer. Prices may change, so the route total controls.',
        'If a customer paid/ordered for stacking and changes to dumping after you arrive, do the neat dump but do not create a new 2.5% discount.',
        'If a customer selected dumping in advance but then asks for stacking, the price becomes the current full stacked price. Record the change in the app — the Operator gets the update automatically; no prior approval is needed.',
        'Do not bring up the discount unnecessarily. Explain it only if the customer asks or the service choice changes.'
      ] }
    ]
  },
  {
    id: 'custom',
    title: 'Custom orders',
    tags: 'custom order formula rate stacking stop count',
    body: [
      { t: 'ul', v: [
        '\u201CFill my space\u201D and \u201Ckeep stacking until I say stop\u201D are the same custom service. Count every load while you fill.',
        'Anything the customer saw on the website was an estimate. The app produces the exact on-site total \u2014 and only once the customer says STOP / the space is filled.',
        'Never calculate the pricing formula by hand. The app does the math; you record the count.',
        'If the customer then wants more or less, adjust the count \u2014 the total recalculates automatically.',
        'Pre-selected dumped custom orders get the 2.5% applied automatically after the normal total. No discount is ever created at the door.',
        'Normal package changes (upgrade, downsize, switch to custom) are recorded in the app \u2014 no prior Operator approval. Call only if the price is genuinely unusual or unclear.'
      ] }
    ]
  },
  {
    id: 'before',
    title: 'Before each customer',
    tags: 'navigate eta buffer park review card enough wood reload 45 minutes',
    body: [
      { t: 'ul', v: [
        'Open the stop before you drive. It starts on NAVIGATE / SEND ETA: tap Waze or Google Maps, read the navigation arrival time, and enter it.',
        'Send the customer their ETA text before driving. The app adds the +5 minute HSF customer buffer intentionally — navigation arrival 10:22 means the text says 10:27 — so small delays never make you late.',
        'Tap START DRIVING and follow navigation with the phone down.',
        'Park safely a couple of houses before the stop, then tap I AM PARKED SAFELY. The service timer starts at that tap.',
        'Review the customer card while parked: name, phone, address, package/custom order, amount due, payment method if known, review status, placement, stacking/dumping, expected-home status, and special notes.',
        'Check that enough wood remains. If unsure, reload rather than risk an incomplete delivery.'
      ] },
      { t: 'note', v: 'If the new arrival time is 45 minutes or more from the time the customer was most recently told, call the customer before driving — the app warns you on the NAVIGATE screen. A delivery-date change can normally be handled and confirmed by text; call only if it is urgent, unclear, or not resolvable by text.' }
    ]
  },
  {
    id: 'present',
    title: 'Customer-present delivery',
    tags: 'greeting agenda placement script',
    body: [
      { t: 'ul', v: [
        'Greet the customer, confirm exact placement, and take control of the process naturally.',
        'Agenda concepts: placement first, random moisture test, quick explanation of seasoning/burn test, complete delivery, show final result, make reasonable changes, then payment and review.',
        'Do not force a memorized script if the customer is already leading the conversation. Cover the concepts confidently.'
      ] }
    ]
  },
  {
    id: 'moisture',
    title: 'Moisture and burn-test explanation',
    tags: 'moisture meter 20% seasoned burn test rain customer uses meter differentiator',
    body: [
      { t: 'ul', v: [
        'When the customer is present, complete the moisture test before unloading whenever practical.',
        'The customer chooses a random already-split seasoned piece and PERSONALLY uses the HSF moisture meter with your guidance — show them where to test; they take the reading themselves. Never create a fresh-splitting step at the customer’s house.',
        'Explain that properly seasoned firewood should generally be around 20% moisture or less, and that HSF also burn-tests batches as an additional check.',
        'This is how HSF differentiates itself: we verify seasoning in front of the customer instead of asking them to trust the claim.',
        'If a piece reads high, consider recent rain/surface moisture, remove that piece from the delivery, and let them test another piece. This should be rare.',
        'If it is raining, keep the customer comfortable and explain that rain can temporarily affect surface readings.'
      ] },
      { t: 'quote', v: 'EXAMPLE WORDING — NOT A MEMORIZED SCRIPT: “We try to differentiate ourselves by showing you how we verify the firewood instead of just asking you to trust us. A lot of firewood companies sell wood that is not seasoned. We burn-test our batches and we check the moisture, so we can guarantee our wood is seasoned. Properly seasoned firewood should be around 20% moisture or less. Pick any piece you want. I’ll show you where to test it, and I want you to use the moisture meter yourself so you can see the reading.”' }
    ]
  },
  {
    id: 'connection',
    title: 'Customer connection',
    tags: 'conversation topics school sports',
    body: [
      { t: 'ul', v: [
        'Customers are supporting high school students as well as buying firewood. Be friendly and interested.',
        'Good topics include school, sports, college plans, goals, why you work for HSF, and how HSF started.',
        'Ask questions and remember one detail you can naturally mention later.',
        'Keep moving while talking. Protect your count.',
        'Avoid divisive, inappropriate, or overly personal topics.'
      ] }
    ]
  },
  {
    id: 'stacking',
    title: 'Stacking, dumping, and cleanup',
    tags: 'stack dump cleanup blower broom old wood 15 minutes 25 minutes',
    body: [
      { t: 'ul', v: [
        'Make the stack look best from the customer’s normal viewing angle. Align visible faces and build a stable, intentional shape.',
        'When stacking directly on the ground, use support pieces underneath when practical so the main stack is raised.',
        'Ask whether older seasoned wood should be moved to the front/top. You may do less than 15 minutes of old-wood moving without calling.',
        'A dumped order still needs one consolidated, clean pile. Pick up pieces that bounce or roll away.',
        'Leave the area better than you found it. Use the blower or broom you brought to clean loose bark, chips, dirt, and debris from the stack area, unloading area, and path where appropriate.',
        'Call before agreeing to a request that adds more than 25 minutes.'
      ] }
    ]
  },
  {
    id: 'payment',
    title: 'Completion, payment, and review',
    tags: 'payment cash check venmo zelle unpaid review referral bonus 5 dollars photo',
    body: [
      { t: 'ul', v: [
        'Before getting the customer, compare Sophomore/Junior work to the correct package photo and adjust it.',
        'Take one attractive completion photo in the normal Camera app and text it to the Operator at (404) 555-0188. No signal? Mark it PHOTO PENDING and send when you have bars.',
        'Show the finished result, describe a real above-and-beyond step, ask if the customer is satisfied, and make reasonable changes.',
        'We prefer cash: ask for cash first. Check payable to High School Firewood, Venmo, and Zelle only if they have no cash. Use only the exact Venmo/Zelle recipient information given by the operator; never guess.',
        'ZELLE GOES TO highschool.firewood@gmail.com, NEVER OUR PHONE NUMBER. A Zelle sent to our phone number sits pending and the bank cancels it after 14 days. Show the customer the Zelle code (it is that email) or have them type the email. If they already sent it to the phone number, tell the owner.',
        'Do not count cash in front of the customer. Cash and checks go straight into the HSF payment envelope. For Venmo or Zelle, note the payer name and amount and make sure the customer used the exact HSF recipient shown in the route/resources (Zelle: highschool.firewood@gmail.com, never the phone number). If payment is not clearly completed, report UNPAID rather than guessing.',
        'The payment method is always recorded. The amount is recorded only if you actually verified it — if a Venmo/Zelle amount was not clearly confirmed, leave the amount blank and the app flags it for the operator honestly. UNPAID always reports the amount due.',
        /* OS1 (owner correction): one neutral rule for everybody. Choosing whom to ask by how
           happy they seemed is review gating, which Google prohibits. */
        'Three cases, and only three. ALREADY REVIEWED (the app says so, or they tell you): do not ask; ' +
        'thank them for the review and ask for a referral instead (review-ref-1). SOMETHING WENT WRONG AND IS NOT FIXED: do not ' +
        'ask yet; tell the Operator so it is put right, and HSF asks after that. EVERYONE ELSE: ' +
        'ask, the same plain way, whatever you think they will say.',
        'Never ask for stars or a rating, and never ask a customer to mention you or anyone by name.',
        'If you skip the review request, use Review: NOT ASKED and explain the reason in Issue.',
        /* referral-any-1 (owner 2026-10-31). */
        'Asked for a referral, instead of the review or as well? On the review page tap I asked for a referral and record what they said. If they said yes, your thank-you text carries our phone number and website to pass along (you can turn it off).',
        'Only a confirmed review by the SAME person suppresses asking that person again \u2014 thank them instead. Someone else at the same address who has not personally reviewed still gets asked. If uncertain, ask.',
        'HSF credits a review bonus only when a genuine review names you on its own. It is never something to ask a customer for.'
      ] }
    ]
  },
  {
    id: 'after',
    title: 'After pulling away',
    tags: 'pull away park complete thank you next stop no next eta',
    body: [
      { t: 'ul', v: [
        'Pull a few houses away and park before touching the phone.',
        'Check cash/check and confirm Venmo or Zelle payer information if applicable (Zelle went to highschool.firewood@gmail.com, not the phone number). Record the amount only if you actually verified it.',
        'Send the thank-you message.',
        'Send the COMPLETE update immediately. Do not wait until several deliveries are finished. COMPLETE has no Next ETA.',
        'Open the next stop — it starts on NAVIGATE / SEND ETA, where you review the next customer, confirm enough wood remains, and send their ETA before driving.'
      ] }
    ]
  },
  {
    id: 'calls',
    title: 'When to call the operator',
    tags: 'call operator exception help escalate refund discount upset',
    body: [
      { t: 'ul', v: HSF.CALL_OPERATOR_REASONS },
      { t: 'note', v: 'Do not independently offer a discount, promise a refund or replacement, promise a future delivery, or give away a major extra quantity.' }
    ]
  },
  {
    id: 'speed',
    title: 'Speed without lowering quality',
    tags: 'speed time targets planning minutes',
    body: [
      { t: 'ul', v: [
        'Remove wasted time, not customer-service steps.',
        'Park close to the work area when practical and plan the wheelbarrow path before unloading.',
        'Carry the largest safe, repeatable amount. You do not need to force 70 pieces at once.',
        'Count correctly the first time. If you lose the count, restart rather than guess.',
        'Clean once at the end instead of repeatedly stopping.',
        'Do not stand around after the customer interaction is complete.',
        'Never sacrifice the correct visual amount, cleanup, payment check, completion photo, review handling, or COMPLETE update just to save a few minutes.'
      ] },
      { t: 'table', v: HSF.SPEED_TARGETS }
    ]
  },
  {
    id: 'endroute',
    title: 'End of route',
    tags: 'end route complete return shirt equipment cash closeout',
    body: [
      { t: 'ul', v: [
        'Return the HSF shirt, moisture meter, and any other HSF equipment. Hand in the payment envelope with the cash and checks in it.',
        'Return ANY EXTRA HSF FIREWOOD to the barn/load point. Never leave HSF route wood in a personal truck overnight unless the Operator directs otherwise. Not returning to the barn? Follow the assigned return/hand-off instructions on the End route screen.',
        'Turn in cash/checks and confirm Venmo/Zelle payer names and amounts.',
        'Make sure the operator has all completion photos.',
        'Report any complaint, damage, payment issue, reload problem, or unpaid delivery.',
        'Share one useful observation about what confused you, slowed you down, or could improve the SOP.',
        'Location sharing may end when the shift is complete. “Until End of Day” will also end automatically.'
      ] }
    ]
  },
  {
    id: 'appearance',
    title: 'Appearance and equipment',
    tags: 'shirt earbuds gum clothing flashlight strap',
    body: [
      { t: 'ul', v: [
        'Wear the HSF shirt provided by the operator and return it after every shift. HSF also gives you the moisture meter and the payment envelope: have both with you on every route.',
        'Comfortable shorts/pants, layers, hats, rain gear, and work-appropriate clothing are fine.',
        'No visible earbuds around customers.',
        'Do not chew gum while interacting with customers.',
        'Required (yours to bring): truck with full tank, YOUR OWN wheelbarrow, YOUR OWN tie-down strap, YOUR OWN gloves, proper footwear, charged phone, charger, water, weather gear, and one working cleanup tool: leaf blower OR broom. Arrive clean-shaven, with no piercings, and customer-ready. Without your strap and cleanup tool, you do not leave on the route.',
        'Bring YOUR OWN flashlight only when the Operator-coordinated route starts before about 30 minutes after sunrise or may continue after sunset. Normal daylight routes do not need one.'
      ] }
    ]
  },
  /* THE RESILIENCE SECTION (5.0H.52, Part 20).
   *
   * Every other section here says what a good delivery looks like. This one
   * says what to do when the SOFTWARE is the thing that is wrong — which, on
   * the one Saturday it happens, is the only section a driver will search for.
   *
   * Its content is the Driver column of `HSF_DEGRADATION_MATRIX.md`, said in
   * the second person. If that table changes, this changes with it; the
   * governance gate holds them together. */
  {
    id: 'notworking',
    title: 'If the app is not working',
    tags: 'offline no signal broken app phone location map error stuck help resilience',
    body: [
      { t: 'note', v: 'The route is on your phone. None of this stops the delivery.' },
      { t: 'ul', v: [
        'NO SIGNAL: keep working exactly as normal. Loads, customers, deliveries, ' +
          'payments and completion all work with no bars at all. Everything you ' +
          'recorded sends itself the moment a bar comes back. Do not re-enter anything.',
        'THE APP WILL NOT LOAD AT ALL: close it and open it again. If it still ' +
          'will not, you already have the day — the stops, the addresses and the ' +
          'amounts are what you were sent. Call the Operator and finish the route.',
        'LOCATION SAYS IT IS OFF OR DELAYED: nothing to fix on the road. It is a ' +
          'convenience for the Operator, never the route. Keep tapping arrived, ' +
          'delivered and paid — that is what the business actually runs on.',
        'A STOP LOOKS WRONG (wrong wood, wrong money, wrong address): do not ' +
          'guess and do not adjust the price yourself. Call the Operator.',
        'THE DAY CHANGED WHILE YOU WERE OUT: your phone will pick up the new ' +
          'version when it next has signal, and it will say so. Finish the ' +
          'customer in front of you first — a delivery already started is never ' +
          'taken off you.',
        'YOU RECORDED SOMETHING TWICE: it is counted once. HSF ignores a repeat ' +
          'of the same event rather than double-counting it.'
      ] },
      { t: 'note', v: 'The one thing that is never a software problem: a customer ' +
        'in front of you. Deliver the wood, record it, and tell the Operator afterwards.' }
    ]
  },
  {
    id: 'firstshift',
    title: 'Before your first solo shift',
    tags: 'training reviews practice supervision',
    body: [
      { t: 'ul', v: [
        'Read at least 15 HSF customer reviews so you understand what customers value.',
        'Practice the agenda concepts, seasoning explanation, payment flow, review request, absent-customer video, and call-the-operator rules.',
        'Complete at least one full delivery correctly with supervision and continue training until the operator is comfortable.',
        'Know where the offline SOP and resource images are stored on your phone.'
      ] }
    ]
  }
];
