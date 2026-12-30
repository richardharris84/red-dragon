# Private analytics foundation

This is a **synthetic-data-only** implementation in development. It is not
deployed and must not yet be used with real visitor or player information.
The website and game have experimental analytics integration and choice controls
that are disabled unless `VITE_PRIVATE_ANALYTICS_URL` is configured; do not
configure that variable or `VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER` for
production. Do not configure the server's `PRIVATE_REPORT_GAME_URL` or
`PRIVATE_REPORT_GAME_TOKEN` either. This work does not change the existing
anonymous aggregate analytics service. The schema is not a migration for a
live database.

The report illustrates event-level visits, rooms and matches, exact IP and
room filters, the requested time windows and pagination. A missing value is
not evidence that an event or link exists. Matching IP addresses are not proof
of identity. An IP filter also includes game events linked to the same browser
when a matching visit falls within the selected period; this does not establish
which IP was used for a game. Existing anonymous metrics cannot reconstruct
these records.

The Worker requires both the expected Cloudflare Access application audience
and owner email, and fails closed if the authenticated `ctx.access` context
is missing or does not match. It ignores client-supplied identity headers.
The SQL schema permits only the listed fields, with no free-form event payload.
There is deliberately no deployment configuration, logging pipeline or
production database. Tests create an in-memory database with synthetic records.

`collector.js` implements a separately hosted, fail-closed collector. It
requires explicit enabling, an approved HTTPS privacy notice and version,
exact website origin, a Cloudflare rate-limit binding, D1, and separate
server-ingestion and subject-signing secrets. It uses Cloudflare's request
country rather than a browser-supplied country. EEA countries, the UK,
Switzerland, EU outermost regions and unknown or Tor locations require an
affirmative choice; other recognized countries are modeled as opt-out for
visits. This grouping is not a determination that default-on collection is
lawful in those countries. IP geolocation is imperfect and cannot establish a
person's legal rights or ensure compliance. The website must display the
reviewed notice and choice and must not submit or attach a subject until the
applicable choice has been made. The operator supplied
`dragonislesapp@gmail.com` as the deletion-request contact; the reviewed notice
is still required.

The collector validates bounded fields, rejects client-supplied game IPs,
requires a separate game-server token, and prevents revoked subjects from
submitting further events. Withdrawal deletes the subject and linked live
events. A hash of the subject's random secret remains for ten minutes to
prevent delayed registration requests from recreating withdrawn data; this
short-lived revocation guard and provider backups must be disclosed. The
collector has not been verified against production Cloudflare routes or
service bindings. In particular, do not rely on its site IP header until the
operator verifies the direct Cloudflare request path and protects alternate
routes and same-zone Worker subrequests. Render game-side IPs are deliberately
unavailable.

The policy version must change whenever the notice or applicable consent
requirements change. A version change blocks game events until the browser has
obtained the current notice and recorded the appropriate choice. The
Cloudflare rate limiter is approximate and per-location; it is not a strict
account-wide quota or a replacement for WAF and cost controls.

The experimental browser client uses a separate game credential so the game
server does not receive the deletion secret. As a temporary fail-closed
measure, the collector accepts game events only after an affirmative choice
for the current policy, including in opt-out regions. The operator now wants
default-on private reporting wherever legally permitted; that policy has not
been implemented or verified. Do not deploy the integration until eligible
regions and legal bases have been reviewed and regional changes, previously
issued credentials, cross-tab races and in-flight requests have been addressed
and verified.
Browser-tab synchronization alone cannot enforce these requirements at the
collector. Credentials must go only to a verified trusted game server.

The experimental game service can accept a delivery queue when explicitly
configured or injected for synthetic tests; the settings must remain unset in
production. The browser can send an affirmative-choice game credential only
when a separately configured exact WSS server advertises the feature; that
server must be verified before deployment. It records room and match lifecycle
events for connected participants whose game credential has been attached; it
cannot report a match end for a participant whose connection is absent at
completion. Completed-unit counts include hero revivals; completed-building
counts exclude starting buildings. A reconnect is recorded as another room join.

The queue is bounded and held only in server memory: queued events can be lost
on a crash, restart or shutdown, and delivery and capacity failures must be
monitored. Withdrawal cancellation and notification must be verified across
all relevant game connections and failures; collector-side revocation is still
required for requests already in flight. These mechanisms do not delete
provider logs or backups.

If browser storage fails during an opt-out, the current tab retries withdrawal
before re-enabling collection, but it cannot reliably notify other tabs or
preserve that pending choice across a reload. The interface reports this
failure instead of claiming collection stopped. This limitation also requires
resolution before production use.

Before any real data is collected or this report is deployed, complete the
website consent and withdrawal controls, game integration, delivery and
deletion of queued events, an approved notice including the contact, privacy
review of the actual implementation, provider/account verification, monitoring, and
operational retention of logs and all other copies. Keep analytics failures
from blocking gameplay. Do not collect chat, passwords or reconnect
credentials. This implementation alone does not fulfill those requirements.

The read path excludes records older than 90 days. The cleanup handler atomically
advances a monotonic retention watermark and deletes older rows when invoked;
the storage functions reject events older than that watermark. There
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
