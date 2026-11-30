# HSF Dispatch System

The software that runs High School Firewood, a firewood delivery business in Georgia where the delivery crew are high school students. It takes orders, plans each delivery day, sends drivers their routes, and keeps track of what every customer owes and has paid.

I built it with AI coding tools, mainly Claude Code.

## What is in it

- **Operator app**: the owner's phone app. Orders, the day plan, which drivers and trucks go out, money owed and paid, reviews and follow-ups.
- **Driver app**: each driver's route, barn loading steps, stops, and a record of every delivery, payment and photo. It keeps working offline and syncs when the phone has signal.
- **Harry**: the AI assistant that texts customers and coordinates drivers. The texting layer Harry works through is in this repo; the assistant itself runs separately.

## Stack

Cloudflare Workers (Pages Functions) and Cloudflare D1 (SQLite). Plain JavaScript, no framework. SMS goes through Quo (OpenPhone). Order intake comes from Google Forms and Sheets through an Apps Script bridge.

## Where to start reading

| Area | Files |
| --- | --- |
| API endpoints | `functions/api/operator/`, `functions/api/driver/`, `functions/api/quo/` |
| Auth | `functions/_lib/auth.mjs`, `functions/_lib/guard.mjs` |
| Routing and the day plan | `functions/_lib/optimizer/`, `functions/_lib/rolling-dispatch.mjs`, `functions/_lib/route-repair-auto.mjs`, `functions/_lib/plan-authority.mjs` |
| Texting (Harry's layer) | `functions/_lib/quo-send.mjs`, `functions/_lib/quo-inbox.mjs`, `functions/_lib/message-queue.mjs`, `functions/_lib/sender-identity.mjs`, `functions/api/quo/webhook.js` |
| Driver app | `index.html`, `app.js`, `driver-shared.mjs`, `driver-sync.mjs`, `event-queue.mjs`, `service-worker.js` |
| Operator app | `operator/operator.js`, `operator/index.html` |
| Money | `functions/_lib/money-truth.mjs`, `functions/_lib/split-pay.mjs`, `functions/_lib/comp-payments.mjs` |
| Database | `migrations/` (every schema change, in order) |
| Tests | `tests/backend/` (Node), `tests/browser/` (headless Chrome against a local dev server) |

## By the numbers

- 1,050 commits from August 30 to November 29, 2026
- 163 API endpoints
- 140+ database tables
- 570+ automated test files

## About the data

All customer and crew data in this repository is fictional. Real names, phone numbers, addresses and IDs were replaced throughout the history before it was made public, and internal notes and screenshots were removed.

## License

Copyright (c) 2026 Joseph Bray Holcomb. All rights reserved. The code is public to read, not to reuse. See `LICENSE`.
