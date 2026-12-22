# Backend testing

## Requirements

- Node.js 22.18.0 or newer in the Node.js 22 line.
- The existing backend workspace dependency `tsx` runs TypeScript tests through
  Node's built-in test runner while resolving the source `.js` import specifiers
  to TypeScript modules. Tests run from their source locations, which preserves
  tests that inspect source files relative to `import.meta.url`.
- Install the repository workspaces from the repository root with `npm ci`.
- Unit and route tests need no database or production credentials. They set up
  their own test values where needed.
- The admin search integration test connects to the isolated local MongoDB
  instance at `mongodb://127.0.0.1:27018/printnai_security_test`. Start the
  isolated test database using the instructions in `security-tests/README.md`
  before running the complete suite. Never point this test at a staging or
  production database.
- That integration test requires `NODE_ENV` to be unset or `test`. It also
  requires these variables to be unset in the test process: `MONGODB_URI`,
  `DATABASE_URL`, `DB_URI`, `DB_URL`, `MONGO_URL`, `MONGO_URI`, `MONGODB_URL`,
  `MONGO_CONNECTION_STRING`, `DOTENV_CONFIG_PATH`, `NODE_OPTIONS`,
  `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `RAZORPAY_KEY_ID`,
  `RAZORPAY_KEY_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
  `JWT_SECRET`, and `NODE_PATH`.

## Run tests

Run ordinary backend tests from the repository root:

```sh
npm test
```

This forwards to the backend workspace. It runs the ordinary TypeScript tests,
the admin search MongoDB integration test, and the existing MJS test under
`server/scripts`. The admin search integration test requires the isolated
MongoDB service described above; the remaining ordinary tests do not require a
database. The command excludes the four MongoDB integration suites that
require the security-test child environment. Those tests remain executable
through their dedicated wrappers below. A failed test returns a nonzero exit
code.

Run the same ordinary suite from this directory:

```sh
npm test
```

`npm run test:unit` is an explicit alias for this ordinary suite.

### Complete backend suite

The complete suite includes the ordinary command above and all four
security-gated integration wrappers. First start and verify the isolated test
database as described in `security-tests/README.md`, then, from the repository
root, run:

```powershell
.\security-tests\preflight.ps1
.\security-tests\start.ps1
.\security-tests\verify.ps1
```

Run the ordinary tests and all security-gated integration tests:

```powershell
npm test
.\security-tests\run-order-transitions-integration.ps1
.\security-tests\run-order-idempotency-integration.ps1
.\security-tests\run-payment-journey-integration.ps1
.\security-tests\run-payment-reliability-integration.ps1
```

Each wrapper runs the isolation preflight and container verifier, then launches
its suite with a clean, allowlisted child environment and a temporary test JWT
secret. Do not run these integration test files directly with `tsx` or Node.
After successful testing, the isolated container can be stopped with
`.\security-tests\stop.ps1`.

Run the read-only reconciliation report through its isolated wrapper:

```powershell
.\security-tests\run-payment-reconciliation-report.ps1
```

Run a focused backend test from the repository root:

```sh
npm run test:focused --workspace=@printnai/server -- src/utils/rateLimit.test.ts
```

Pass one or more source test paths after `--`. Paths are relative to the
backend directory; for example, use `src/routes/orders.test.ts` to run the
order route tests.

Check backend TypeScript without emitting files:

```sh
npm run typecheck --workspace=@printnai/server
```

Build the production backend:

```sh
npm run build --workspace=@printnai/server
```
