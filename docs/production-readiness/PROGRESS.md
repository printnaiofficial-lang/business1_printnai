# PrintNAI Production Readiness Progress

**Updated:** 2026-12-20

## Completed

- Phase 1 source audit recorded in [PHASE_1_AUDIT.md](./PHASE_1_AUDIT.md).
- Confirmed current branch is `main`; existing unstaged and untracked work was
  preserved.
- Customer, Shop, Admin, and backend production builds passed.
- Backend typecheck passed.
- All three frontend lint commands exited successfully with existing warnings.
- Backend suite ran: 271 passed, 2 failed, 2 skipped. The isolated MongoDB
  service was unavailable; the order-transition integration test also lacked
  its required security-test JWT environment.
- Added `Idempotency-Key` to the Express CORS allowlist and verified the
  preflight behavior with all 9 focused CORS tests passing.
- Changed Shop's Socket.IO connection and UPI rejection handler to use the
  existing Shop token helper; declared `socket.io-client` as a Shop dependency.
- Shop production build passed after these changes. Shop lint exited
  successfully with existing warnings.
- Completed a Phase 1 Customer authentication follow-up: registration and
  login contracts were tested, Google email-based auto-linking was disabled
  under the approved ownership policy, and transient `/auth/me` failures now
  preserve the saved token. Customer login and session restoration enforce the
  `customer` role.
- Customer build passed; Customer lint exited successfully with existing
  warnings; Customer unit tests passed (70/70); backend typecheck and build
  passed; focused authentication tests passed (25/25).
- No production network, database, payment, deployment, or environment-setting
  changes were made.

## Pending

- Rerun the ordinary and isolated backend suites in the approved test setup.
- Reconcile stale readiness/security documentation with the current source.

## Blocked pending approval or external configuration

- Google account linking for an existing password account remains unavailable:
  the approved policy blocks automatic linking, and a password re-authenticated
  account-link flow is deferred.
- Google identity index rollout: no production Atlas index inspection or
  migration has been performed.
- Durable upload storage: choose and approve a persistent volume or object
  storage design before migration.
- Production deployment validation: supply/verify actual Customer, Shop, and
  Admin domains plus Cloudflare Pages and Render environment configuration.
- Full release acceptance: no production payment, database, backup/restore,
  or deployment test has been performed.
