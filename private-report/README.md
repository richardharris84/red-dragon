# Private report prototype

This is an isolated, **synthetic-data-only** prototype. It is not deployed,
has no collector or integration with the game, and must not be used with real
visitor or player information. It does not change the existing anonymous
aggregate analytics service. The schema and interface are not a final
collection or retention design.

The report illustrates event-level visits, rooms and matches, exact IP and
room filters, the requested time windows and pagination. A missing value is
not evidence that an event or link exists. Matching IP addresses are not proof
of identity. Existing anonymous metrics cannot reconstruct these records.

The Worker requires both the expected Cloudflare Access application audience
and owner email, and fails closed if the authenticated `ctx.access` context
is missing or does not match. It ignores client-supplied identity headers.
The SQL schema permits only the listed fields, with no free-form event payload.
There is deliberately no deployment configuration, ingest endpoint, logging
pipeline, production database or browser instrumentation in this prototype.
Tests create an in-memory database with synthetic records. An isolated storage
function validates a versioned, bounded event, rejects unknown fields, and
deduplicates unchanged event IDs. It is not connected to any request handler
or game service and does not verify the provenance or validity of an IP
address. It is suitable only for synthetic tests.

Before any real data is collected or this report is deployed, the operator
must obtain legal review and decide the lawful basis and any required consent
or user choice. Complete an independently reviewed event-ingestion and
delivery design: verify trusted IP sources, validate every field and bound
event volume, provide deduplication and failure reporting, keep analytics
failures from blocking gameplay, and address deletion requests and retention
of queues, logs and other copies. Do not collect chat, passwords or reconnect
credentials. This prototype alone does not fulfill these requirements.

The read path excludes records older than 90 days. The cleanup handler atomically
advances a monotonic retention watermark and deletes older rows when invoked;
the isolated storage function rejects events older than that watermark. There
is no scheduled trigger in this prototype. Cleanup failures, delayed scheduling,
database restoration, copies, backups and D1 Time Travel require an operational
plan and monitoring.
The owner accepted 90 days in the live report plus the provider backup window;
this is not a guarantee of deletion from backups at day 90.
The retention watermark must never be recreated or moved backward. Any future
restore procedure must reconcile it with an independently preserved highest
committed watermark and remove expired rows before allowing access or writes.

Any future deployment must configure and verify an owner-only Cloudflare
Access application across all Worker routes, domains and previews, bind an
isolated D1 database, and verify that service bindings cannot bypass the check.
Cloudflare documents that `ctx.access` is absent for service binding calls and
Workers behind the Static Assets router; this Worker deliberately denies those
requests. Access restrictions do not prevent authorized Cloudflare account
administrators from accessing D1 directly. Confirm account permissions and
test the real configuration before placing any real data in the database.
See https://developers.cloudflare.com/workers/configuration/cloudflare-access/.
