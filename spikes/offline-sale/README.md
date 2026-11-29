# Offline Sale Spike

This is an isolated technical proof of concept, **not an inventory application or production database**. It uses fictional data and SQLite schemas created only inside the tests. The existing browser demo remains separate.

## Run

From the project root, with Node.js 24 or later:

```sh
npm install
npm test
npm run typecheck
npm run test:coverage
```

The spike uses Node's built-in `node:sqlite` API. Its compatibility with the chosen Electron runtime and Windows counters has not been tested or selected for production. No database migration or production data is applied by these commands.

## What It Demonstrates

- An isolated SQLite transaction deducts branch stock and records a sale, inventory movement, durable outbox operation and device sequence together.
- A stable caller-provided checkout ID prevents the same checkout request from deducting stock twice; a conflicting retry is rejected.
- Test databases survive a clean close and reopen; induced write failures roll back the other changes.
- An in-process simulated central receiver applies an operation once, rejects out-of-order or conflicting operations and keeps an acknowledgement marker. It uses another SQLite test database, not the planned PostgreSQL/NestJS service or an actual network.

## Not Implemented or Verified

Authentication, authorization, price/catalog management, multi-line carts, real network synchronization, PostgreSQL, encryption, backup, a Windows Electron application and production migrations are not implemented. Device IDs in this spike are not authenticated credentials. Acknowledgements are simulated calls, not verified server responses. Clean database reopening is not a process-kill or power-loss durability test. The tests do not establish Windows installation, Electron resource usage or readiness for billing.

If both rollback and connection close fail, the error contains all underlying failures and the caller must stop using that connection; the spike has no process-level recovery or connection quarantine manager.

The complete Windows proof-of-concept gate and business decisions remain in the [delivery plan](../../docs/DELIVERY_PLAN.md) and [technology stack](../../docs/TECH_STACK.md). Human review is required before using financial, synchronization or recovery logic beyond a test environment.