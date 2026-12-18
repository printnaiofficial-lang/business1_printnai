# UPI claim index requirement

Customer UPI claims are accepted only when MongoDB reports the physical
`payment_claims_utr_unique` index as unique. Mongoose declares this index on
`Order`, but PrintNAI disables automatic index creation, so the schema alone is
not sufficient. The API returns `503` for UPI selection/submission until the
physical index is present.

Required index:

```javascript
db.orders.createIndex(
  { "payment_claims.utr": 1 },
  {
    unique: true,
    name: "payment_claims_utr_unique",
    partialFilterExpression: { "payment_claims.utr": { $type: "string" } }
  }
)
```

The isolated `printnai_security_test` database has been verified with this
index. No development, staging, or production index was created by this work.

## Before any non-test deployment

Treat this as a required data migration and schedule it separately. First back
up the target database, then audit all existing `payment_utr` and
`payment_claims.utr` values for missing, malformed, and duplicate references.
Older orders store only the current UTR in `payment_utr`; their historical
attempts are not represented in `payment_claims`. A migration must preserve
those values and their known status without inventing decision actors or
timestamps, and must resolve duplicates before creating the index. Verify the
index with `getIndexes()` before enabling customer UPI claims. This repository
does not include or run that production migration.
