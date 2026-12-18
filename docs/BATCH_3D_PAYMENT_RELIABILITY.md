# Batch 3D — Payment reliability audit

## Scope and environment

This review covers the existing Razorpay checkout/verification path and the
direct-to-shop UPI claim path. The only database environment permitted for
this batch was the isolated `printnai_security_test` database on
`127.0.0.1:27018`. Its Docker verifier could not confirm daemon availability,
so no database was contacted and MongoDB integration/report execution was
blocked. No development, staging, or production database or payment provider
was contacted. No webhook was registered and no payment or refund was
performed.

## Payment architecture map

| Stage | Current implementation | Persistence and retry behavior |
| --- | --- | --- |
| Method selection | Customer starts Razorpay at `POST /api/orders/:id/create-payment`, or selects UPI at `POST /api/orders/:id/select-payment-method`. | A conditional update locks the method on the order. UPI selection requires the physical UTR unique index. |
| Razorpay checkout order | API claims creation on the order before calling the provider for the server calculated amount in paise and INR. | A MongoDB conditional transition grants one creator. The provider order ID is persisted conditionally; retries reuse it once saved. |
| Razorpay verification | `POST /api/orders/:id/verify-payment` validates the HMAC callback, fetches the payment from Razorpay, and checks provider order association, captured status, amount, and INR currency. | The provider payment ID, signature, verified state, and timestamp are written on the order. A lost HTTP response can be retried when callback identifiers are retained. |
| UPI claim | Customer submits a normalized UTR at `POST /api/orders/:id/payment-proof`. | Current claim fields plus an embedded attempt history are stored on the order. UTR submission remains pending and does not confirm payment. |
| UPI decision | Shop owner approves or rejects through `PATCH /api/shops/orders/:id/verify-payment`. | A conditional update selects one concurrent decision. Rejection reason and actor/time remain on the claim; a corrected UTR creates a new claim on the same order. |
| Notifications | After successful persistence, route handlers emit Socket.IO events to authorized order rooms and shop rooms. | Socket.IO is process-local and best effort. Customer and shop dashboards also reload orders periodically/on reconnect. There is no durable outbox or cross-instance event relay. |

Order payment and fulfillment fields are persisted together on the `orders`
document. There is no separate payment-attempt/provider-event collection,
webhook endpoint, scheduled reconciliation worker, durable outbox, or automatic
refund path in the inspected server source.

The shop fulfillment route permits a confirmed order to be rejected and
accepted/printing orders to fail without changing verified payment state or
creating a refund record. No refund is automatic. These terminal paid orders
need human reconciliation with the shop/customer; the report flags them as
review items. Changing this behavior or adding refund state/operations is
outside this implementation because it changes financial handling.

## Invariants

- UPI and Razorpay IDs/claims stay separate; the payment method is locked once
  started.
- Razorpay becomes verified only after server signature validation and a
  provider fetch reporting the expected captured payment, order, amount, and
  INR currency.
- UPI UTR is a customer claim; shop approval is a manual attestation and no
  UTR automatically marks funds as paid.
- Rejected UPI attempts are retained; a retry creates a further attempt.
- Payment state remains distinct from order fulfillment state, although the
  current success transition also advances fulfillment to `confirmed`.
- Notifications follow the database write; Socket.IO delivery is not the
  source of payment truth.

## Reliability findings and changes

### Razorpay verification

**Fixed in this batch:** the original route loaded and saved an order after the
provider fetch. Two valid requests could both read the pending state, both save
success, and emit duplicate notifications. Persistence now uses one MongoDB
conditional transition constrained by customer, provider order, method,
payment state, and pending fulfillment state. The first verified request wins;
an exact retry reads the already persisted matching payment and returns
success without emitting another notification. A conflicting payment identity
gets HTTP 409. Legacy orders that have a Razorpay order ID but no explicit
`payment_method` remain eligible for this transition and are marked Razorpay
when confirmed.

**Creation race addressed:** the order now stores a durable
`razorpay_order_creation_state` before the provider call. The atomic conditional
claim lets only one request call Razorpay. A concurrent request receives an
in-progress conflict, and a retry after persistence returns the stored
provider order ID. The final update only matches an empty provider order ID,
so it cannot replace a saved identity.

**Uncertain provider outcome limitation:** this application does not have a
documented provider idempotency key for this order-creation call or a durable
provider-operation record that can recover a result after a lost response.
Transport errors, process interruption, and persistence failures therefore
leave the claim fail-closed as `creating` or `uncertain`; they do not trigger a
second provider create automatically. Only explicit provider rejection
responses known to mean the request was rejected release the claim for retry.
An operator must reconcile the order using provider records/notes before any
future recovery procedure clears an uncertain claim. This provides at-most-one
automatic create attempt, not exactly-once provider creation. A process crash
may leave `creating` indefinitely until that recovery is performed.

The Razorpay Orders API exposes order lookup by provider order ID and defines
the receipt as a unique reference; this does not itself provide a documented
idempotency guarantee for repeating this create request. Recovery must not
assume receipt reuse safely returns the original order.

If the provider captured money and the app crashed before local persistence,
the customer callback can be retried if the callback identifiers were retained;
the server refetches provider state before applying the conditional update. If
the browser loses those identifiers, PrintNAI has no webhook or provider-side
reconciliation worker to discover the capture. Do not infer that the customer
was not charged from a local pending order.

### UPI

- The schema declares a unique partial multikey index named
  `payment_claims_utr_unique`; app startup does not prove that the physical
  index exists. UPI selection and submission check the physical index and
  fail closed when it is absent.
- Claim submission is normalized and conditional. Same pending UTR retries
  return the existing state; a UTR already used elsewhere conflicts.
- Shop approval and rejection use atomic predicates against the pending claim.
  A concurrent approval/rejection has one winner. Only the winner emits a
  status event.
- Each claim stores its UTR, submission time, status, decision actor/time, and
  rejection reason. A resubmission appends another claim. The separate
  `payment_verification_audit` records approved evidence, including the UTR;
  this duplicates sensitive reference data and should be access-controlled
  and retained only as required.
- Historical orders that predate `payment_claims` may contain only the scalar
  `payment_utr`; they cannot reconstruct earlier attempt history.

### Payment audit trail

UPI has per-attempt decision actor, timestamp, and rejection reason. Manual
shop approvals also append an audit record. Razorpay stores provider order ID,
payment ID, signature (schema-excluded from normal selection), verified status,
and verification time on the order, but has no separate immutable event log,
explicit verifier actor/source field, or duplicate provider-event identity.
There is no webhook, so webhook replay/out-of-order behavior is currently
inapplicable. If webhooks are later approved, raw-body signature verification
must happen before JSON parsing; the webhook secret must remain distinct from
the API key secret, and durable event identity must be stored before
acknowledgement.

## Read-only reconciliation

`server/scripts/payment-reconciliation-report.mjs` checks local order
consistency only. It reports counts of method mixing, verified Razorpay records
missing provider IDs, verified Razorpay orders still awaiting fulfillment,
advanced fulfillment without verified payment, terminal orders with verified
payment, and UPI scalar/history disagreement. It never updates data, calls
Razorpay, guesses whether money
moved, confirms a payment, or initiates a refund. The launcher refuses every
database except the exact isolated test database and clears inherited database
and Razorpay configuration.

A production-capable reconciliation process cannot be built from current local
records alone: it needs trusted provider payment lookup evidence, durable
provider payment/event identifiers, operator-visible evidence, and a reviewed
process for resolving discrepancies. Keep any resulting action manual and
audited. Do not add automatic refunds.

## UPI unique-index migration plan (not run here)

Before any non-test rollout:

1. Back up the target database and verify restore procedures.
2. Read-only audit legacy `payment_utr` and all `payment_claims.utr` values;
   classify missing, null, malformed, normalization collisions, and duplicates
   across orders. Normalize only after review; do not silently rewrite claim
   history or invent actor/time fields.
3. Resolve duplicate references with the business owners and preserve the
   original values and resolution record. Reject index rollout if unresolved
   duplicates remain.
4. Create `{ "payment_claims.utr": 1 }` as unique index
   `payment_claims_utr_unique`, partial filter `{ "payment_claims.utr": { $type:
   "string" } }`. Verify `getIndexes()` reports the exact key, name, unique
   flag, and partial filter before enabling UPI submissions.
5. Rollback means disabling UPI claim submission while retaining records. Do
   not drop a live uniqueness index as an emergency rollback without explicit
   data-risk review.
6. After deployment, verify the physical index and application fail-closed
   check, run duplicate-reference rejection checks, and monitor duplicate-key
   conflicts. This repository does not contain or run the production migration.

## Test and validation status

The new unit tests cover HMAC signature handling, provider payment/order/status/
amount/currency matching, concurrent single-winner persistence, idempotent
retry, and conflicting payment identity. The isolated MongoDB integration test
uses an individually generated order document, performs concurrent atomic
updates, and deletes only its own document in cleanup. The report launcher
uses only the established isolated security-test configuration.

Passing local checks do not establish live Razorpay behavior, webhook behavior,
staging correctness, or production readiness.
