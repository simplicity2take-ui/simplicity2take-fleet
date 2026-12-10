# Uber import authorization and traceability

Only POST requests from an authenticated, active administrator profile may reach CSV processing or privileged writes. Authorization uses the server profile record, never editable user metadata or client-supplied roles. Missing, inactive, driver or failed profile lookups fail closed. Gateway JWT validation remains enabled.

Preview is supported only for status and trip reports. Asking for preview on another report is rejected before reading or writing its rows. Non-status/non-trip reports require a valid declared date interval, with actual calendar dates and start no later than end. A provided interval is validated for all report types.

Actual import attempts emit structured Supabase function log events: started, then succeeded or failed, with a request UUID, authenticated actor UUID, report type, declared interval, SHA-256 of the input, received/response row counts, timestamps and HTTP status. CSV contents, contact fields, credentials and raw error text are excluded. Previews do not emit an import-success event.

These logs are subject to existing platform retention. They are not permanent database audit rows: the current service role has no INSERT privilege on audit_log, and this change does not broaden it. No new table, grant, secret, paid service or schedule is introduced.

Every trace keeps coverage_verified=false. Neither a successful upload, a filename interval, a source hash nor the earliest/latest trip proves a complete export. Logs cannot alone authorize driver inactivity. Confirmed identities, complete source scope and successful coverage of both platforms remain required. No existing trips, lifecycle states, assignments or historical dates are changed by installing this handler.

Regression: tests/uber-import-authorization.test.cjs exercises authorization before body access, invalid periods, preview behavior, successful and failed writes, malformed input, trace correlation and exclusion of private CSV content. Tests mock all network writes. Rollback source is the handler in main commit 980d72c38a9ba262b4621efc22278443982b1ec8, verified identical to installed version 23 before this change.

## Revocation during an import

The internal-release candidate verifies the same bearer token and actor again immediately before every privileged database write (all eight report types) and before returning status or trip previews. A rejected token, changed identity, inactive or non-administrator profile, or failed profile lookup stops the operation without starting a write. The existing failure trace records the outcome of an actual import attempt. The check is not atomic with the database write: a request already submitted cannot be cancelled by this check. No real CSV, provider credentials or records are used by the regression matrix.

The two portals also bind a report selection to the initiating administrator's session generation and user ID. They pin the bearer token for preview and import, check the session after every asynchronous stage and after confirmation, and suppress stale results/errors after account changes. Only one report operation may run per portal session. If the server acknowledges a write but list refresh fails, the portal reports the saved write rather than prompting a retry. This is a client-side boundary, not a substitute for the server checks or a cross-device idempotency guarantee. A request already transmitted can still finish. Tests exercise delayed reads/previews, changed identities, an invalidated session, duplicate submissions and refresh failures using fictitious data.

## Conflicting trip references within a CSV

Trip imports deduplicate equivalent normalized rows with the same exact source reference. Contradictions in driver identity/name, vehicle identity/plate, status, timestamps or distance block the complete CSV before preview or persistence, regardless of row order; the error reports only the count of distinct conflicting references. For equivalent undated rows, a request-local observation timestamp avoids artificial conflicts. This does not resolve conflicting historical imports, case variants of existing textual references or concurrent writers; those require a separate historical reconciliation/transactional review.

## Historical trip identity guard (internal candidate)

Apply migration 20261210143000 before replacing the Edge handler in an isolated environment. The service-only invoker RPC performs a conditional UPSERT under the unique trip key, rejecting an entire batch if any known internal driver/vehicle, platform identity or normalized plate contradicts a stored value. Missing identities preserve established associations; unknown identities may be enriched. Other trip facts retain their previous update semantics. No trigger interferes with foreign-key deletion rules or Bolt writes. Historical conflict errors do not expose references. Preview remains indicative and does not check historical identity; the write is authoritative. The PGlite regression verifies rollback, permissions, enrichment, equivalent plates and FK behavior; independent concurrent connections and real provider validation remain pending.

## Historical conflict preview and independent connections

For exact UUID-shaped trip references already queried by the importer, preview and save now compare stored internal/external driver and vehicle identities and normalized plates before showing confirmation or submitting a write. Unknown values do not conflict. The whole report is rejected with a count only. Non-UUID textual references remain covered by the authoritative UPSERT, not this preliminary lookup; a concurrent change after the preview is also checked by that UPSERT. The disposable PostgreSQL concurrency harness now covers two independent connections racing on a new trip, enriching an existing trip with contradictory vehicles, and saving an incomplete concurrent report. It checks blocking via pg_blocking_pids, atomic rollback of the unrelated row, and retention of the first committed identity. No connection URL or external database is accepted.

## Exact textual reference preflight

Migration 20261210150000 adds a service-role-only, stable invoker RPC returning aggregate counts of existing trips and conflicting identities. It accepts exact textual references as JSON parameters, including references that are not UUID-shaped, without constructing provider-controlled URL filters. Only identity fields are sent; no historical rows or IDs are returned. The handler rejects malformed counts before any write. Bolt rows are excluded. This does not canonicalize case variants, repair historical duplicates or close the interval between preview and write: the atomic write guard still checks the exact stored reference. Apply both Uber migrations before updating the handler in isolation.
