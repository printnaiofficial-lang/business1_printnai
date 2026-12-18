# PrintNAI Admin Web and API Security Review

**Review date:** 2026-11-26  
**Review type:** Source-based, read-only security audit  
**Scope:** Admin Web authentication/API handling and backend `/api/admin` routes  
**Overall score:** 80/100 (heuristic)  
**Overall risk:** Moderate

## Executive summary

All 11 routes registered under `/api/admin` apply `authenticate` followed by
`requireAdmin`. The middleware verifies the Bearer JWT, reloads the account,
and checks active status, admin role, and normalized email against
`ADMIN_EMAIL`. No unprotected route within the admin router was found.

The primary concern is that the shared password login endpoint accepts an
`admin` role and returns an admin-role JWT. This is a confirmed code path and
conflicts with a Google-only admin authentication policy if that policy is
exclusive. It still requires a valid active admin account and password; it is
not an unauthenticated admin bypass.

Other source-level concerns are unpaginated shop listings, very high maximum
page numbers on other lists, no rate limiter visible in the reviewed server
source, permissive default CORS, full Shop documents in approval responses, and
best-effort activity logging. Deployment-level protections and production
configuration were not verified.

## Findings

| # | Severity | File | Lines | Finding | Confidence |
|---|----------|------|-------|---------|------------|
| 1 | 🟡 MEDIUM | [auth.ts](server/src/routes/auth.ts#L183-L245) | 183-245 | Password login accepts an admin role and issues a JWT; this bypasses Google-only sign-in if Google is the required policy. A valid admin password is still required. | 8/10 |
| 2 | ⚪ LOW | [admin.ts](server/src/routes/admin.ts#L175-L222) | 175-222, 321-456, 800-924, 1087-1118 | Shop listings are unpaginated; other list queries allow very high page values. No source-visible rate limit was found. External controls are unverified. | 7/10 |
| 3 | ⚪ LOW | [index.ts](server/src/index.ts#L79) | 79 | Default CORS allows any origin. This alone does not bypass Bearer-token authorization. | 8/10 |
| 4 | ⚪ LOW | [admin.ts](server/src/routes/admin.ts#L1195-L1252), [Shop.ts](server/src/models/Shop.ts#L5-L35) | 1195-1252, 1292-1342, 5-35 | Approval/rejection responses return the full updated Shop document, including fields unnecessary to the caller. | 9/10 |
| 5 | ⚪ LOW | [admin.ts](server/src/routes/admin.ts#L1236-L1247), [adminActivityLog.ts](server/src/services/adminActivityLog.ts) | 1236-1247, 1329-1340 | Shop changes remain successful if activity-log persistence fails. Settings updates and password-based admin logins are not recorded by this activity logger. | 9/10 |

No critical or high-severity findings were identified in the reviewed source.

### 1. Password-based admin login

`POST /api/auth/login` verifies an active user and password. Its role allowlist
includes `customer`, `shop_owner`, and `admin`; the handler then calls
`createToken(userId, role)` and returns that token
([auth.ts](server/src/routes/auth.ts#L143-L245)).

The separate Google admin endpoint verifies the Google credential against
`GOOGLE_CLIENT_ID`, requires a verified email matching `ADMIN_EMAIL`, and
requires an existing active admin account
([auth.ts](server/src/routes/auth.ts#L359-L441)). Admin Web uses Google sign-in
([Login.tsx](apps/admin-web/src/Login.tsx#L8-L42)).

`requireAdmin` later checks the database role and configured email, so the
password path does not grant access to arbitrary admin-role accounts. The
Shop Web frontend rejects a non-shop-owner response before storing the token,
but that client-side check does not prevent a direct caller from receiving
the server-issued token.

**Status:** Code behavior confirmed; whether password login is intentionally
permitted for the configured admin is a policy question. If Google is
exclusive, prevent `/api/auth/login` from issuing admin tokens. Otherwise,
document the fallback and apply the intended controls to it.

### 2. Query limits and rate limiting

`GET /api/admin/shops` and `GET /api/admin/shops/pending` return all matching
records without pagination or a result limit. Customers, orders, and activity
logs cap page size at 100, but allow a page number up to 1,000,000. Order
search also gathers all matching customer/shop IDs before fetching the
paginated order result. These routes require admin authorization, so the
impact is constrained to authenticated admins or compromised admin accounts.

No rate-limiter references were found in the inspected server source or
`server/package.json`. This does not establish whether an edge gateway or
hosting platform enforces limits.

**Status:** Source-level query-cost risk confirmed; exploitability and
production-scale impact unmeasured. Consider pagination for shop lists,
realistic page ceilings, query-cost controls, and a verified rate limit.

### 3. CORS

The server installs `cors()` without explicit options
([index.ts](server/src/index.ts#L79)). Its default policy is broad. The shown
configuration does not enable credentialed cookies, and all admin routes
still require a valid Bearer token.

**Status:** Configuration confirmed; no CORS-only authentication bypass was
identified. Restrict allowed origins to deployed clients as defense in depth.

### 4. Shop response minimization

The shop directory uses a projection of shop fields and populates owner name.
The pending applications endpoint returns selected shop fields and owner
name/email/phone. These endpoints are admin-protected.

The approve and reject handlers return the full updated Shop document. The
Shop model includes owner/contact information, payment QR/UPI fields, location,
pricing, and approval metadata. No password or JWT field is part of the Shop
model. The frontend does not use the returned Shop object.

**Status:** Full-document response confirmed; exposure is limited to
authorized admins. Prefer a minimal response such as `{ shopId,
approvalStatus }`.

### 5. Activity logging reliability

Approval and rejection update the Shop first and record activity afterward.
Logging errors are caught and written to the server console; the API still
returns a successful mutation response. No retry, outbox, or reconciliation
mechanism was found in the inspected handler/service.

The activity service validates administrator/target IDs, action, target type,
and description length. Recorded descriptions in the reviewed call sites are
static and do not include passwords or tokens. The logger is called for
Google admin login, shop approval, and shop rejection; it is not called for
password-based admin login or settings updates.

**Status:** Best-effort behavior and logging coverage confirmed. Consider
durable/retryable audit recording and logging settings/admin authentication
events where required by policy.

## Admin route authorization inventory

Every route below is mounted under `/api/admin` and applies
`authenticate` → `requireAdmin`. The first requires a valid Bearer JWT; the
second reloads the user and checks active status, database role, and normalized
email against `ADMIN_EMAIL`.

| Method and full path | Input validation | Operation, data, pagination and logging |
|---|---|---|
| `GET /api/admin/shops` | Optional status must be `all` or an allowed approval status. | Reads projected shop fields and owner name. No pagination or activity log. |
| `GET /api/admin/customers` | Search max 100 characters; status enum; positive page and limit. Search regex is escaped. | Reads name/email/phone/active/date fields. Page max 1,000,000; limit max 100. No activity log. |
| `GET /api/admin/orders` | Search max 100 characters; status enum; positive page and limit; valid ObjectId is handled explicitly. Search regex is escaped. | Reads selected order fields and populated customer name/email and shop name/city. Page max 1,000,000; limit max 100. Search resolves all matching customer/shop IDs first. No separate order-detail route was found. |
| `GET /api/admin/analytics` | Period must be `7days`, `30days`, `90days`, or `12months`; the server derives the date range. | Reads aggregate summaries, trends, status and print distributions, and top shops. Multiple aggregations run per request; no activity log. |
| `GET /api/admin/activity-logs` | Page/limit bounds; action enum; valid `YYYY-MM-DD` dates with `from <= to`; search max 100 characters and bounded terms. | Reads selected administrator/action/description/target/date fields. Page max 1,000,000; limit max 100. No activity log for reads. |
| `GET /api/admin/settings` | No user input. | Reads support email, phone, and update time only. No activity log. |
| `PATCH /api/admin/settings` | Requires a nonempty object containing only support email/phone; validates type, length, and format. | Writes only allowlisted fields using `$set`. No activity log. |
| `GET /api/admin/shops/pending` | No user input. | Reads selected pending-shop fields and owner name/email/phone. No pagination or activity log. |
| `GET /api/admin/dashboard/stats` | No user input. | Reads customer/shop/approval/order counts. No activity log. |
| `PATCH /api/admin/shops/:id/approve` | Validates shop ID and administrator ID; update filter requires pending status. | Writes approval status and metadata, then attempts activity logging. Log failure does not roll back the mutation. Returns full Shop document. |
| `PATCH /api/admin/shops/:id/reject` | Validates shop ID and a 1–500 character reason; update filter requires pending status. | Writes rejected status/reason, then attempts activity logging. Log failure does not roll back the mutation. Returns full Shop document. |

No unprotected route registration was found in the admin router. No source-visible
rate limiter was found; external protections were not verified.

## Security checklist

| Area | Assessment |
|---|---|
| JWT security | `JWT_SECRET` must exist and be at least 32 characters; no fallback is visible. Standard tokens expire after 15 minutes. Runtime secret configuration was not inspected. |
| Authentication | Google login validates audience, verified email, configured admin email, active account, and admin role. Password login also issues admin-role tokens. |
| Authorization | All 11 admin routes use both authentication and admin authorization; DB role, active status, and configured email are rechecked. |
| Input validation | Enums, bounded strings, dates, ObjectIds, settings field allowlisting, and rejection reason validation are present. |
| MongoDB query safety | Reviewed routes build filters from validated values and escape search regexes; no raw client query object is passed through. |
| Rate limiting | None found in the inspected server source/package. External gateway controls are unverified. |
| CORS | `cors()` has no explicit origin restriction. |
| Data exposure | Customer password hashes are excluded. Shop/customer/order lists expose operational/contact data to admins; approval mutations return more Shop fields than needed. |
| Logging | Static descriptions and validated IDs; approval/rejection logging is best-effort. Settings and password admin login are not logged by this service. |
| Settings | PATCH permits only support email/phone and validates them; GET returns only those fields and update time. |
| Frontend token handling | Admin JWT is stored in localStorage and sent as a Bearer token; logout clears token/user. XSS impact was not assessed. The API base URL is hardcoded to localhost in source. |

## Recommended priority

1. Decide and enforce whether admin password login is permitted; if Google is
   exclusive, prevent password login from issuing admin tokens.
2. Paginate shop lists, reduce the maximum page ceiling, and verify/add
   appropriate rate limiting.
3. Restrict CORS origins and return minimal approval/rejection responses.
4. Make audit recording durable and cover settings changes and supported admin
   login methods where required.
5. Verify production API base URL and HTTPS configuration.

## Scope and limitations

Files inspected include `server/src/routes/admin.ts`, `server/src/index.ts`,
`server/src/routes/auth.ts`, `server/src/middleware/auth.ts`,
`server/src/auth.ts`, the Shop/User/AdminSettings/AdminActivityLog models,
`server/src/services/adminActivityLog.ts`, and the Admin Web API helper,
login, and app components.

This was a source-based review only. No live server, production environment,
database, or malicious payloads were used. Deployment-level rate limiting,
CORS overrides, TLS/API URL configuration, and performance at production data
volume remain unverified.

The audit itself changed no source files and no MongoDB records. This report
was created afterward as the requested deliverable.
