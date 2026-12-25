# Customer Web Production Readiness Progress

**Updated:** 2026-12-20  
**Branch:** `main`  
**Scope:** Phase 1 — Customer authentication only

## Phase status

**Partially completed.** Local source-level authentication checks pass. The
reported production 401 remains undiagnosed because the deployed backend
revision and affected account state were not inspected.

## Findings

- Customer registration normalizes email, creates an active `customer`
  account, hashes the password, and returns a safe account summary.
- Password login normalizes email and verifies active status and password
  hash. In the inspected source, 401 is returned only when the account is
  missing, inactive, or the password does not match. Email verification is not
  checked and is not the reason established by this source inspection.
- The test suite verifies that a newly registered account can immediately log
  in. It also covers unknown email, incorrect password, inactive account,
  invalid fields, and duplicate registration.
- Customer session restoration previously removed the saved token for any
  failed `/auth/me` request. It now preserves the token on network/server
  failures, clears it for definitive invalid-session responses, and checks
  that the authenticated role is `customer`.
- The shared backend password-login route also serves Shop Web. Customer Web
  now rejects a non-customer response without storing its token.
- Shop Web continues to read the Shop token for its socket and payment
  rejection requests; its existing login contract still requires `shop_owner`.
- The approved Google account policy blocks auto-linking an existing password
  account based only on matching verified Google email. Existing Google-linked
  accounts and new Google customer registration remain supported. Linking an
  existing password account requires a future password re-authentication
  flow.
- No password-based email verification or email delivery is implemented; the
  UI does not claim that a verification email was sent.

## Changes in this follow-up

- `apps/customer-web/src/api.ts`: classify `/auth/me` outcomes and preserve
  tokens when the service or network is unavailable; validate customer auth
  response roles and token shape.
- `apps/customer-web/src/Login.tsx`: enforce customer role on password and
  Google login; report transient session-check failure without deleting the
  saved token.
- `apps/customer-web/tests/session.test.ts`: cover session role, invalid
  session, service failure, and network failure behavior.
- `server/src/routes/auth.ts`: prevent email-only auto-linking of an existing
  password account.
- `server/src/routes/auth.routes.test.ts`: cover registration/login
  compatibility, invalid credentials and fields, existing Google-linked
  accounts, and Google account-linking conflicts.
- `server/src/database.test.ts`: replace a credential-shaped connection
  fixture with a non-secret test URI.

## Tests and checks

- `apps/customer-web`: `npm run build` — passed.
- `apps/customer-web`: `npm run lint` — exited successfully; existing warnings
  remain in `tests/orderSynchronization.test.ts`,
  `src/components/PaymentSettings.tsx`, and `src/Dashboard.tsx`.
- `apps/customer-web`: `npx tsx --test tests/session.test.ts tests/orderSynchronization.test.ts`
  — passed, 71 tests.
- `server`: `npm run typecheck` — passed.
- `server`: `npm run build` — passed.
- `server`: focused authentication, database, diagnostics, and CORS tests —
  passed, 58 tests.
- `git diff --check` — passed.

## Read-only production verification

- Customer page returned HTTP 200. Its deployed JavaScript bundle contains
  `https://printnai-backend.onrender.com` and does not contain
  `http://localhost:5000`; the deployed API base is correct.
- A read-only OPTIONS request to the auth endpoint returned HTTP 204 and
  allowed `https://printnai-customer.pages.dev`.
- An order preflight requesting `Idempotency-Key` also returned HTTP 204, but
  the deployed `Access-Control-Allow-Headers` response omitted
  `Idempotency-Key`. The current local server CORS source includes it; that
  backend change must be deployed before browser order creation can pass
  preflight.
- The deployed Customer bundle does not contain the source's
  `/auth/google/customer` endpoint or recognizable Google Identity Services
  markers. The current production frontend therefore does not demonstrate the
  Google flow from this worktree; it needs a rebuild/deployment with the
  required public client ID.
- Source/configuration names are `VITE_API_BASE_URL` and
  `VITE_GOOGLE_CLIENT_ID` on the frontend, and `GOOGLE_CLIENT_ID` and
  `CORS_ALLOWED_ORIGINS` on the backend. The two Google client IDs must match.
  `ADMIN_EMAIL` is required for the separate administrator Google route.
- The Render and Cloudflare dashboards were not accessed, and their secret
  values were not inspected.

## Backend production deployment checklist

Required Render variable names (values must be supplied through the approved
secret/configuration manager and were not read or changed):

- `MONGODB_URI`
- `JWT_SECRET`
- `GOOGLE_CLIENT_ID`
- `CORS_ALLOWED_ORIGINS`

The effective production CORS response allows
`https://printnai-customer.pages.dev`; this was confirmed with a read-only
preflight. The Render variable value itself was not inspected. The backend
source must be deployed with `Idempotency-Key` in the allowed headers, then the
order preflight must be repeated and confirmed before Customer order placement
is considered ready.

Customer Pages also requires `VITE_API_BASE_URL` set to the backend origin and
`VITE_GOOGLE_CLIENT_ID` set to the same web client ID as Render's
`GOOGLE_CLIENT_ID`. The currently deployed bundle uses the production API
origin, but does not demonstrate the Customer Google flow.

`server/src/models/User.ts` declares `googleId` with a unique sparse index.
Before enabling Google Customer sign-in in production, verify that this index
exists and plan its creation/validation against existing documents. Production
MongoDB was not accessed; no index was created or changed.

**Deployment readiness: blocked pending the backend CORS deployment and
preflight verification, Google configuration confirmation, and index rollout
verification. No deployment was performed.**

## Safe manual production authentication test

Run only after the backend and Customer frontend changes are deployed and the
OAuth configuration is confirmed. Use a dedicated test mailbox and Google
identity controlled by the tester, in a clean browser profile. Do not use an
existing customer's credentials and do not copy tokens into logs or reports.

1. Register a new customer with the dedicated mailbox. Confirm success, then
   retry that email and confirm the duplicate is rejected without creating a
   second account.
2. Sign in with the correct password, refresh the page, and confirm the
   customer session restores. Sign out and confirm the session ends.
3. Try an incorrect password and confirm a generic authentication error.
4. If a separate approved Shop test account exists, try it in Customer Web and
   confirm it is rejected without storing a Customer token.
5. Use controlled Google identity A to test new Google registration and then
   sign in again as that already-linked Google customer. For the collision
   case, use separate controlled Google identity B and a password customer
   registered with identity B's email; confirm Google sign-in reports a
   conflict and does not link the accounts.
6. With the test customer logged in, simulate a temporary network failure
   during `/api/auth/me` restoration. Confirm an explicit warning is shown and
   the saved session is retained. Use a disposable invalid session only if
   testing invalid-token cleanup; never expose its value.
7. Do not place an order, upload a real customer document, initiate a payment,
   or delete the production test account. Coordinate any account cleanup
   separately under an approved process.

## Remaining limitations

- The production 401 cannot be traced to a particular customer without
  verifying the deployed backend revision and reproducing with isolated,
  non-production test data. No production request or account operation was
  performed.
- Live Google credentials and Cloudflare/Render dashboard settings remain
  unverified.
- A password re-authenticated Google account-link flow is deferred.
- Other customer journey phases have not been started.
- No production registration, password login, Google sign-in, or session
  restoration request was made; those require the controlled test identities
  described above.

## Preservation and deployment

- Existing unstaged and untracked work was preserved; no files were staged or
  committed.
- No production account, database, payment, environment setting, or deployment
  was modified.
