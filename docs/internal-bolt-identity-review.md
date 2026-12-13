# Bolt v2 — identity review (candidate, not deployed)

The existing aggregate diagnostic remains unchanged. This optional mode of the isolated
`bolt-fleet-preview` handler calls a separate service-role-only, STABLE SECURITY INVOKER
RPC (`supabase/sql/internal-bolt-identity-review.sql`), after checking the active administrator
and fleet company, then rechecks authorization before returning the result.

For missing historical identifiers, the result contains only provider name or plate,
trip count, classification, and a local name/plate for a unique two-field candidate.
No emails, phone numbers, VINs, UUIDs, reusable sync receipts or digests leave the RPC
response; no raw provider data is logged. Exact normalized contact or vehicle pairs
must match uniquely on both sides; a single matching field, duplicate, or preexisting
different external association remains unresolved. Current catalogue identity is
not evidence of historical assignment. No automatic creation or update is implemented.
Tests use fictitious data in a disposable read-only database.

Separate production authorization is required to install the read-only RPC, redeploy
the isolated preview function and publish an administrator-only view, if needed.
Existing production Bolt synchronization must remain unmodified.
