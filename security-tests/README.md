# Isolated PrintNAI Security Test Infrastructure

This directory defines disposable local MongoDB infrastructure and isolated
integration-test launchers. Launchers use only this test database and do not
connect to any existing PrintNAI database.

## Isolation

- The replica-set service is a dedicated MongoDB container named
  `printnai-security-test-mongo-rs0`.
- Docker Compose uses the isolated project name `printnai-security-tests-rs0`.
- MongoDB listens on port 27018 inside the container and is published only at
  `127.0.0.1:27018` on the host. The existing host port 27017 is not used.
- The database URI selects only `printnai_security_test`.
- No host directory or named volume is declared. MongoDB may create anonymous
  volumes for its data directories. Existing containers and their volumes are
  never removed by the start or stop scripts.
- The container has a dedicated label:
  `com.printnai.security-test=printnai-security-tests-rs0`.
- The test configuration contains no credentials and is not used by production.

The backend's security-test bootstrap skips dotenv, requires the exact test
MongoDB URI, and binds the API to loopback port 4101. The dedicated launcher
uses an allowlisted child environment and a temporary working directory.
Do not invoke the API entrypoint directly for security tests.

## Test configuration

`test-config.env` is the only configuration file read by the preflight. It
must contain exactly:

- `SECURITY_TEST_ENABLED=true`
- `MONGODB_URI=mongodb://127.0.0.1:27018/printnai_security_test`

Do not add production credentials, development URLs, or extra configuration
keys. Preflight rejects duplicate/unknown keys, inherited database URLs,
database aliases, dotenv/Node loader settings, payment-provider credentials,
and a non-test `NODE_ENV`. It does not load root or server environment files
and never prints the connection string.

## Preflight

From this directory, run:

```powershell
.\preflight.ps1
```

Preflight validates the explicit enable flag, URI scheme, local host, port, and
exact database name. It does not connect to MongoDB. Starting the container
also checks that port 27018 is free, that the Docker context is local, and that
the reserved container name is not already in use.

## Start and verify

Only when a future test run is explicitly approved:

```powershell
.\start.ps1
.\verify.ps1
```

The start script verifies the Docker daemon and local Docker endpoint before
running only the `mongodb` service in this Compose project. Compose does not
receive production environment files or application secrets. It may need to
download the declared MongoDB image if the image is not already available
locally.

The verify script confirms the reserved container label, running state,
loopback-only port binding, local port availability, and a read-only ping to
the exact `printnai_security_test` database from inside that container. It
also confirms that MongoDB reports replica set `rs0`. The start script waits
for `rs0` to elect a writable primary; the verify script itself does not check
the writable-primary flag.

## External-service safeguards

In explicit security-test mode, the Razorpay SDK is not initialized and
Razorpay credentials are rejected. Payment creation and verification routes
return `503`; direct order-creation or payment-fetch operations fail rather
than returning fabricated payment results. Production behavior continues to
use the configured Razorpay client.

Google ID-token verification is disabled in security-test mode. The `/google`
login route returns `503` without invoking Google's verifier, and the Google
client is not constructed. Production verification remains unchanged.

Password-reset email is sent through the Resend Emails API by the backend
outbox worker. The worker uses a per-job idempotency key and retries eligible
jobs; its API key and sender address are server-side configuration. The
isolated integration launcher supplies a clean child environment that does
not inherit Resend credentials. This describes the integration in source; it
does not verify delivery through a live Resend account.

Socket.IO session revocation uses a MongoDB change stream that watches for
`User.tokenVersion` updates. When monitoring becomes unhealthy, that backend
instance disconnects its authenticated sockets and rejects new handshakes
until the watcher recovers. Recovery permits fresh handshakes; it does not
restore disconnected sockets. Each backend instance monitors the shared
database independently.

Room access is also checked at the application level. Shop-room joins
revalidate the current token, shop-owner role, and shop ownership. Customer
order-room joins validate the current token and order ownership. Before
protected shop-room or customer order-room events are emitted, recipients are
revalidated; invalid recipients or authorization lookup failures are removed
from the room and disconnected.

These are application-level controls, not an operating-system egress
restriction. Stage 3 network isolation is still required before running the
API; until then, do not treat the launcher as proof that the process cannot
reach external services.

## Database-backed integration tests and reconciliation

From this directory, run the approved wrappers only after Docker and the
dedicated database pass verification:

```powershell
.\run-order-transitions-integration.ps1
.\run-payment-reliability-integration.ps1
.\run-payment-journey-integration.ps1
.\run-order-idempotency-integration.ps1
.\run-payment-reconciliation-report.ps1
```

Each wrapper reruns preflight and container verification, then starts Node
with an allowlisted child environment sourced from `test-config.env`. The
shared `invoke-isolated-node.ps1` uses `ProcessStartInfo.Arguments` with Windows
command-line quoting so it works in Windows PowerShell 5.1 as well as newer
PowerShell. Do not run the reconciliation MJS file directly: without the
approved child environment it intentionally refuses to connect.

The payment reconciliation wrapper performs read-only queries on the isolated
`orders` collection. It does not invoke Razorpay, change records, create
indexes, or issue refunds.

## Stop

Run:

```powershell
.\stop.ps1
```

It verifies the local Docker endpoint and the container's dedicated label,
then stops only `printnai-security-test-mongo-rs0`. It does not remove the
container, delete data, stop other services, or remove volumes.

## Never run for this setup

- Do not connect to the existing MongoDB service on host port 27017.
- Do not use a production or development database URI.
- Do not run broad Docker stop/down, remove, prune, or volume-cleanup commands.
- Do not start the API or run security API tests as part of this infrastructure
  setup batch.
- Do not use this database for customer, shop, or production data.
