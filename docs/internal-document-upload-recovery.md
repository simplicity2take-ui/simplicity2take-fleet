# Browser-local recovery for interrupted document uploads

Both portal entry points share the same recovery module. Before an upload, a browser-local
receipt records an operation UUID, SHA-256 scope fingerprint, and revision/phase information.
A second tab cannot initiate another operation for the same account while the first holds the
browser's exclusive lock. No file bytes, names, direct links, recipients or access tokens are
written to the receipt.

After closing or reloading the form, select the identical original file, type and destination.
The next save asks the provider to recover the original operation, never to create a second
file. If the database may already have saved, check the recovered file association first.
An already committed row is acknowledged without updating it; an uncommitted save must match
the original metadata, recipients and expected revision. A receipt is removed only after a
confirmed save or confirmed prior association.

This does not provide cross-device persistence, nor recovery after browser storage is removed.
A browser without secure storage, SHA-256 or Web Locks fails closed. If the operation was
interrupted before the reservation or file existed, the provider may not be able to prove
the outcome; do not clear browser storage to bypass that state. Reconcile the operation
before initiating another upload. No provider, database or production configuration changes
are included in this browser change.

Checks: isolated portal retry tests, journal/account isolation tests, and a localhost
Chromium two-tab/refresh test in the automated checks workflow. All fixtures are synthetic.
