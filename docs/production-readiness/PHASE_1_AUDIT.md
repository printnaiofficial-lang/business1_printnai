# PrintNAI Production Readiness — Phase 1 Audit

**Audit date:** 2026-12-20  
**Scope:** Repository and current worktree source review; local build/test baseline  
**Deployment status:** No production settings were inspected or changed; no deployment was attempted.

## Executive summary

The repository is a React/Vite/TypeScript monorepo with three frontends, an
Express/Mongoose API, MongoDB persistence, Socket.IO, JWT authentication,
Razorpay/manual UPI flows, and local-disk uploads. The three frontends and
backend compile successfully. The backend test command is currently not green:
271 tests passed, two failed, and two platform-dependent tests skipped. Failures
are due to the isolated MongoDB service not running and an integration test
being invoked without its security-test JWT environment.

No P0 issue was confirmed by this source audit. The baseline recorded P1
blockers in CORS preflight handling, Shop token use, Google account linking,
and ephemeral local upload storage. The current worktree contains fixes for
the first three; persistent uploads and production configuration verification
remain open. Email-only Google auto-linking is blocked; a password
re-authenticated link flow remains deferred.

## Git and preservation status

- Branch: `main`, tracking `origin/main`.
- All current changes are unstaged; no staged changes were reported.
- Existing modified files include the Customer Google sign-in work and
  `server/src/database.test.ts`.
- Untracked paths include `apps/customer-web/src/googleIdentity.ts` and
  `server/src/storage/`.
- All existing changes were preserved. The audit did not stage, commit, reset,
  clean, or deploy anything.
- The ignored `apps/admin-web/.env` is not tracked. Its contents and the
  separately attached credentials file were not read.

## Architecture and verified positive findings

- The apps use separate API helpers and `VITE_API_BASE_URL`; source and example
  files retain a `http://localhost:5000` fallback. No shared API client is
  actually used; `packages/api-client/src/index.ts` is empty.
- Backend route families are mounted in `server/src/app.ts`: auth, shops, shop
  orders, customer orders, files, and admin.
- Customer and shop frontend HTTP paths inspected match mounted route families.
  `/health` is liveness only; it does not check ongoing MongoDB readiness.
- Express and Socket.IO use exact origin allowlists from
  `CORS_ALLOWED_ORIGINS`; wildcard origins are rejected, production origins
  require HTTPS, and credentials are disabled.
- Customer and shop multipart uploads do not manually set the multipart
  `Content-Type`, so the browser can supply the boundary.
- Customer/backend Socket.IO event names for quote and status updates match.
  Customer order-room ownership checks and backend JWT role/account checks are
  present.
- Razorpay confirmation/order-creation helpers use conditional updates and
  provider verification. No live payment was attempted.
- Existing upload validation, rate-limit, file-path, auth, CORS, socket, order,
  and payment tests provide useful coverage.

## Findings and severity

### P1 — Release blockers / major integration or security risks

1. **Customer order POST preflight omits `Idempotency-Key`.** The Customer
   order helper sends this non-simple header, while the backend CORS allowlist
   omits it. Cross-origin browser order creation will fail its OPTIONS
   preflight until the header is allowed. Evidence:
   `apps/customer-web/src/api.ts`; `server/src/config/corsOrigins.ts`.
2. **Shop code reads the Customer token key for shop operations.** Shop login
   persists `printnai_shop_token`, but the socket and payment-claim rejection
   handlers read `printnai_token`. This can prevent shop room subscription and
   UPI claim rejection from authenticating. Evidence:
   `apps/shop-web/src/App.tsx`.
3. **Resolved in the current worktree: Google sign-in no longer auto-links a
   password account by email.** Customer password registration does not
   establish an email-verification state, so the approved policy blocks
   automatic linking; customers with an existing password account must sign in
   with that password. Existing Google-linked customers and new Google
   registrations remain supported. Evidence: `server/src/routes/auth.ts` and
   focused auth tests in `server/src/routes/auth.routes.test.ts`.
4. **Uploads use instance-local disk.** PDF and shop-image routes use
   `multer.diskStorage`; the untracked `FileStorage`/`LocalFileStorage` files
   are not wired into those routes. No R2/S3 adapter or durable-volume
   configuration was found. Render restarts or multiple instances can make
   uploaded files unavailable. Storage migration requires a separately
   approved design.
5. **Production frontend/backend configuration is unverified.** API defaults
   and all frontend `.env.example` files point to localhost. The repo does not
   contain the deployed frontend domains, live Cloudflare Pages variables, or
   current Render CORS value. A production build without the API variable will
   target localhost. Do not infer the missing values.
6. **Backend suite is not green in this environment.** `npm test` produced 271
   passes, two failures, and two skips. The isolated MongoDB test failed to
   connect to loopback port 27018; `order-transitions.integration.test.ts`
   failed because its worker lacked the required test JWT environment. The
   security-tests directory contains a dedicated wrapper for the latter.

### P2 — Reliability, maintainability, and verification gaps

1. **Shop Socket.IO dependency is undeclared by Shop.** `App.tsx` imports
   `socket.io-client`, but Shop `package.json` does not declare it. The current
   root workspace build passes because the package exists elsewhere in the
   workspace dependency tree; an isolated Shop install is not reproducible.
2. **No GitHub Actions workflow or deploy configuration is present.** The
   repository has no `.github/workflows` files or substantive infrastructure
   deployment files. Cloudflare/Render settings therefore need external
   verification and a CI release gate.
3. **Google customer identity schema is worktree-only and not rollout
   verified.** `googleId` has a unique sparse index in the current modified
   model. Index creation/verification against production Atlas has not been
   reviewed. No database operation was run.
4. **Process-local protections do not coordinate across replicas.** Current
   rate-limit and Socket.IO abuse state is in-process; multi-instance
   deployments would not share those budgets or rooms.
5. **Bearer tokens are stored in `localStorage`.** This exposes tokens to
   successful script injection in the relevant origin. No specific XSS
   vulnerability was demonstrated.
6. **No email verification or password-recovery flow was found for Customers.**
   Registration reports email as unverified, but an account can use the
   existing password login path. Product policy and abuse controls need
   clarification.
7. **Health is not ongoing database readiness.** The public `/health` route
   reports server liveness; it does not reflect a later MongoDB outage.
8. **Security/readiness documentation is stale.** Existing readiness docs say
   customer registration is missing, although the current source has
   `/api/auth/register-customer`. Documentation and the older security review
   need reconciliation after code state is agreed.
9. **Frontend lint passes with existing warnings.** Warnings include effect
   dependency/state-in-effect issues and Shop render purity/immutability
   warnings. They did not prevent builds.
10. **Frontend tests are not exposed through app `test` scripts.** Customer has
    a standalone synchronization test file, but the app manifests do not
    provide an app-level test script.

### P3 — Optional improvements

- Introduce shared typed API-client functionality only if separately approved;
  current app-specific fetch implementations are working architecture and
  should not be rewritten for this task.
- Consider request timeouts and explicit network feedback after measuring the
  actual Render cold-start experience. Do not retry non-idempotent payment
  requests without idempotency.
- Add CSP/HSTS at the correct hosting/TLS boundary after confirming required
  scripts and proxy behavior.

## Baseline verification

| Check | Result |
|---|---|
| Customer production build | Passed |
| Shop production build | Passed |
| Admin production build | Passed |
| Backend typecheck | Passed |
| Backend production build | Passed |
| Customer, Shop, Admin lint | Exit 0; existing warnings remain |
| Backend full test command | 271 passed, 2 failed, 2 skipped; isolated Mongo/JWT environment needed |
| Production network/database/payment tests | Not run |
| `git diff --check` | Passed before audit documentation was added |

## Controlled remediation proposal

1. Fix the CORS allowlist to include `Idempotency-Key` and add a preflight test.
2. Fix Shop token lookups to use its existing `getToken()` helper; declare the
   existing Socket.IO client dependency in Shop and update the workspace lock.
3. Email-only Google auto-linking is blocked under the approved ownership
   policy. A password re-authenticated account-link flow and the `googleId`
   index rollout remain deferred pending their implementation and rollout
   plans.
4. Choose an approved durable upload target and migration/retention plan before
   wiring the existing storage abstraction or changing deployment storage.
5. Run isolated-database integration wrappers only after the user approves
   starting the dedicated local test database. Never point them at production.
6. Obtain actual Cloudflare domains and confirm Pages/Render variables through
   their dashboards; no production setting was changed.

## Phase 1 authentication follow-up

- Customer registration and login use the same normalized email format. The
  registration route creates an active `customer` account with a bcrypt hash;
  no email-verification requirement exists in this path.
- In the inspected source, `/api/auth/login` returns 401 when the account is
  not found, is inactive, or the password does not match. Email verification
  is not checked. Focused tests now cover those cases and a register-then-login
  flow.
- The reported production 401 cannot be attributed from repository source
  alone. The deployed backend revision and affected account state were not
  inspected, and no production login or account operation was attempted.
- Customer Web now preserves its stored token for network and server failures
  during `/auth/me` restoration, clears it only for definitive invalid-session
  responses, and rejects non-customer roles.
- Google identity matching an existing password account now returns a conflict
  rather than silently linking. A future link flow must establish ownership
  using password re-authentication.
- Customer production build passed; lint exited successfully with existing
  warnings; Customer unit tests passed (70/70); backend typecheck/build passed;
  focused auth tests passed (25/25); `git diff --check` passed.
- No production settings, accounts, databases, payments, or deployment were
  changed.
