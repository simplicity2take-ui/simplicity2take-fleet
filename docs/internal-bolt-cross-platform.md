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
