# Password reset database deployment

The application connects with Mongoose automatic index creation disabled in production and refuses to start the reset worker unless all physical indexes are present with the required keys/options. The migration script permits apply only for the exact isolated local security-test URI in explicit test mode, or for a target whose MongoDB host is explicitly allowlisted and whose environment, confirmation phrase, and typed database name all match. Unknown or conflicting targets are refused; an unset or incorrect `NODE_ENV` never makes a target safe.

For the dedicated local security-test database only:

```powershell
$env:NODE_ENV = 'test'
$env:SECURITY_TEST_ENABLED = 'true'
$env:MONGODB_URI = 'mongodb://127.0.0.1:27018/printnai_security_test'
npm run password-reset:indexes:apply --workspace=@printnai/server
npm run password-reset:indexes:verify --workspace=@printnai/server
```

For staging, configure `PASSWORD_RESET_INDEX_STAGING_HOSTS` as the comma-separated MongoDB hostnames from the approved staging URI (hostnames only, without credentials or ports), then set the following in the staging operator environment. Type the exact database name into `CONFIRM_PASSWORD_RESET_INDEX_DATABASE`:

```powershell
$env:NODE_ENV = 'staging'
$env:MONGODB_URI = '<staging URI>'
$env:PASSWORD_RESET_INDEX_STAGING_HOSTS = '<approved staging MongoDB hostname>'
$env:CONFIRM_PASSWORD_RESET_INDEX_MIGRATION = 'APPLY_PASSWORD_RESET_INDEXES_TO_STAGING'
$env:CONFIRM_PASSWORD_RESET_INDEX_DATABASE = '<exact staging database name>'
npm run password-reset:indexes:apply --workspace=@printnai/server
npm run password-reset:indexes:verify --workspace=@printnai/server
```

For production read-only verification, run the command from an approved operator environment that securely injects `MONGODB_URI`; the script does not load `.env` files. Confirm the URI's production host against the approved production inventory before execution. Set `NODE_ENV=production`, configure `PASSWORD_RESET_INDEX_PRODUCTION_HOSTS` with the approved production MongoDB hostnames (hostnames only, without credentials or ports), and set `CONFIRM_PASSWORD_RESET_INDEX_DATABASE` to the exact database name confirmed by the database owner. The accepted standard MongoDB port is 27017 (also the implicit default when omitted); explicit non-27017 ports are rejected. `mongodb+srv` URIs must not include a port. Verification refuses missing, malformed, local, staging, unapproved, or mismatched targets, then checks the selected database name after connecting. That database-name check does not independently prove cluster identity. An authorized database operator must confirm that the secret source and URI belong to the approved production cluster using the organization's authoritative inventory; the code does not automatically verify cluster identity. Run `npm run password-reset:indexes:verify --workspace=@printnai/server`. Do not echo or log `MONGODB_URI`; raw driver error details are suppressed. Verification checks all seven required definitions and performs no index creation.

For a production index-creation change, use the approved production URI only in the deployment operator's environment. Keep the existing production allowlist, `NODE_ENV=production`, and exact typed database confirmation described above, and additionally set `CONFIRM_PASSWORD_RESET_INDEX_MIGRATION=APPLY_PASSWORD_RESET_INDEXES_TO_PRODUCTION`. The script refuses production hosts unless all apply values agree. This repository change does not connect to or migrate any production database. The apply command first checks for duplicate records and refuses to create indexes if any exist. Resolve duplicates under the database change procedure, then rerun. It creates the unique user reset index, expiry TTL index, unique outbox generation index, outbox due-work index and outbox TTL index, and shared rate-limit unique key and TTL indexes. Index creation requires a separate approved production change; successful verification is not approval to apply.

Transactions used by reset issuance and completion require a MongoDB replica set or sharded cluster. A standalone MongoDB server is not sufficient. Validate transaction rollback and retry behaviour in the deployment's replica-set test environment before release. The worker recovers pending jobs and processing jobs whose lease expired after restart. Resend idempotency keys prevent repeat delivery of the same outbox job within Resend's idempotency retention period; stale generations are rejected before dispatch.

Known/unknown response handling uses the same status/body and a bounded 150 ms minimum response duration. Database/provider load can still create observable latency differences; timing cannot be made constant under variable infrastructure load.

The outbox encryption key is derived from `PASSWORD_RESET_CODE_PEPPER` with an HKDF context distinct from the code HMAC. Keep that secret stable while pending reset jobs exist; if rotation is required, stop/drain the worker and expire or reissue pending jobs before changing it. Do not log or copy the secret into the migration process.
