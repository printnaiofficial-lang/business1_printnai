# PrintNAI Production Readiness Baseline

**Audit date:** 2026-12-16  
**Scope:** Read-only Phase 0 and Phase 1 repository review  
**Status:** Not production-ready; no deployment was attempted.

## Executive summary

PrintNAI is a TypeScript monorepo with customer, shop, and admin React/Vite apps; an Express/Mongoose API; MongoDB persistence; Socket.IO order updates; local-disk document and shop-image uploads; Razorpay checkout/verification; and a manual shop-direct UPI workflow. The repository contains substantive features and backend security controls, but the production acceptance criteria are not evidenced.

All four production builds passed in the earlier local-run session. The three app entry pages and backend health endpoint were also opened successfully. These checks do not verify full user journeys, production configuration, payment recovery, deployment behavior, backup restoration, or security under attack. No test suite was run during this audit.

The clearest release blockers are missing customer self-registration, local filesystem persistence for uploaded documents and shop images, absent production deployment/CI/monitoring/backup configuration, and incomplete production environment examples. Payment and order transitions need concurrency and failure-recovery verification before accepting live payments.

## Current architecture

| Area | Current implementation | Evidence / operational note |
|---|---|---|
| Customer web | React 19, TypeScript, Vite; onboarding, login, shop/order workflows | `apps/customer-web`; API helper defaults to `http://localhost:5000` |
| Shop web | React 19, TypeScript, Vite; owner registration/login, profile, orders and payment verification | `apps/shop-web/src/App.tsx` |
| Admin web | React 19, TypeScript, Vite; Google login, shops, approvals, customers, orders, analytics, settings and activity logs | Admin app requires `VITE_GOOGLE_CLIENT_ID` |
| API | Express 5, TypeScript, JWT/bcrypt, route modules, Socket.IO | `server/src/app.ts`, `server/src/routes` |
| Database | MongoDB via Mongoose | Local dev defaults to local Mongo; staging/production require `MONGODB_URI` and enforce TLS URI policy |
| Payments | Razorpay create/verify and manual UPI evidence/owner attestation | No webhook route found in route inventory; no live payment tests run |
| Files | Multer writes PDF and image data to local `uploads` directories | No object-store adapter or durable cloud volume configuration found |
| Shared packages | `api-client`, `types`, `ui`, and `validation` workspaces exist | API client/UI/types exports are effectively empty; frontends mostly own API logic |

## Feature completion matrix

Statuses reflect source evidence only. No complete production journey was verified.

| Feature | Status | Evidence | Remaining work |
|---|---|---|---|
| Customer registration | **Missing** | Customer UI exposes login only; backend auth router has shop registration but no customer-registration route | Decide enrollment/verification policy; implement customer signup or document controlled provisioning |
| Customer login/session | **Partially complete** | Password login and `/me`; JWT stored in browser localStorage | Add end-to-end coverage; assess XSS/session strategy and account recovery policy |
| Location and nearby shop discovery | **Partially complete** | Onboarding requests location; shop API and UI exist | Verify geolocation denial, city fallback, distance correctness, mobile behavior and real data |
| Shop registration/approval | **Partially complete** | Registration creates owner and pending shop; admin approve/reject routes and UI exist | Exercise complete owner/admin flow and production account provisioning |
| Shop profile, location, pricing, images | **Partially complete** | Owner profile/update and image upload handlers exist | Persist images durably; verify authorization, validation, and mobile form behavior end to end |
| Document upload and print setup | **Partially complete** | PDF upload limits/content validation and print configuration code exist | Move to durable storage; test malformed/oversized files and full customer journey |
| Order placement and lifecycle | **Partially complete** | Customer order APIs; shop order processing; admin order management | Test concurrent state transitions, retries, cancellation and recovery paths |
| Razorpay payment | **Partially complete** | Server HMAC/provider checks validate order, captured state, amount and currency | Add idempotency/reconciliation and concurrency/failure-injection tests; define webhook policy |
| Direct UPI payment | **Partially complete** | Customer evidence becomes pending; shop owner can attest verification | Clearly document owner attestation versus provider/bank verification; audit edge cases |
| Live order tracking | **Partially complete** | Authenticated Socket.IO connection and customer order-room authorization exist | End-to-end/reconnect/stale-update tests; multi-instance Socket.IO adapter decision |
| Notifications | **Not verified** | Onboarding notification screen exists; no delivery provider or durable notification path found | Define in-app/push/SMS/email requirements and implement if in scope |
| Admin operations | **Partially complete** | Google admin auth and admin route/UI modules exist | Production OAuth origin/config, seed/admin operations, audit durability and full journey verification |
| Responsive/accessibility behavior | **Not verified** | Styles and screens exist | Run mobile viewport, keyboard, screen-reader and accessibility checks |

## Existing tests and verification

There are 23 test files: 22 under the backend and one customer order-synchronization test. Coverage includes auth middleware/routes, admin routes/search, DB configuration, CORS/security headers, rate limits, upload/PDF/path safety, file authorization, socket authorization/limits, order route behavior, staging Mongo URI checks and customer state synchronization.

The complete backend suite includes an admin-search integration test requiring the isolated `printnai_security_test` MongoDB instance. `security-tests/README.md` describes this environment and explicitly states that it is not a production/staging database.

| Verification | Result for this audit |
|---|---|
| Tests executed | None |
| Tests passed / failed | 0 / 0 (not run) |
| Coverage report | Not generated |
| Backend production build | Passed in earlier local-run session; not rerun in this audit |
| Customer/shop/admin production builds | Passed in earlier local-run session; customer build was rerun after its entry-point cleanup |
| Browser journey | Login/entry screens loaded; no registration/order/payment journey completed |
| Production/staging behavior | Not verified |

## Security and reliability summary

Positive controls include active-account/role rechecks on JWT auth, Google admin email/audience checks, route-level authorization, exact-origin CORS for staging/production, rate limits, PDF limits/content validation, safe upload paths, and Socket.IO order-room authorization. Razorpay verification performs server-side signature and provider-state checks.

Material open risks include localStorage token exposure if script injection occurs; process-local rate limits/search concurrency controls that do not coordinate between replicas; payment/order state transitions that need race/failure testing; best-effort admin audit writes; and local-disk uploads that can disappear in ephemeral or multi-instance hosting. These are detailed in `docs/SECURITY_AUDIT.md`.

The root `SECURITY-REVIEW.md` is a source-based admin review dated 2026-11-26 and is stale against current code: for example, it describes admin password-token issuance and permissive default CORS, while current source rejects admin password login and configures exact allowed origins. Re-review it before relying on its score or findings.

## Infrastructure and deployment status

| Area | Status | Evidence / gap |
|---|---|---|
| Production buildability | **Partially verified** | All four builds passed earlier; no release pipeline consumes them |
| Runtime configuration | **Incomplete** | Backend template has staging placeholders/blank CORS/admin/Google values; three frontend examples default to localhost API |
| Admin Google OAuth | **Local origin configured** | `http://127.0.0.1:5175` was added to the PrintNAI Admin Web OAuth client; production site origin remains unverified |
| Hosting/deployment | **Missing** | No production Dockerfile, hosting manifest or CI/CD workflow found; only isolated security-test Compose config exists |
| Durable uploads | **Missing** | Files saved under process working-directory `uploads`; no persistent volume/object-storage config |
| HTTPS and edge proxy | **Not verified** | Backend config enforces HTTPS CORS origins and TLS Mongo URI in staging/prod; TLS termination/reverse proxy is not configured in repo |
| Monitoring/logging | **Missing / not verified** | Health endpoint exists but is basic; no structured logging, error reporting, alerting or request correlation configuration found |
| Backups/restore | **Missing / not verified** | No backup, retention or restore runbook; no restore test evidence |
| Rollback/incident response | **Missing** | No operational procedure found |
| Production database/index operations | **Not verified** | Indexes exist in schemas; no controlled index rollout or production restore/migration runbook |

## Git preservation constraints

The active branch is `main`. The working tree already contains extensive staged and unstaged changes (including a staged admin/security/backend feature set and additional unstaged edits) plus untracked config/test files. These are treated as user-owned. This audit did not stage, commit, reset, clean or discard anything. Any release needs a deliberate diff review and a reviewed commit; do not assume the current mixed index/worktree is a release candidate.

## Prioritized implementation roadmap

1. **Resolve product-critical enrollment and payment rules.** Confirm customer signup/account verification and manual UPI attestation requirements; design idempotent/atomic payment and order transitions.
2. **Add isolated regression evidence.** Extend tests for customer signup and concurrent/replayed/failure payment transitions; keep all DB tests on the isolated local test database; no live payment tests.
3. **Make uploads durable.** Select and approve object storage or persistent-volume design, then implement secure access and migration/retention behavior.
4. **Create a deployable staging baseline.** Select hosting, define build/runtime configuration, validate envs, HTTPS/CORS, health/readiness, graceful shutdown and rollback.
5. **Add operations and recovery.** Structured logs/alerts, database and file backups, restore exercise, incident and payment reconciliation runbooks.
6. **Verify user journeys and frontend quality.** E2E for customer/shop/admin, responsive/accessibility checks, and retry/network behavior.
7. **Supply-chain and release gate.** Reconcile root/workspace dependency ownership and lockfiles; run approved tests/build/security/dependency checks on a clean reviewed release commit.

## First implementation proposal (approval required)

**Batch 1 — Customer enrollment path.** The current product has customer login but no customer self-registration UI or API, which blocks the listed customer journey unless accounts are provisioned externally.

- **Objective:** Implement the minimum customer account creation path that matches existing email/password auth and user schema.
- **Exact files:** `server/src/routes/auth.ts`, `server/src/routes/auth.routes.test.ts`, `apps/customer-web/src/Login.tsx`, and the smallest required customer app state/UI file (likely `apps/customer-web/src/App.tsx`).
- **Proposed changes:** Add validated, rate-limited customer registration; enforce normalized unique email and password minimum; expose a sign-up form and clear errors; do not add social auth or password reset in this batch.
- **Risks:** User enrollment and email verification policy are not specified; without email verification, fake accounts and enumeration/abuse controls need explicit acceptance. Must avoid changing shop/admin auth behavior.
- **Acceptance criteria:** New customer can register, log in, reload/validate session, and access customer-only APIs; duplicate/invalid input is rejected; role isolation holds; no password hashes or sensitive internals are returned.
- **Test commands:** `npm run test:focused --workspace=@printnai/server -- src/routes/auth.routes.test.ts`; customer frontend build `npm run build --workspace=customer-web`; isolated auth/API tests as appropriate.
- **Rollback:** Revert only the approved batch’s files; no database migration is planned (existing User schema supports the customer role).

**Approval gate:** No application code has been changed for this mission. Confirm the customer enrollment policy (especially whether email verification is required) and approve or revise Batch 1 before implementation.
