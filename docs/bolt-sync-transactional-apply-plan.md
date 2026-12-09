# Bolt Sync — Transactional Apply Plan

## Status

Design only. This document does not deploy code, change database schema, enable writes, or call the live Bolt API.

## Why an atomic apply is required

The current Edge Function performs separate vehicle, driver, and assignment mutations. If a later mutation fails, earlier mutations may already be committed. A successful dry-run validates the external payload but does not prove that database writes will be atomic or safe.

## Findings from the draft company migrations

Static review of PR #32 found these draft files:

- `supabase/migrations/20261026190000_company_fleet_foundation.sql`
- `supabase/migrations/20261026200000_company_memberships_and_integrity.sql`

They are not applied migrations and must not be treated as production schema.

The first migration adds `company_id` to `vehicles` and `drivers`, backfills existing rows to the `simplicity2take` company, and makes both columns NOT NULL. The second adds `company_memberships` and an assignment trigger that rejects a driver/vehicle pair when their company IDs differ. However, the migration's own comments and review identify that tenant RLS remains incomplete.

Before the Bolt RPC can be implemented, the company foundation needs to be validated in a disposable Supabase project. In particular:

- Confirm that the `s2t_is_admin()` and `profiles` dependencies exist and have the expected security behavior.
- Test the backfill and idempotency with representative existing data and baseline row counts.
- The assignment guard currently permits a row when either assignment ID is NULL; verify both columns are independently NOT NULL or change the guard to fail closed.
- The guard does not protect against changing `drivers.company_id` or `vehicles.company_id` while assignments already exist.
- The draft adds ownership only to drivers and vehicles; assignments, documents, platform history, reports, and CarTrack data still need their own tenant access rules before external companies are enabled.
- Do not assume that a company membership row alone authorizes write operations. The role and server-side authorization rules must be explicit.

## Required architecture before enabling writes

1. **Fetch and validate outside the write transaction**
   - Authenticate the caller and authorize them through a trusted role/membership source, not a hard-coded email.
   - Resolve exactly one explicitly mapped company/tenant.
   - Fetch every Bolt page and validate response envelopes, pagination completion, required identifiers, and duplicate identities.
   - Build a normalized, bounded import payload. Do not write partial pages.

2. **Apply through one database transaction**
   - Introduce a reviewed PostgreSQL function/RPC that accepts the complete normalized import payload and the resolved company scope.
   - Validate the company scope again inside the transaction.
   - Upsert all vehicles and drivers and reconcile assignments in the same transaction.
   - Any failed validation or SQL operation must roll back the entire import.
   - Return counts and conflict identifiers only after commit; never report success before the transaction commits.
   - Do not implement the RPC until the company migrations and table constraints are tested and the ownership model is settled.

3. **Tenant isolation**
   - Every vehicle, driver, and assignment must be associated with a company/tenant using the approved schema.
   - Every lookup and mutation must be scoped to that tenant; global matching by plate, email, phone, or external UUID is not sufficient.
   - Enforce authorization in trusted server/database code and maintain appropriate RLS policies. Do not rely on client-supplied company IDs.
   - Service-role Edge Function queries must perform their own authorization checks; RLS does not automatically constrain service-role operations.

4. **Identity and assignment concurrency**
   - Review and add tenant-scoped unique constraints for external Bolt IDs and normalized fallback identifiers where business rules permit.
   - Add a database-enforced invariant preventing more than one active vehicle assignment per driver within the relevant scope, if that is the confirmed business rule.
   - Handle uniqueness conflicts explicitly and preserve historical assignment rows. Never silently close or delete historical assignments to make a sync pass.
   - Use transaction-level locking or an equivalent concurrency strategy so overlapping syncs cannot create duplicate active assignments.

5. **Failure-injection tests**
   - Prove rollback when a vehicle, driver, or assignment mutation fails midway.
   - Test duplicate source IDs, duplicate fallback identities, cross-company identifier collisions, and ambiguous existing records.
   - Test concurrent sync attempts for the same company and driver.
   - Verify a failed transaction leaves all three entity groups unchanged.
   - Test that dry-run performs no Fleet-table reads or writes, and that writes remain blocked unless both independent opt-ins are present.

## Release gates

- [ ] Company migrations applied and tested only in a disposable environment, with row counts and rollback evidence.
- [ ] Company ownership transfer and NULL assignment behavior explicitly handled.
- [ ] Tenant RLS coverage reviewed for all fleet and operational data.
- [ ] Trusted administrator/role authorization implemented and tested.
- [ ] Transactional RPC reviewed against the tested schema.
- [ ] Tenant-scoped constraints and RLS reviewed.
- [ ] Failure-injection and concurrency tests pass.
- [ ] Dry-run reconciliation reviewed against expected Bolt counts.
- [ ] Explicit approval obtained before deployment or any live sync.

## Operational safety

The current dry-run still obtains a token and calls the live Bolt API; it only avoids Fleet-table reads/writes. Do not invoke it without explicit authorization to make live provider requests. Keep `BOLT_SYNC_ALLOW_WRITES` disabled until every release gate above is satisfied and the operation is explicitly approved.

## Internal V1 implementation candidate (2026-12-09)

The single-company launch decision supersedes the earlier multi-company dependency for this candidate only. The Edge handler now invokes the atomic RPC from migration `20261209120000_internal_bolt_atomic_apply.sql` once per confirmed snapshot. No direct mutation fallback remains. Preview supplies a UUID and SHA-256 of the normalized, deterministically ordered snapshot. Confirmation refetches and rejects changes before the RPC. The database independently digests the JSONB and records the committed outcome. The preview digest is a consistency check, not an authorization token; active-admin and server write gates still apply.

An authenticated admin can query the receipt by UUID without requesting the provider, even when writes are disabled. The portal uses that lookup if the confirmation response fails. Unknown means potentially still in flight, not rollback; preserve the reference and investigate before issuing a new synchronization. Browser-local recovery across reloads is described below.

Synthetic handler tests cover disabled writes, missing confirmation metadata, changed snapshots, one atomic call and status recovery. Database rollback and idempotency tests remain in the existing suite. Release requires migration validation on disposable Supabase, deployed Edge/portal compatibility testing, and explicit authorization; do not activate the gate or contact the live provider.

### Recovery across browser restarts (2026-12-09)

Before confirming, both portals persist only the opaque operation UUID in origin-local browser storage and verify it was stored. The next click after reload or sign-in queries that receipt only; it cannot start another write while an unresolved marker exists. Clear only on a matching committed receipt, confirmed success, or a matching explicit pre-RPC no-write refusal. Same-origin tabs use Web Locks; browsers without the lock or durable storage may preview but cannot confirm. No credentials, names, snapshot, or digest are persisted. An unknown receipt can indicate an in-flight or never-sent request, so there is no automatic expiration or retry. For a permanently unknown reference, an administrator must review the database receipt and server execution history in an authorized environment before any manual resolution. This mechanism is per browser origin, not shared across devices; clearing browser storage defeats local recovery. Do not treat it as a cross-device lock. All tests use mocks and fictitious data; no real API invocation or migration.

### Cross-device operation gate (2026-12-09)

The new internal-only migration reserves one durable pending operation globally after snapshot validation and before any data mutation. A second confirmation receives a recorded rejection; an already-pending identifier never starts a second RPC. The reserved RPC updates the operation to committed in the same transaction as the fleet data and receipt. Failure or process interruption after reservation leaves the gate pending (no TTL or automatic release). An authorized administrator must establish whether the original request is definitively stopped and review the receipt before any manual resolution in a controlled environment. There is deliberately no public reset operation. Browser recovery understands recorded rejection. The legacy underlying atomic function is service-role-only; migration and Edge version must be coordinated and the old handler must not be used when enabling writes. No partner calls, real data or deployment were performed.

### Administrative recovery candidate (2026-12-09)

The new migration provides a service-role cancellation RPC for a specific pending operation. It locks the same operation row as the reserved apply before reading the receipt. If the apply commits first, cancellation returns its receipt and does not modify it. If cancellation obtains the lock first, the operation becomes rejected and any delayed reserved apply fails the pending-state check. Cancellation does not undo committed fleet changes. The audit records the authenticated administrator UUID, selected reason and timestamp; service role cannot update/delete audit rows. No arbitrary free text is stored.

The authenticated Edge handler exposes read-only `pending_only` lookup and `cancel_pending` with the exact reference, a supported reason, explicit `confirm_recovery:true` and separate server opt-in `BOLT_SYNC_ALLOW_RECOVERY=true` (disabled by default). Actor identity comes from the authenticated session. No provider request occurs for either administrative action. The existing browser recovery can recognize the rejected state; an administrative UI is described below. Keep the write and recovery gates disabled until the coordinated migration, Edge version, admin controls and disposable validation are approved. Do not use the legacy unreserved apply entry point.

### Administrative portal controls (2026-12-09)

Both internal portal variants now expose a manual status lookup in Settings → Bolt Fleet. The lookup is read-only and never contacts the provider. The server reports whether the separate recovery opt-in is enabled. Only a validated pending UUID and timestamp enable the cancellation button, and the administrator selects a reason and confirms the exact operation. If the response is lost, the portal queries status once, not the cancellation endpoint again; unknown retains the local marker and requires review. A matching rejected or committed outcome clears only the corresponding local marker. Session changes and detached panels suppress late responses. No cancellation is executed by loading the page.

This is a release candidate, not an enabled production feature. Tests use synthetic sessions and mocked responses; browser/Edge integration in a disposable environment remains a release gate. An operation that was never reserved can leave an unknown browser marker; explicit recovery is described below.

### Integrated isolated validation (2026-12-09)

`node --test tests/internal-bolt-end-to-end.test.cjs` executes both actual portal implementations against the actual Edge handler and six migration files in a fresh PGlite database per portal. The Supabase SDK adapter runs parameterized SQL with the service role; authentication, transport and Bolt API are synthetic fixtures. It checks read-only preview, successful commit with lost response, assignment creation, failure injection inside SQL and rollback, durable marker through simulated reload, blocked recovery, driver denial, audited administrator cancellation with lost response, and subsequent synchronization without duplicate records. The test verifies provider calls do not occur during recovery and counts actual rows/receipts. No network, real credentials or hosted project.

These are integrated functional tests, not a hosted Supabase or real-browser validation. The local browser launcher was unavailable (Chromium executable missing); no browser pass is claimed. The unknown marker for a request interrupted before reservation is addressed below. Keep both gates disabled pending actual disposable deployment and review.

### Recovery before reservation (2026-12-09)

An interrupted confirmation can leave an opaque browser UUID without any server operation. The new migration serializes first reservation and cancellation with a transaction-scoped advisory lock specific to the internal Bolt fleet. Cancellation of an unrecorded reference creates a durable rejected operation and audit entry in one transaction; a delayed reservation of that UUID is rejected. Existing pending operations retain the row-lock/receipt protection. No fleet data is changed by cancellation, and a different pending operation is unaffected. The administrator must still explicitly confirm the exact local UUID and reason, with the separate server recovery gate enabled. When no global pending operation exists, both portals look up a valid local marker: a committed/rejected receipt is reconciled, while an unknown result permits explicit audited closure only. Never infer failure from absence alone.

The integrated synthetic tests simulate a confirmation dropped before reaching the handler, then replay the delayed request after recovery and verify no extra receipt or duplicate data. The real PostgreSQL CI adds races in both reservation/cancellation orders. No hosted database changes, provider calls or deployment.


### Remove legacy public apply entry point (2026-12-09)

The sixth migration moves the legacy unreserved function into the dedicated `s2t_bolt_internal` schema and updates the reserved wrapper to call it explicitly. The public RPC no longer exists, so an obsolete Edge handler fails closed. Schema usage and function execution are restricted to the service role. The internal implementation remains callable by trusted service-role SQL; the schema **must not** be exposed in PostgREST/Supabase API configuration. No Supabase configuration file is tracked in this repository; confirm that condition in disposable homologation, refresh the API schema cache there and verify that the legacy public RPC is absent before enabling any gate. The integrated tests install the full ordered migration chain and verify the wrapper still works, unreserved/legacy calls fail, and anonymous/authenticated roles cannot access the internal schema.
