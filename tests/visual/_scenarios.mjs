/* THE VISUAL STATE MATRIX — what each screen is supposed to prove.
 *
 * Kept apart from the harness so the LIST is readable as a document: this is
 * the answer to "which states of this product has anybody actually looked at?"
 *
 * Every entry carries three things beyond its fixture:
 *
 *   `proves` — one or two lines saying what a person should check. A screenshot
 *   with no claim attached is decoration.
 *
 *   `source` — PRODUCTION or SYNTHETIC. Non-negotiable, and it is the reason
 *   this field exists at all: local screenshots showing "CURRENT WEBSITE orders
 *   are NOT reaching this app" and "no road data" were read as production
 *   emergencies and cost a session. A test database has never been polled by
 *   the bridge and a laptop has no Maps secret. Both warnings were correct
 *   about the laptop and meaningless about HSF.
 *
 *   `fixture_note` — when a state is deliberately degraded, WHICH fixture made
 *   it so, printed in the caption. "SYNTHETIC — ESTIMATED ROAD FALLBACK" can
 *   never be mistaken for production being down.
 */

export const OPERATOR_STATES = [
  { id: '01-caught-up', title: 'Caught up',
    proves: 'Nothing needs Harlan. The empty state is calm, not blank, and the ' +
            'tab badge is hidden rather than showing a zero.' },
  { id: '02-new-order', title: 'A new order, shaped like a real website order',
    proves: 'One order arrives and produces exactly one obligation: acknowledge ' +
            'it. The customer, the package and the price read as a person would ' +
            'say them.' },
  { id: '03-todays-work', title: "Today — the list of what needs a person",
    proves: 'Every card is a decision somebody has to make. The badge equals ' +
            'the number of them, decided by the server, not by what fitted.' },
  { id: '04-whos-driving', title: "Who's driving",
    proves: 'Before anybody is assigned, the day says what it is waiting for.' },
  { id: '05-road-aware', title: 'A road-aware Saturday, planned',
    proves: 'A COMPLETED plan: every driver named, every package priced, every ' +
            'expected arrival and finish on screen, and nothing labelled "of work".',
    fixture_note: 'SYNTHETIC — 10 orders, 2 measured trucks' },
  { id: '07-recommended-plan', title: "HSF's plan for the day",
    proves: 'The summary and the driver cards are one plan: drivers used equals ' +
            'route cards, orders equals deliveries, reloads equals reload steps.' },
  { id: '09-one-reload', title: 'A driver with a barn reload',
    proves: 'The reload is a step on the route with its times beside it — back ' +
            'at, leaves at — and is NOT drawn as a problem.' },
  { id: '10-windows', title: 'Customers with promised times',
    proves: 'Each promise in the customer’s own words, beside the arrival and ' +
            'finish the plan expects.' },
  { id: '12-no-capacity', title: 'A truck nobody has measured',
    proves: 'The plan refuses to claim it fits, and names the repair.' },
  { id: '15-oversubscribed', title: 'More customers than the day holds',
    proves: 'A recommendation naming who to move and why — never a list of ' +
            'failures, and never the word cancelled.' },
  { id: '17-orders', title: 'Orders on this day',
    proves: 'Every order once, with who is carrying it and what it is worth.' },
  { id: '21-bring-load', title: 'The owner is bringing a load',
    proves: 'ONE time-bound obligation on TODAY — not one card per customer ' +
            'after it, and not a normal barn reload.' },
  { id: '30-money', title: "This day's money",
    proves: 'Revenue, what is at risk, and wages — labelled as revenue after ' +
            'estimated driver wages, never as profit.' },
  { id: '35-demand', title: 'Wood and pricing',
    proves: 'How much wood is going out. NO purchase quantity and NO price ' +
            'recommendation, because HSF counts neither.' },
  { id: '22-reload-moved-card', title: 'Route card — a reload moved off the barn',
    proves: 'The card names the place, says when the driver is expected there, ' +
            'and states that the owner is bringing that load; later reloads stay ' +
            'at the barn.',
    fixture_note: 'SYNTHETIC — fabricated coordinates for the reload point' },
  { id: '36-map-planned', title: 'REAL MAP — all drivers',
    proves: 'A street map with every driver’s actual road route following real ' +
            'roads, stops numbered within each driver’s route, the barn and every ' +
            'reload on the line. No straight lines, no schematic.',
    fixture_note: 'SYNTHETIC customers at public addresses in the HSF service area — real roads' },
  { id: '37-map-selected-driver', title: 'REAL MAP — one driver selected',
    proves: 'The selected driver’s route is emphasised and the map fits to it; ' +
            'the other driver stays visible, dimmed.',
    fixture_note: 'SYNTHETIC customers at public addresses — real roads' },
  { id: '38-map-stop-selected', title: 'REAL MAP — a customer stop selected',
    proves: 'Customer, package and price, the promise, and the expected ' +
            'arrival–finish, from the same plan the route card shows.',
    fixture_note: 'SYNTHETIC customers at public addresses — real roads' },
  { id: '39-map-barn-reload', title: 'REAL MAP — barn reload on the road route',
    proves: 'The road route physically returns to the barn between loads; the ' +
            'reload is a waypoint of the line and a step on the route card.',
    fixture_note: 'SYNTHETIC customers at public addresses — real roads' },
  { id: '40-map-custom-reload', title: 'REAL MAP — custom reload on the road route',
    proves: 'The road route goes to the chosen reload point instead of the barn ' +
            'for that one load only; every other reload stays at the barn; ' +
            'exactly one owner obligation.',
    fixture_note: 'SYNTHETIC customers at public addresses — real roads' }
  ,
  { id: '03-intake-broken', title: 'Intake genuinely broken',
    proves: 'When orders really are not arriving, it is CRITICAL and says which ' +
            'sheet. This is the state the false alarms of 5.0H.48 imitated.',
    fixture_note: 'SYNTHETIC — sources marked stale on purpose' },
  { id: '06-degraded-road', title: 'A Saturday with no road data',
    proves: 'ONE warning, not six. The plan is still produced and says its ' +
            'timings are estimated.',
    fixture_note: 'SYNTHETIC — no Maps key on this machine' },
  { id: '11-narrow-window', title: 'A promise the day can only just keep',
    proves: 'Arrival AND finish both inside the window, and the screen shows both.' },
  { id: '16-address-problem', title: 'An order with no address',
    proves: 'The order stays real; the plan names the address problem and the repair.' },
  { id: '18-approved-day', title: 'An approved day',
    proves: 'The routes are frozen, the cards say APPROVED, and the editing ' +
            'controls are gone.' },
  { id: '20-driver-not-ready', title: 'A driver who is not ready',
    proves: 'Named, with what is missing — without burying the route.' },
  { id: '25-cancellation', title: 'A customer cancels',
    proves: 'The day re-reads correctly and nothing silently disappears.' },
  { id: '27-late-order', title: 'An order arrives after the day is planned',
    proves: 'It is on the day and visibly unassigned rather than lost.' },
  { id: '31-expenses', title: 'Expenses',
    proves: 'What the day cost, entered by a person, never inferred.' },
  { id: '33-past-delivery', title: 'Record a past delivery',
    proves: 'A delivery that happened off-app can still be recorded.' },
  { id: '34-data-backup', title: 'MORE — data and backup',
    proves: 'Where the data lives and how to get it out.' },
  { id: '37-map-selected-driver', title: 'Map — one driver selected',
    proves: 'Selecting a driver emphasises their day; the others stay visible as ' +
            'context rather than vanishing.' },
  { id: '40-map-unavailable', title: 'Map — no street map configured',
    proves: 'ONE line. No schematic, no dashed lines, no essay. The route list ' +
            'below is untouched and SEND still works.' }
];

export const DRIVER_STATES = [
  { id: '01-no-route', title: 'No route yet',
    proves: 'Says so plainly and does not pretend to have a day.' },
  { id: '02-route-available', title: 'A route is ready',
    proves: 'The day at a glance: how many stops, and the first one.' },
  { id: '03-load-one', title: 'Load 1 at the barn',
    proves: 'What goes on the truck, in packages, for this load only.' },
  { id: '04-next-customer', title: 'The next customer',
    proves: 'Name, address, what they ordered, what they owe.' },
  { id: '05-customer-timing', title: 'A customer with a promised time',
    proves: 'The promise in the customer’s words.' },
  { id: '06-arrived', title: 'Arrived and serving',
    proves: 'One obvious next action, big enough for gloves.' },
  { id: '07-complete', title: 'A delivery completed',
    proves: 'What was collected, and what is left of the day.' },
  { id: '08-reload', title: 'Back to the barn to reload',
    proves: 'Drawn as the ordinary next step of the route.' },
  { id: '09-offline', title: 'Offline',
    proves: 'The route still works and the outbox says what is waiting.' },
  { id: '10-end-route', title: 'End of the route',
    proves: 'The day closes with what was delivered and what came back.' }
  ,
  { id: '05-load-detail', title: 'The load, in packages',
    proves: 'What goes on the truck for THIS load only.' },
  { id: '06-reload-instruction', title: 'Back to the barn to reload',
    proves: 'The reload is the next action, not the next customer.' },
  { id: '07-custom-reload', title: 'Reload somewhere other than the barn',
    proves: 'GO TO RELOAD and the address. One next action, no explanation of why.' },
  { id: '11-offline', title: 'Offline',
    proves: 'The route still works and the outbox says what is waiting.' },
  { id: '12-about', title: 'Build and cache version',
    proves: 'The driver can tell somebody exactly which build they are on.' }
  ,
  /* THE DRIVER DAY (tests/visual/driver-scenarios.mjs). One real approved day,
     walked through the real controls in order. Ids here are unique on purpose:
     capture() names the PNG after the id, so a duplicate id is a silently
     overwritten screenshot. */
  { id: '03-route-downloaded', title: 'The route, downloaded',
    proves: 'Every stop on the list once, the first one named and marked Next, ' +
            'later stops by address only, and the panel saying when it last checked.' },
  { id: '04-load-one', title: 'Load 1 at the barn',
    proves: 'Only load 1\u2019s customers, in packages and pieces, the fit against ' +
            'the driver\u2019s own capacity, and where the next load is picked up.' },
  { id: '05-leave-barn', title: 'Leaving the barn',
    proves: 'Every required item confirmed through the real buttons, the server ' +
            'agrees, and LEAVE THE BARN is finally tappable.' },
  { id: '06-next-customer', title: 'The next customer',
    proves: 'One action: go to the first customer, by name.' },
  { id: '07-hard-window', title: 'A customer with a promised time',
    proves: 'The promise in the customer\u2019s words, where the wood is loaded.' },
  { id: '08-parked', title: 'Parked at the customer',
    proves: 'Name, address, what they ordered, what they owe, and the promise \u2014 ' +
            'with the quick tools one tap away.' },
  { id: '09-service', title: 'Counting the delivery',
    proves: 'One decision per screen: the count against the package target.' },
  { id: '10-complete-stop', title: 'A delivery completed',
    proves: 'What was collected, the COMPLETE message, and the server has it.' },
  { id: '11-return-to-barn', title: 'Back to the barn to reload',
    proves: 'With the truck empty, the next action is the barn \u2014 not a driveway.' },
  { id: '12-barn-reload', title: 'The reload on the route list',
    proves: 'The barn trip is a step between the loads, in the order it happens.' },
  { id: '13-custom-reload', title: 'Reload somewhere other than the barn',
    proves: 'GO TO RELOAD and the address. One next action, no explanation of why.' },
  { id: '14-load-two', title: 'Load 2, reloaded',
    proves: 'Only this load\u2019s customers; it starts at the reload, not a customer.' },
  { id: '15-offline', title: 'Offline',
    proves: 'The route still works and the panel says it is using the last download.' },
  { id: '16-outbox', title: 'Outbox with work waiting',
    proves: 'Machine updates queued and human messages pending, both counted honestly.' },
  { id: '17-reconnected', title: 'Reconnected',
    proves: 'Everything queued went up on its own; the server shows the stop complete.' },
  { id: '18-route-update', title: 'The Operator changed the route',
    proves: 'The update is offered, never applied silently; started work is kept.' },
  { id: '19-accepted-update', title: 'The update accepted',
    proves: 'The cancelled stop is gone, the started stop is untouched, the list ' +
            'matches the server.' },
  { id: '20-payment', title: 'Payment',
    proves: 'The amount due from the approved order, and how they paid.' },
  { id: '21-review', title: 'Asking for the review',
    proves: 'QR first, the sentence to say, and what happened after asking.' },
  { id: '22-end-route', title: 'End of the route',
    proves: 'The day closes with the money collected, by method, and the return checklist.' },
  { id: '23-problem', title: 'Call the operator',
    proves: 'The number is one tap, the reasons are listed, and the driver never ' +
            'decides a discount alone.' },
  { id: '24-about', title: 'Build and cache version',
    proves: 'The driver can tell somebody exactly which build and cache they are on.' }
];
