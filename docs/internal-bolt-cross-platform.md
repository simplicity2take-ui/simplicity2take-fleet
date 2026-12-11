# Bolt v2 / Uber cross-platform identity confirmation — candidate

The current Uber Fleet roster provides registration/VIN and email/phone pairs, independently
of historical imports. A restricted diagnostic can compare one pair at a time against the
complete Bolt v2 catalogue of the configured company. The result contains only counts and
a classification, including the number of unresolved historical trips attached to exact
matching Bolt identifiers via the existing service-only aggregate RPC.

No real vehicle, driver, contact, VIN or UUID is hardcoded in the source or test fixtures.
A unique pair must be unique on both comparison channels. Repeated or split evidence is
ambiguous; contact numbers normalize Portuguese international/local formatting conservatively.
The diagnostic requires an active administrator, checks authorization again before and after
provider/RPC access, rejects use on the write endpoint and never emits a write receipt.
The UI clears inputs on use, session change or navigation and does not store them.
No schema deployment or historical update is required. Deployment of the isolated
preview function and page remains subject to specific production authorization.

## Owner-confirmed driver identity workflow (2026-12-11)

- A newly detected driver, even with exact contact evidence, must be presented to the owner for confirmation before creating or associating a Fleet driver. Never auto-merge based on name, phone or email alone. Existing confirmed platform IDs may continue to match their assigned driver.
- Show a restricted admin review list with provider labels, platform IDs, masked contact evidence, suggested existing record (or new record), and Confirm / Correct / Reject actions. Record who confirmed and when; retain rejected or conflicting cases without applying them. Do not send messages automatically.
- Keep one canonical driver record. Preserve confirmed alternative email addresses and telephone numbers per source (Uber, Bolt, Fleet) without overwriting primary contacts or granting login access. The current scalar columns cannot represent multiple contacts: a dedicated admin-only contact-alias relation and review flow are required before storing additional values. Normalize conservatively (case-insensitive email and Portuguese local/international phone formats); never assume missing data means a different contact. If a contact is shared across drivers, block automatic association and request owner review. Never log raw contacts or put actual identities into repository fixtures.
- The decision to associate identities is separate from changing historical trip attribution, driver-vehicle assignments, login credentials or payroll. These operations need their own guarded workflow. Preserve history.
- Required acceptance tests: first-time driver with exact pair remains pending until confirmation; different names and contacts can be confirmed as one driver; conflicting contact or platform ID cannot silently merge; repeated imports do not duplicate records or confirmed aliases; corrections are auditable; non-admin access denied; aliases never authenticate a driver; no changes to historical trips or payroll from contact confirmation.
- Vehicle cross-check remains independent: match normalized plate and validate VIN when available; active missing Fleet vehicles should be reviewed and registered once, not duplicated. Separate account eligibility/activity status from evidence of completed trips and current online/service status.

This section records the owner-approved requirement. The first implementation candidate is in `supabase/sql/internal-driver-contact-review.sql` and `driver-identity-review.html` / `.js`. It has an admin-only persistent queue for manually entered or service-inserted proposals, immutable decisions, audit actor/time, conservative contact normalization, conflict checks against existing drivers and confirmed proposals, and a masked review UI. Confirmed rows preserve alternative contact evidence without touching canonical IDs, login or trips. New driver creation remains a separate existing workflow after owner confirmation. The automated roster producer, authoritative historical ID/alias resolver, confirmed decision correction workflow, real Data API/browser tests, production schema review and deployment remain outstanding. This SQL proposal is intentionally outside the automatic migration path. Run `node --test tests/internal-driver-contact-review.test.cjs tests/driver-identity-review-ui.test.cjs` with the existing pinned PGlite test dependency.

## Roster discovery candidate

The new `bolt-driver-review` endpoint accepts only `{"discover":true}`, requires an active admin, a fresh admin check, the one configured Bolt company, a complete bounded roster and explicit enablement `BOLT_REVIEW_DISCOVERY_ENABLED=true`. It calls `s2t_queue_driver_identity_reviews` from `supabase/sql/internal-driver-review-discovery.sql` (after the contact review SQL). The service-only RPC rechecks the actor, queues unknown identifiers, suggests only nonconflicting contacts, never confirms a proposal, and does not reopen rejected records. The existing read-only diagnostic remains isolated. The admin page has an explicit discovery button; no periodic job is enabled. The generic queue accepts a verified Uber roster too, but there is no Uber API or verified automated roster importer connected to it yet. An unknown driver requires owner confirmation before creation. Canonical driver identifiers, trips and payroll remain untouched. Existing confirmed identifiers with new contact changes and corrections to confirmed evidence require a separate flow. Deployment and real end-to-end testing remain outstanding.

Local verification: 18 existing Bolt sync regression tests, 2 discovery tests (SQL and mocked edge endpoint), and 1 UI test passed. No provider or production database write occurred during these tests.

## Production validation (2026-12-11)

Owner authorized release of the isolated review feature. Applied contact review/discovery SQL and the separately protected database activation gate (`internal-driver-review-discovery-gate.sql`); the gate starts disabled and was explicitly enabled after deployment. The optional environment variable may still disable the endpoint. Deployed only `bolt-driver-review` v2 with gateway JWT verification and independent active-admin verification. Published the two review-page files on main at `ecd202e40b667e1c1a4b3bf458f91d523271c2ea`; both GitHub push checks passed. The existing Bolt sync and preview endpoints were not replaced.

Real authenticated browser discovery returned 107 provider roster entries, 78 new pending proposals, 29 unchanged. Database postflight confirmed 78 pending, 0 confirmed, 30 canonical drivers and 15,321 unchanged trip records. Of the pending roster entries, 1 has completed trip evidence in the loaded historical data; the others lack such evidence within that data (not proof of inactivity). 17 use a provider deleted-account email domain. Priority should be based on current activity and completed trip evidence, not catalogue presence alone. The verified admin page is `https://fleet.simplicity2take.com/driver-identity-review.html`. The user must confirm individual matches. Uber roster discovery/import remains separate and outstanding. No paid service or scheduled job was enabled.
