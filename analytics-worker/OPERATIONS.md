# Durable match aggregates

No Cloudflare resources are created by this repository. An operator must create a
D1 database, replace the placeholder database ID in `wrangler.toml`, apply
`schema.sql` once to the fresh database, configure the Worker's `MATCH_ANALYTICS_TOKEN`
secret, and deploy the Worker including its daily UTC Cron Trigger. Set the server's `MATCH_ANALYTICS_URL` to its
HTTPS `/ingest` endpoint and `MATCH_ANALYTICS_TOKEN` to the same 32–256
character URL-safe secret. Do not put the secret in configuration files or logs.
Deploy the D1 Worker before starting the new server; the old Analytics Engine
endpoint and new batch protocol are incompatible. Existing Analytics Engine
data and previously lost in-memory batches are not migrated.

For example, from the repository root with a compatible Node.js and Wrangler,
after verifying the account, quotas and privacy requirements:

```powershell
npx wrangler d1 create red-dragon-match-metrics --config .\analytics-worker\wrangler.toml
# Put the returned database ID in the D1 binding in wrangler.toml.
npx wrangler d1 execute red-dragon-match-metrics --remote --config .\analytics-worker\wrangler.toml --file .\analytics-worker\schema.sql
npx wrangler secret put MATCH_ANALYTICS_TOKEN --config .\analytics-worker\wrangler.toml
npx wrangler deploy --config .\analytics-worker\wrangler.toml
```

Check that the configured D1 database is new and empty before applying the
schema; never run it as a reset. Wrangler's current releases require Node 22.19
or later. Configure Render's matching private settings only after the Worker
and its database are ready, and verify a controlled event before relying on
the reports.

The server migrates database versions 0, 1, 2 and 3 to version 4 transactionally.
Back up the SQLite database consistently, including any WAL, before upgrading;
older servers reject version 4. Keep the database on durable disk. When analytics
is disabled, pending batches remain on disk and startup logs a warning; new
events are not collected until analytics is re-enabled. Partial or invalid
credentials still prevent startup. Check the backlog with:

```sql
SELECT event_day, COUNT(*) AS pending_batches,
       SUM(CASE WHEN sealed = 0 THEN 1 ELSE 0 END) AS open_batches
FROM match_metrics_outbox GROUP BY event_day;
```

In D1, query UTC event-day totals over a half-open date range, for example:

```sql
SELECT event_day, COUNT(*) AS batches,
       COALESCE(SUM(json_extract(payload, '$.starts')), 0) AS starts,
       COALESCE(SUM(json_extract(payload, '$.completions')), 0) AS completions,
       COALESCE(SUM(json_extract(payload, '$.joins')), 0) AS joins,
       COALESCE(SUM(json_extract(payload, '$.exits')), 0) AS exits,
       COALESCE(SUM(json_extract(payload, '$.queueAdmissions')), 0) AS queueAdmissions,
       COALESCE(SUM(json_extract(payload, '$.queueWaitMs')), 0) AS queueWaitMs,
       COALESCE(SUM(json_extract(payload, '$.matchDurationMs')), 0) AS matchDurationMs
FROM match_metric_batches
WHERE event_day >= '2026-12-01' AND event_day < '2027-01-01'
GROUP BY event_day
ORDER BY event_day;
```

`event_day` uses the game server's UTC clock when the event group is recorded;
it does not change on retry. Day boundaries seal the previous open batch. D1
`received_at` is ingestion time and may be much later. Monitor clock accuracy,
delivery errors and the outbox; reports exclude undelivered or uncollected
events and cannot resolve individual times within a day.

D1 retains batch details for 180 UTC calendar days: today and the preceding
179 days. The daily Worker job atomically advances a persistent cutoff watermark
and deletes earlier days. Those details are permanently deleted from the live
analytics table; Cloudflare-managed backups and time travel have their own
retention policies. Cleanup is asynchronous and missed or failed Cron runs delay
deletion and enforcement; alert on Worker errors and a missing or stale cutoff:

```sql
SELECT cutoff, date('now', '-179 days') AS expected_cutoff
FROM match_metric_retention WHERE singleton = 1;
```

Ingestion rejects any batch older than the watermark with HTTP 410. The server
logs operator intervention and keeps that batch in its SQLite outbox, blocking
later batches until reconciled; do not silently discard it. Future event days
are rejected with HTTP 400, so check the game server's UTC clock. The watermark
itself must be retained indefinitely and never moved backward or recreated:
reapplying `schema.sql` to an existing database is deliberately rejected. The
watermark is initialized for a fresh database at the current 180-day cutoff.
Old retries and restored game-server backups below that cutoff need manual
reconciliation; they cannot be re-ingested normally.

Protect and independently record the highest committed watermark before any D1
restore. Restoring D1 to an older snapshot without first restoring at least that
watermark and atomically deleting records below it can admit old retries again.
If the watermark is lost, safe automatic reconciliation is not possible. The
deduplication guarantee applies only to unchanged retries with their original
event day and ID; IDs and payloads are no longer retained after expiration,
so this is not a global exactly-once guarantee.

Version 3 outbox rows have no recoverable event day. Migration seals and retains
them with a NULL `event_day`; it does not guess a date. An undated row stops
delivery with an explicit error and requires operator reconciliation before
later rows can be sent. Disabled analytics can still start with these rows
preserved. Never silently delete them or assign a day without supporting
evidence; exact event-level timing cannot be reconstructed from aggregates.

The server retries oldest sealed batches, up to 100 per interval. A 409 means
an ID is already associated with a different event day or payload; it is retained and
blocks later deliveries until an operator reconciles the databases. Never
blindly delete or change an ID. Restoring an old SQLite backup with an open
batch already ingested by D1 can cause such a conflict.

At 10,000 local batches, recording that needs another batch fails rather than
discarding events. SQLite disk exhaustion also fails the associated operation.
This is a row bound, not a byte limit on the game database or WAL; provision
and monitor disk separately. Failed checkpoint operations halt the affected
room; delete operations roll back. Delivery outages alone do not stop gameplay
while there is room in the outbox.

Starts and queue admissions/wait are recorded in the starting checkpoint;
joins in the room save; explicit exits in the room save or deletion; and
completions/duration in the final checkpoint. Each group commits atomically
with its SQLite state. Queue entry and elapsed time are in memory until a
successful start, and a crash loses the queue. Match duration starts after the
start checkpoint and ends before the completion checkpoint; interrupted
matches cannot resume after restart. A crash or disconnect is not counted as
an explicit exit, matching the existing event semantics. Socket notifications,
in-memory state and SQLite cannot be committed together; a process failure
after commit but before notification can leave a committed event unseen by a
client. Shutdown or automatic cleanup is likewise not an explicit exit.
