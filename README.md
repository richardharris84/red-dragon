# Red Dragon Isles

An original, browser-based island RTS built with JavaScript and Three.js. Commanders gather resources, build strongholds, lead heroes, and challenge neutral red dragons.

**Free public playtest:** [Play Red Dragon Isles](https://dragonisles.app/). The hosted client connects to the game server automatically; players do not need to enter a server address.

**Development build:** the game is being playtested, not presented as a finished AAA production. Mobile browser emulation does not certify performance on a physical phone.

## Contents

- [Play locally](#play-locally)
- [Modes and controls](#modes-and-controls)
  - [Desktop](#desktop)
  - [Mobile / touch](#mobile--touch)
- [Heroes and objectives](#heroes-and-objectives)
- [Ask Josh the Dragon](#ask-josh-the-dragon)
- [Match capacity and reconnect](#match-capacity-and-reconnect)
- [Configuration](#configuration)
  - [Cloudflare Web Analytics](#cloudflare-web-analytics)
  - [Automatic bot protection](#automatic-bot-protection)
  - [Optional aggregate match analytics](#optional-aggregate-match-analytics)
- [Production infrastructure](#production-infrastructure)
  - [Cloudflare: DNS, proxy and analytics](#cloudflare-dns-proxy-and-analytics)
  - [GitHub Pages: static frontend](#github-pages-static-frontend)
  - [Render: Linux game service](#render-linux-game-service)
  - [Deployment and verification](#deployment-and-verification)
  - [Cloudflare: asset caching](#cloudflare-asset-caching)
  - [Search discovery](#search-discovery)
  - [Alternative frontend hosting](#alternative-frontend-hosting)
  - [Backups and operations](#backups-and-operations)
- [Codebase audit prompt](#codebase-audit-prompt)
- [Validation](#validation)
  - [Measurement baseline](#measurement-baseline)
- [Original work and references](#original-work-and-references)

## Play locally

Use Node.js 22 LTS (Node 20.19+ also runs the current development build).

```powershell
npm ci
npm run server
```

In another terminal:

```powershell
npm run dev
```

Open <http://127.0.0.1:5173>. Create a named room or select one from the server list. A room may optionally require a password. The host can close human slots, set human alliances and choose one or two computer opponents per human. A visible 120-second countdown starts when the host is alone, all connected guests are ready, or all four human slots are filled; a full room starts without waiting for readiness. Each new arrival resets the countdown. The host can also select **Set sail** without waiting for readiness, and open slots need not be filled. Roster or setting changes reset the countdown, and disconnected humans must reconnect before a match can start. At capacity, eligible rooms enter the start queue; a host who cancels the wait can start manually or change the lobby to begin a new countdown. Existing lobbies created before the ratio setting require the host to choose a ratio before starting. Older lobbies with more than four human occupants retain reconnect credentials, but extra players must leave before the match can start.

An indeterminate loading indicator is shown while the game initializes; artwork may continue loading afterward. Commander name is required for creating or joining a room. It starts blank on a first visit; your last entered name is remembered in this browser and remains editable. The server rejects commander and room names detected by an English profanity filter; automated filtering can miss variations or incorrectly flag names. Reconnecting uses your saved match identity without requiring a new name. The welcome screen and in-game menu include **Report an issue on GitHub**, opening the repository's issue form in a new tab; submitting an issue requires GitHub sign-in.

Choose **Story** beside How to play to read **Under the Red Wings** without leaving the game. The welcome screen also links to its separate story page, which is readable without JavaScript and links back to the game.

The local defaults bind to loopback. A phone cannot reach your computer through its own `localhost`. Use an approved HTTPS frontend and WSS server deployment for internet/mobile multiplayer.

## Modes and controls

- Up to four humans can join, each starting on a separate island with one computer opponent by default, or two if the host chooses 1 Human : 2 Computers. Two islands are side by side, three form a triangle, and four form a 2×2 grid; bridges connect their edges for ground units.
- The host assigns teams for free-for-all or alliances. Each slot has the same starting resources; there is no hidden handicap. Allied vision is shared; resources and control are not.
- Destroy all of an opponent's buildings to eliminate them. The last surviving team wins.

The maximum roster has not been certified on the hosted server tier. Local timing and browser emulation are not production capacity guarantees.

### Desktop

Click or drag to select; Shift adds units. Ctrl-click one of your units to select matching units visible on the battlefield. Right-click moves, gathers, attacks or picks up visible loot. Workers build and gather. **A** then click an enemy attacks it; click ground for attack-move. **M** then click ground orders a March, which ignores enemies until the destination; **S** stops. Idle and attack-moving army units prioritize nearby visible enemies attacking allies while retaining their normal automatic engagement. **Ctrl+1–9** saves groups; **1–9** recalls them. Move the mouse near the battlefield's edges, use arrows, or middle-drag to pan; wheel zooms; **Space** finds your hero. Edge scrolling speeds up nearer the edge, including over resources, and stops over the battle panel and controls, while dragging, using dialogs, losing focus, or leaving the browser window. Scroll south at the battlefield edge above the panel. Resources remain targetable while edge scrolling. WASD pans when nothing is selected.

The battlefield shortcuts select your army, workers or hero, stop selected units, and cancel targeting. **Idle Peasant** cycles through workers without orders or an active combat target and centers the camera.

Hover or select a gold deposit or tree to see its resource type, remaining amount and your assigned worker count. Selected workers' gathering targets are ringed in gold or green, and the resource panel separates gold/lumber assignments and carried amounts. Resources enter your treasury only when delivered to a Hearthhold. The Armory trains your combat units. Select a production building to see its queue countdown and a progress bar for the unit currently training. Use **Set rally** and click ground to send its future recruits there; each building keeps its own rally point.

When a tree is exhausted, a Peasant delivers any remaining lumber and continues to the nearest reachable known tree. If no known tree is reachable, the worker stops.

Select a Peasant and choose **Move** for Command and movement orders or **Build** for buildings. Construction requires a currently visible site and a footprint on dry ground clear of units, resources, structures and the trader. The placement footprint is green for a clear visible site, red for an invalid site, and amber when nearby fog makes the result uncertain. On mobile, tap once to place; if the server rejects the site, the building remains selected so you can try another location. Buildings fade when they obscure a visible unit. To resume an interrupted building, select workers and right-click it (or use **Command** then tap on touch).

Placement checks the footprint's center and four corners for dry ground. It also checks circular entity clearances: the building and entity radii plus 0.25 world units for units or 1 world unit for other entities. A unit just outside the visible footprint can therefore block construction; move it farther away and try again. A trader requires an additional 4 world units from the building's center beyond its radius. The preview uses the latest visible snapshot, so moving or hidden obstacles can make the server's final check differ.

Heroes learn skills with the `+` buttons and cast learned active skills using **Q/W/E/R** and a target click. Equipment is passive; click consumables to use, Shift-click items to drop. The neutral trader sells items when your hero is nearby.

### Mobile / touch

Both portrait and landscape are supported:

- Tap selects; drag pans; two fingers pinch to zoom.
- On phones, the welcome setup starts collapsed. Use **Start** to open it and **Hide panel** to see more of the island.
- **Command** makes the next tap a contextual move/attack/gather/pickup order.
- **Select area** makes a drag select your army instead of moving the camera.
- **Army**, **Workers** and **Hero** provide quick selection.
- **Map** toggles the minimap. Panel tabs expose orders, hero abilities, and items.
- Choose an inventory slot and use **Drop selected item** to drop equipment.
- **Cancel** clears an armed order. A pan, pinch or cancelled gesture does not issue a tap command.

In the war room and match, open **🗣️ Chat**, choose everyone or allies, type a message and press Enter. The server delivers allied messages only to the sender's current allies. Recent messages are held in memory for their authorized recipients to recover on reconnect; chat is not saved to SQLite and clears on server restart or room deletion. Messages are limited to 240 characters and five sends per ten seconds per player.

Original synthesized music, sound cues and sea ambience are enabled by default. Playback starts automatically where permitted, or after your first interaction when the browser blocks autoplay; later interactions retry if activation was blocked. The intro and lobby feature an original 80 BPM stadium-hip-hop anthem: dark piano chords, deep bass, war drums, a horn, swung hats and a choir-like synth. It contains no recording, sample, lyrics or melody from an existing song. Starting a match crossfades to the existing heroic-fantasy score with horn-like lead, sustained harmony, plucked strings and restrained marching percussion; leaving returns to the intro anthem. Each eight-bar score is generated once on first use into a natively looped mono buffer (about 2 MB each at 22.05 kHz), yielding between bars, with no dependency, live note scheduler or recurring synthesis work. Only the current screen's score is audible beneath action cues and sea ambience. Mute/unmute everything together in Menu; your preference is remembered across visits. Audio suspends while the page is hidden. Graphics settings support slower devices. Units have distinct tools, armor, hoods and robes, with walking and worker-tool animation; buildings have role-specific silhouettes and moving banners.

The top navigation credits **Built by Richard Harris**, linking to [his GitHub profile](https://github.com/richardharris84) in a new tab without leaving the match.

Computer opponents in island rooms use **Easy** and the default hero. Each computer has its own alliance, opposing all humans and other computers. Easy deals half damage, plans every eight simulation seconds instead of four and does not initiate planned enemy-base raids for the first five simulation minutes; it still defends and can fight neutral camps. Computer army production orders are also paced more slowly. There is **no extra unit cap** or resource bonus. In legacy three-slot rooms, the creator can still select **Normal**, which plans every four seconds; saved slots without a difficulty setting remain Normal.

Computer workers, rangers and menders appear as goblins; their guards and heroes appear as orcs. Their unit roles and team colors remain unchanged.

Human players can choose Human or Elf in their lobby slot. Elves use original stylized artwork and the same roles, statistics, and hero abilities as Humans. All connected players must use an Elf-compatible client before anyone can select Elves.

The host can choose Fantasy Heartlands instead of the default Dragon Isles map. Heartlands is connected land with neutral settlements, each protected by four fighting guardians in newly started games. Their cottages and other scenery are decorative and do not block units or provide gameplay buildings. The player whose unit defeats a camp's final guardian receives 200 gold once. Clearing a camp with a building or neutral unit awards no gold, and camps cannot be captured again. Existing matches keep their original guardians.

Fantasy Heartlands loads its converted scenery and two animated guard characters automatically from `assets.dragonisles.app`, outside the public source repository. Scenery appears at Heartlands resources and camps, with varied tree shapes, sizes and foliage colors; characters appear as neutral camp guards. Dragon Isles retains its original artwork. If the hosted files cannot be loaded, the game reports the problem and uses the original artwork; reload to retry. The hosted GLBs must remain self-contained and available with CORS access for the game origin. Only use and distribute converted assets as their licenses permit.

The supplied procedural Combat actions are simple unarmed gestures, not polished weapon combat. Their poses were visually reviewed outside a live match.

Computer players reserve at least 20% of their combat units, including heroes, near their own base; the reserve can defend against nearby threats. The reserve is rounded up and reassigned as armies change.

The beginner guide shows a compact tip after ten active-play seconds, then at most once every thirty active seconds. Tips fade after twelve active seconds, avoid unavailable actions, and do not pause or block battlefield orders. Timing stops while disconnected, paused, hidden, unfocused, or in a dialog. Progress covers selection/camera, both resources, movement, completed construction/training/research, resumed construction, attack/attack-move/stop, hero skills, and item pickup/buy/use/drop. Completing your first building does not end the full guide. Accepted commands and authoritative completion evidence prevent failed orders or starting buildings from counting. Progress is remembered in this browser; Menu offers hide/show and reset without changing your match or reconnect key.

Choose **Getting Started** from Menu or a beginner tip to open a non-blocking checklist of six trials. Collect 1,000 gold and 500 lumber by delivering gathered resources to a Hearthhold; train three Peasants there; complete a new Armory and House; and train two combat units at an Armory. The initial House and hero do not count. Trials can be completed in any order and progress carries across matches in this browser. Use the checklist's reset button to start the trials again; resetting beginner tips does not reset the trials. The game server must support the walkthrough for progress to be tracked; deploy the updated server before publishing the updated client.

## Heroes and objectives

Choose Ashwarden (frontline), Cinderweaver (caster), or Tidekeeper (support). Earn experience and skill points up to level 10; ultimates unlock at level 6. Revive a fallen hero at an Oath Sanctuary. Fallen heroes drop their inventory.

Hero combos: Tidekeeper Undertow Drenches enemies for 4 seconds, so Cinderweaver Fireburst creates Steam Burst for 180 damage and a 2-second 50% slow. Ashwarden Cinder Sweep creates a Cinder zone; cast Taunt while enemies are inside to make Molten Retaliation deal 120 fire damage when they strike the Ashwarden within 3 seconds.

Red-dragon bosses award **gold and lumber only**; they cannot be recruited. Neutral camps are dangerous, including to unfinished construction.

On connected-island maps, causeways open for 45 seconds and close for 30 seconds, with a 10-second closing warning. The central Red Dragon shrine activates for 60 seconds every 3 minutes; the team holding the marked ring at the end receives 300 gold and 120 lumber.

## Ask Josh the Dragon

Before creating or joining a match, choose **Ask Josh the Dragon** on the intro screen. Ask a short question (up to 240 characters). Josh gives simple, playful game advice shown beside an AI-generated dragon portrait, including a word from your question. The advice is rule-based, not an AI service, and does not create a room. Answers do not repeat within the same tab until the distinct advice has been exhausted; this history survives refresh and is cleared on match exit or tab close. The server still generates and archives the classic `cowsay` output.

Josh starts with **100 distinct pre-generated cowsay replies** covering ten game topics. Archived replies are reused immediately; new ones are generated by the original command and saved before success is reported. Every unique complete reply, including the player's word and full ASCII output, is retained without an automatic limit or expiry in the `josh_messages` table of the existing SQLite database. Duplicate replies are not added again. The collection survives restarts and is included in normal SQLite backups; it is not publicly browsable or served to other players as chat history. Questions themselves and commander identities are not recorded by this feature, but a word from the question is retained. The question dialog discloses this and warns against personal or sensitive input. Monitor disk usage: the requested unlimited archive shares storage with saved matches, and a full disk can affect both. Archiving failures are visible errors, not successful replies.

The 100 checked-in seeds were generated with the original Perl program. To regenerate after changing the advice bank, run `npm run prepare:josh` with Perl available. This uses one offline Perl process rather than spawning 100 processes on startup; no request waits for seeding.

The existing game server runs the original Perl `cowsay` as a separate process, using a fixed dragon cowfile and standard input, not a shell command assembled from player text. The endpoint is `POST /ask-josh` with JSON containing the question and tab-local answer history; plain-text requests remain supported. It uses the same exact allowed origins as multiplayer. Requests are limited to 2 KiB for JSON or 1 KiB for plain text, two concurrent processes, and 60 attempts per minute across the server. Generation is cancelled after eight seconds; the browser cancels the entire request, including response reading, after ten seconds. Closing Josh cancels the request. Failures are visible and never replaced with fake replies.

A warm server should answer within ten seconds. **A sleeping host can take longer to wake up**; in that case, the deadline produces an error and the player can retry. GitHub Pages cannot run Perl by itself. Deploy the updated Node server and its vendored cowsay files before publishing this client. No new Render service, disk, Docker migration, paid AI, or npm dependency is required. The Render build command checks Perl syntax. On Windows, Git for Windows includes Perl; set `PERL_BIN` to its absolute `usr\bin\perl.exe` path when running the server or tests.

The unmodified cowsay 3.03 script, dragon cowfile and GPLv3 license are included under `server/vendor/cowsay`, from [upstream commit 99058032db7cafbc507a3fbe8cae6be2d9f65ee3](https://github.com/tnalpgge/rank-amateur-cowsay/tree/99058032db7cafbc507a3fbe8cae6be2d9f65ee3). These remain a separately invoked program under their [own license](server/vendor/cowsay/LICENSE).

## Match capacity and reconnect

The Node server owns the simulation. Clients never calculate authoritative damage, economy, item ownership or movement, and do not receive hidden live enemy state.

At most one match runs at once; additional ready rooms wait in a FIFO queue of up to 32 rooms. The host can cancel the wait, and roster or readiness changes cancel it automatically. Wait times are not guaranteed. This precaution is not a capacity or cost guarantee.

This server version limits matches to four humans; the live service requires deployment of this version for that limit to take effect. The four-human limit, square layout, incremental visibility update and revised scheduler have not been certified on Render. In a 120-second synthetic four-human/eight-computer battle on a Windows workstation using Node 20, the revised scheduler achieved 0.974 overall, but four of 24 complete five-second windows fell below 0.95 (minimum 0.80). All four humans survived, with 175 acknowledged commands and no rejected commands. Clients shared CPU with the server, so this is not a Render or full-match measurement. In two separate 100-tick local comparisons on the same square-map battle fixture, the revised simulation used approximately 19% and 30% less process CPU than the previous simulation and produced identical final game states. These short comparisons exclude real networking and do not establish full-match capacity.

The following hosted measurements predate these latest changes:

**Estimated maximum for planning at a 0.95 or higher tick rate: about two concurrent human players in one active match**, each with two computer opponents, on the 1 CPU / 2 GB Render service. In a 20-minute simulated test, the server measured 0.997 overall and at least 0.99 in every complete five-second window; a four-human test missed the 0.95 window target. This estimate is provisional, not a guaranteed safe limit: the two-human test did not complete a match, and all simulated humans were eliminated. Real-player behavior and larger battles may perform differently; waiting-room and website-user capacity are unmeasured.

**Former eight-human limit:** on the current tier, a simulated eight-human, sixteen-computer match ran for about 310 seconds before a client-observed ten-second tick ratio dropped to 0.895 and the test was stopped. That single network-observed window is not a full-match server-side measurement; we do not know a sustained eight-human tick rate. This server version no longer admits eight humans. Additional matches cannot run concurrently under the current one-match limit; they wait in the queue.

The simulation targets 20 ticks per second. The server schedules against a monotonic deadline to reduce timer drift and skips missed deadlines after a full-period overrun rather than issuing an unbounded catch-up burst. A server sustaining a 0.895 tick ratio would advance about 17.9 ticks per real second, so game-time actions such as movement, combat and construction would progress more slowly; overloaded updates and commands can also feel delayed or uneven. The observed 0.895 above was estimated from client snapshots, so network timing may have affected it.

The battlefield buffers authoritative snapshots and renders entity positions approximately 300 ms behind their arrival, adding 150 ms of presentation delay compared with the earlier buffer. In a synthetic 5 Hz, 60 FPS test with 150 ms one-way latency and alternating ±50 ms jitter, the interpolated position held for 87 of 239 measured frames with the earlier 150 ms buffer and none with the 300 ms buffer. This is not a guarantee under larger jitter or packet delays. Movement and combat rules remain on the server; HUD, targeting and game decisions continue to use the latest server snapshot.

When supported, state updates are sent as versioned entity, player and fog deltas after an initial full snapshot. Older clients receive full snapshots unchanged. Delta negotiation is tied to the same WebSocket session, and mismatches or reconnects fall back to a full synchronized view.
The [measurement baseline](#measurement-baseline) compares full and delta state frames for the same filtered snapshots; its result is specific to the measured workload and does not prove that every match saves 50% or that all fog-of-war paths are leak-free.
Ground, target, pickup, rally and cast orders show a local battlefield marker immediately while the acknowledgment arrives. Successful acknowledgments briefly retain the marker in green; rejected orders flash it in red. The marker is presentation only and does not change authoritative movement or combat.

For planning, do not treat the configured four-human roster as a verified safe upper limit or assume two matches can run at once. The service currently admits **one active match**. An earlier isolated 20-second test of simultaneous eight-human and one-human matches at 1:2 achieved 0.862 overall tick rate in an opening fixture and 0.775 in a developed battle fixture; every complete five-second window was below the 0.95 target in both runs. Those former workloads are no longer supported by the admission limits. These local runs shared CPU with synthetic clients and do not measure Render capacity or full matches.

The configured maximum is **four human players in one active match**, with one or two computers per human; it is not a verified safe production capacity. In historical tests before this change, after deploying the blocked-target optimization on the 0.5 CPU, 512 MiB Render instance, remote simulated-client tests of two, four and eight humans at the 1:2 ratio each sustained a two-minute opening/early-combat workload, with observed overall tick ratios of 0.996, 0.997 and 0.998 respectively. A longer eight-human 1:2 test was stopped when a rolling ten-second observation fell to 0.898. Six- and four-human 1:2 tests stopped after approximately 308 and 504 seconds when rolling observations fell to 0.893 and 0.895 respectively. An eight-human 1:1 test stopped after 309 seconds at 0.877.

On the former tier, a simulated one-human, two-computer match reached a winner after 629 seconds, observing 0.997 overall and no approximate five-second window below 0.955. A two-human, four-computer match reached a winner after 741 seconds and observed 0.996 overall, but one approximate window was 0.913. A four-human, four-computer 1:1 match reached a winner after 990 seconds and observed 0.995 overall, with one approximate window at 0.915. The simulated humans had been eliminated by the end of all three matches, so none demonstrates active human participation throughout.

The production service was then upgraded to **1 CPU and 2 GB RAM**. On this tier, an eight-human, sixteen-computer 1:2 test stopped after 310 seconds when a rolling ten-second observation fell to 0.895. A four-human, eight-computer test observed 0.997 overall for 825 seconds before an order was rejected because a selected unit was no longer alive; that run did not finish. A second four-human test reached a winner after 1,128 seconds, observing 0.993 overall, but approximate five-second windows fell as low as 0.915. All simulated humans were eliminated by the end.

Subsequent tests used direct server-side tick timing. A four-human, eight-computer 1:2 test ran for approximately 819 seconds before a client-observed safety stop; its server-side overall ratio was 0.995055, with 163 complete five-second windows, a minimum of 0.89 and two windows below 0.95. A two-human, four-computer 1:2 test ran for the 1,200-second limit; its server-side overall ratio was 0.997397, with 240 complete windows, a minimum of 0.99 and none below 0.95. Neither reached a winner, and all simulated humans were eliminated. The two-human result meets the timing target for that limited workload only, not for a complete match or representative human play.

The largest completed 1:2 test on the current tier used **four simulated humans**, but it fell below the observed window target and is **not a reliable capacity or a certified maximum**. The safe concurrent-player limit remains unknown. Representative full-match play is still needed; the 1:1 ratio has not been tested on the upgraded tier.

These are not full-match capacity guarantees: the clients mainly issue gather and attack-move orders, and remote snapshot arrival times are affected by network timing. They do not certify the 1:1 ratio, the number of simultaneous waiting or website users, or the acceptance criterion of at least 0.95 overall **and in every complete five-second window** measured on the server for representative full matches. Tests generated synthetic aggregate analytics events.

Earlier isolated Linux tests under the same nominal limits also had five-second windows below 0.95 even for some one-human workloads. The clients shared server CPU, and the hardware and fixtures differed from production. Capacity varies with battle complexity and hardware. See [benchmark results and methods](https://github.com/richardharris84/red-dragon/pull/27) and [isolated test instructions](#backups-and-operations).

In a separate 15-second seeded Linux battle with the same nominal CPU and memory limits, two humans and four computers improved from 0.857 overall before the blocked-target pathfinding change to 0.990 after it. With the change, eight humans and sixteen computers achieved 0.873 overall and five-second windows of 0.78, 0.89 and 0.95; the baseline eight-human run disconnected. These are single synthetic runs, with clients sharing server resources, not full-match or production acceptance. See the [baseline](https://github.com/richardharris84/red-dragon/actions/runs/52150891020) and [optimized](https://github.com/richardharris84/red-dragon/actions/runs/52151204649) results.

Clients and servers negotiate compact fog-of-war snapshots when both support them; older clients retain the original encoding. WebSocket compression is also negotiated when supported, trading CPU work for less network traffic. Neither measure guarantees bandwidth costs or a safe capacity limit.

Play continues when someone disconnects. Reopen the same browser/site and choose **Reconnect to saved match** while another player remains connected. Your private reconnect key is stored locally, not in the invite link. Clearing browser data or forgetting the key makes that slot unrecoverable. Do not share browser storage or private keys.

The host can exit to end the room for everyone; another player can exit to eliminate their forces. When everyone disconnects, the match ends and its room is deleted. Server restarts end active matches; after an unexpected interruption, saved checkpoints are preserved but cannot be resumed. File-backed match checkpoints are written on a worker, with at most one pending per match. A crash can lose a pending checkpoint, and a write failure is reported after the worker responds; a failed write or a checkpoint still pending at the next checkpoint halts the match visibly. A final checkpoint must complete before the result and completion metrics are reported; if it does not finish within one second, the match halts. Lifecycle changes and deletion supersede older pending checkpoints. In-memory stores and custom match-metrics adapters retain synchronous checkpoints.

Waiting rooms with no connected players expire after 15 minutes. Reconnecting before expiry resets the window. Existing waiting rooms whose disconnect time is unknown receive a fresh 15-minute window when the server starts; connected rooms and saved match checkpoints are not expired by this cleanup.

Room cleanup does not delete Josh's archive. If storage reaches capacity, new rooms are rejected until the operator increases capacity or removes unneeded rooms.

## Configuration

Copy values from [.env.example](.env.example) into your environment. The Node process does not automatically load `.env`; export values in your terminal, use your host's environment settings, or use Node's `--env-file` option.

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST` | Server port/bind address. Local defaults: `3001`, `127.0.0.1`. |
| `DATABASE_PATH` | SQLite file, **on persistent storage in production**. |
| `ALLOWED_ORIGINS` | Comma-separated exact browser origins, with scheme, no path/trailing slash. Required in production. |
| `MAX_ROOMS` | Durable saved-room capacity; default 100. Not a performance guarantee. |
| `PERL_BIN` | Perl executable for Josh's cowsay command; defaults to `perl` on PATH. |
| `VITE_SERVER_URL` | Public `wss://…/ws` endpoint baked into the client build. Never put secrets in `VITE_` variables. |
| `VITE_TURNSTILE_SITE_KEY` | Public Turnstile widget site key, used only for the exact configured game server. GitHub Actions reads repository variable `TURNSTILE_SITE_KEY`. |
| `TURNSTILE_ENABLED` | Explicit `true`/`false` admission-verification switch; defaults to `false` for local development and staged rollout. Invalid values stop startup. |
| `TURNSTILE_SECRET_KEY`, `TURNSTILE_ALLOWED_HOSTNAMES` | Protected server-only widget secret and comma-separated exact page hostnames (for production, `dragonisles.app`, without scheme/path). Required when verification is enabled. |
| `MATCH_ANALYTICS_URL` | Optional HTTPS URL ending in `/ingest` for the separately deployed aggregate-metrics Worker. |
| `MATCH_ANALYTICS_TOKEN` | Secret server-to-Worker bearer token; set only in server and Worker secret settings, never in the frontend or repository. |
| `WAR_ROOM_EMAIL_APP_PASSWORD` | Gmail app password for `dragonislesapp@gmail.com`; server-only secret used for War Room creation notifications. |
| `X_POSTING_ENABLED` | Optional public War Room announcements; defaults to `false`. Enable only after owner authorization and disclosure review. |
| `X_CLIENT_ID`, `X_CLIENT_SECRET` | Protected server-only OAuth 2.0 confidential-app credentials. Never use `VITE_` variables for these. |
| `X_TOKEN_PATH` | Absolute path to a private OAuth token file on persistent storage, separate from room/backup data. Render uses `/var/data/x-notifications/tokens.json`. |
| `X_REDIRECT_URI` | Operator authorization helper only: exact registered loopback callback, for example `http://127.0.0.1:8787/callback`. |
| `VITE_PRIVATE_ANALYTICS_URL`, `VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER` | Experimental private-report collector origin and exact trusted WSS server; **leave unset in production**. |
| `PRIVATE_REPORT_GAME_URL`, `PRIVATE_REPORT_GAME_TOKEN` | Experimental game-event collector URL and secret server token; **leave unset in production**. |
| `PAGES_BASE` | Build base path, such as `/red-dragon/`. |

Private reporting is incomplete and is not approved for real data. See the
[private-report development notes](private-report/README.md) for its remaining
privacy and operational prerequisites.

When `WAR_ROOM_EMAIL_APP_PASSWORD` is configured, the server emails
`dragonislesapp@gmail.com` after a new War Room is saved. The message contains
the room name and join code, the creator's commander name and IP address, and the
Eastern time, never its password or reconnect credentials. Create
a Google App Password for that account (Google requires 2-Step Verification);
do not use its normal account password. In production, set the app password in
Render's protected environment settings. Until configured, production logs that
notifications are disabled; mail delivery failures are logged and do not undo a
room creation.

### X War Room announcements

This feature is **disabled by default**, independent of email. After a successful
new-room save, rooms **without a password** are eligible for an immediate X post
on `@dragonislesapp`. The create controls and privacy dialog disclose public
publication of room/commander names. Password-protected rooms still receive email
but never X announcements. Joining, resuming and restarting do not announce rooms.
Only safe names, fixed copy, the homepage `https://dragonisles.app/`, and fixed
hashtags are posted; room codes, network addresses and credentials are not passed
to the X adapter. Names containing URLs or recognizable IP addresses are skipped;
mentions/hashtags and control characters are neutralized in names for X only.

The post uses:

```text
A new War Room has been created in the Red Dragon Isles!
Play Online for FREE: https://dragonisles.app/
Room: {roomName}
Commander: {commanderName}
#LookingForPlayers #MultiplayerGame #ThreeJS #IndieGame #GameDev #StrategyGame #JavaScript
```

Trailing hashtags are removed as needed to fit X's weighted 280-character limit.
Safe names are not truncated; if the remaining text cannot fit, it is skipped.
Every announcement attaches the supplied promotional JPEG packaged at
`server/assets/war-room-announcement.jpg`. Website link-preview images are unchanged.
The server uploads it through `POST /2/media/upload` using `tweet_image`, shares
an in-flight upload between the two eligible operations, and reuses the media ID
until 30 seconds before X's reported expiry. The cache is in memory, so a restart
requires a new upload. Failed, expired or unprocessed uploads are not retried within
an announcement, and no text-only fallback is sent.
There is **no backlog queue**: at most two announcement operations run concurrently,
and excess arrivals are skipped. Each operation has a 15-second total network
deadline (including refresh and media upload), must start POST within 60 seconds of creation,
and is never retried. X controls publication timing: a timeout may still produce
a public post later, and does not guarantee publication within a minute.

The server persists a maximum of **20 announcement attempt reservations per UTC day**
and same-day normalized-content fingerprints in SQLite. Failed/ambiguous
submissions and failed uploads consume the allowance. Reservations are made before
upload, so exhausted limits or duplicates cannot trigger extra uploads.
Reservations survive restarts; announcements
do not. A backward day change fails closed. Duplicate content, overload, timeouts,
unsafe names, limits and provider errors are logged without full post text,
tokens or private room details. HTTP 429 starts a provider cooldown; 401/403
disables further attempts until restart/repair.

#### Owner setup (operator-run, not player login)

On Windows, use the masked-prompt setup instead of placing the Client Secret in
a plaintext environment file:

```powershell
.\scripts\setup-x-owner.ps1
.\scripts\setup-x-owner.ps1 -Authorize
```

The first command prompts for the OAuth 2.0 Client ID and Client Secret (hidden),
then stores a Windows DPAPI-encrypted credential under
`%LOCALAPPDATA%\RedDragonIsles\X\owner.credential.xml`. Its dedicated directory
allows only your Windows account and SYSTEM; decryption is tied to your Windows
account on that computer. Replacing existing credentials requires typing `YES`.
The second command supplies credentials only to the local helper process,
restores the previous process environment afterward, and asks you to open X's
authorization URL yourself. If Windows blocks script execution, review the script
and use your normal approved script-running workflow; do not bypass security
policy. Neither command prints the secret or sends a post.

OAuth tokens are saved separately as private `tokens.json` in that same
access-restricted directory. They are not DPAPI-encrypted because the Node server
must use them; protect them during transfer and on Render. Do not upload the
Windows credential XML to Render: it cannot be decrypted there. Configure the app
credentials in Render's protected settings separately.

1. In the [X Developer Console](https://console.x.com/), create a confidential
   Web App / Automated App, enable OAuth 2.0 with Read and Write, and register the
   helper's exact loopback callback. Confirm the console accepts
   `http://127.0.0.1:8787/callback` before proceeding; if it does not, leave posting
   disabled rather than exposing a public token-exchange endpoint.
2. Put `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI` and an absolute
   `X_TOKEN_PATH` into a protected local environment file outside version control.
   Use a dedicated token directory, not a shared data root. On Unix it must be
   mode `0700` and token files mode `0600`; on Windows restrict directory/file
   ACLs to the operator/server account. Never paste credentials into chat, logs,
   the browser console or source files.
3. Run `node --env-file=<protected-environment-file> scripts/authorize-x.js`
   locally. Open its authorization URL in your own browser, signed in as
   `dragonislesapp`. The helper requests
   `tweet.read tweet.write users.read offline.access media`, uses PKCE S256/single-use
   state, binds only to loopback, exchanges the code automatically, verifies the
   owner account and saves private tokens without printing them. It sends no post.
   Authorization expires after five minutes. Account verification is an API read
   and may consume credits.
   **Existing text-only authorization must be repeated** with the updated helper:
   `.\scripts\setup-x-owner.ps1 -Authorize` reuses your encrypted Windows credentials.
   Transfer the newly generated private token file before deploying this change;
   it includes the granted `scopes`. Do not hand-edit tokens or paste placeholders.
   Refreshing an old grant cannot add media permission, and legacy token files
   without that scope fail closed.
4. Transfer the token file to the dedicated Render persistent directory through
   an operator-controlled secure channel and apply private permissions. Configure
   the client credentials in Render's protected environment settings. Do not
   commit or include the token directory in ordinary match backups.
5. Review [X's automation rules](https://help.x.com/en/rules-and-policies/x-automation),
   repetitive/substantially similar announcement restrictions and automated-account
   disclosure before activation. The policy page was inaccessible during planning;
   duplicate suppression and this cap are not guarantees of policy compliance.
   Configure console spending limits and review the public disclosure.
6. After explicit deployment/activation approval, set `X_POSTING_ENABLED=true`.
   A real-room smoke test is separately opt-in: it exposes names and consumes
   credits. Use mock tests before this. Disable by setting the flag to `false`
   and restarting; revoke app access in X if credentials are compromised.

The server refreshes expiring access tokens and atomically persists rotated
refresh credentials before posting. Token load/refresh/write failures disable
further posting until repaired and restarted; re-run owner authorization if
access was revoked or a rotated token was lost. Tokens are private files rather
than fixed refresh-token environment values, so refresh survives restart.
No OAuth endpoint or credentials are exposed to game players.

[Current official pricing](https://docs.x.com/x-api/getting-started/pricing)
lists URL-containing posts at **$0.200 per request**: 20 attempts could cost about
**$4 per UTC day**, excluding other API usage. Rates may change; check the console.
Media upload is an additional API operation; check its current rate in the console
before deployment. Caching reduces upload calls, not the cost of creating each post.
The application cap is not an account-wide dollar budget. Back up the SQLite
attempt counters with the match database so restoring an older backup does not
silently reset today's allowance; disable posting during restores.

### Cloudflare Web Analytics

Cloudflare Web Analytics automatic setup is enabled for the production hostname. It was temporarily disabled during the 30 December 2026 performance investigation, then re-enabled at the owner's request to preserve browser page-view/performance analytics despite the beacon's short caching policy. Historical analytics entries were retained. The **Privacy & analytics** dialog discloses this collection; earlier app-level analytics preferences do not control Cloudflare's automatic setup. Review applicable privacy and consent requirements before changing collection and verify the live response.

Two entries named `dragonisles.app` exist in the [Web Analytics site list](https://dash.cloudflare.com/?to=/:account/web-analytics). Use **Automatic setup** for the current production site; the separate **JS Snippet installation** entry contains older, independently collected measurements. Do not combine their counts as if they were deduplicated, or delete either entry without considering its historical data. The old repository Actions variable `CLOUDFLARE_WEB_ANALYTICS_TOKEN` is no longer used.

Web Analytics browser-beacon measurements are collected only while the beacon is enabled and loads successfully. Cloudflare's zone/edge analytics counts traffic observed at the proxy, potentially including bots, and is not equivalent to unique human visitors. A page view is not a unique player, and unrecorded past traffic cannot be recovered.

See [Cloudflare Web Analytics](https://developers.cloudflare.com/web-analytics/get-started/) and its [RUM data documentation](https://developers.cloudflare.com/speed/observatory/rum-beacon/) for the data flow. The separate aggregate match analytics service does not use the website beacon.

### Automatic bot protection

The application supports optional, server-validated Cloudflare Turnstile for **creating and joining** rooms. It is disabled until explicitly configured and enabled; adding this code does not configure Cloudflare or Render. The game connects directly to Render, so website-only Cloudflare rules cannot inspect its WebSocket room messages.

The client loads the official Turnstile script and its local helper chunk only when submitting a valid create/join form to the exact `VITE_SERVER_URL`, and only when that server advertises `turnstile-v1`. It does not load on the initial page, room listing, active gameplay or reconnect. Turnstile normally completes automatically but can require interaction. Widget tokens stay in memory and go only to the configured game server; never put the secret in a frontend variable.

The verification widget remains visible during the check. If it fails or does not respond within 15 seconds after loading (two minutes for an interactive challenge), the client sends the request without a token.

**Backup admission:** with `TURNSTILE_FALLBACK=limited` (the default), the server admits token-less create/join requests at most 3 times per client address and 20 times in total per 10 minutes, with a warning. Scripts can use this path too, within those limits. Set `TURNSTILE_FALLBACK=off` to require a token and show the bot-check error instead.

When enabled, the server verifies each create/join token with Siteverify before room/password work. It checks success, exact hostname and action (`create` or `join`), reserves in-flight tokens, and retains bounded replay tracking for the provider's five-minute token lifetime. Existing exact-origin, password, room-capacity, message-rate and reconnect-credential checks remain effective. With `TURNSTILE_FALLBACK=off`, older clients without a token must reload/update.

**Approved availability policy:** a server-observed verification transport failure/timeout or provider `5xx` temporarily permits that attempt through normal room checks, with a client warning and rate-limited operator warning. This intentionally weakens bot protection during provider outages. Invalid/replayed tokens, wrong hostname/action, malformed responses, HTTP `4xx`, local work limits and broken configuration do **not** trigger this exception. Missing tokens are handled only by the backup admission limits above. Verification allows four concurrent provider requests, times out after five seconds, and retains at most 4,096 pending/used token digests; excess work is refused with a retry message, not treated as an outage.

**Staged production setup (requires separate release/settings approval):**

1. In Cloudflare **Turnstile**, create a **Managed** widget restricted to `dragonisles.app`. Keep local development/test configuration separate. The Playwright configuration uses Cloudflare's public test site key and a stubbed widget; it must not be used as the production widget.
2. Set repository Actions variable `TURNSTILE_SITE_KEY` to the widget's **public** site key. The frontend build passes it as `VITE_TURNSTILE_SITE_KEY`.
3. Enter the widget's **secret** directly into Render's protected `TURNSTILE_SECRET_KEY` setting. Set `TURNSTILE_ALLOWED_HOSTNAMES=dragonisles.app`. Do not paste the secret into chat, commit it, expose it in browser tools, or put it in `VITE_*`.
4. Deploy compatible frontend and backend code while `TURNSTILE_ENABLED=false`. Coordinate Render releases: restarting the service ends active matches. Once the public key, server secret and both releases are ready, set `TURNSTILE_ENABLED=true` and deploy the server. Missing configuration then stops startup instead of silently disabling protection.
5. Verify real create/join, rejection of an unverified direct-backend attempt, explicit outage warnings in a controlled test, and reconnect without a new widget. Test configurations and mocked verification must never become production bypasses.

For automatic website bot detection on the current Free plan, the selected option is **Security > Settings > Bot traffic > Bot fight mode**. Enable it only with explicit dashboard-change approval and a rollback available. It is domain-wide, injects JavaScript detections, and cannot be bypassed with custom WAF Skip rules or restricted to selected endpoints. It is **not** a configurable Managed Challenge rule. Do not use the retired threat score or assume paid bot-score fields are available.

Allow legitimate Google and Cloudflare-operated crawlers through Cloudflare's verified-bot handling, never by trusting a user-agent string alone. Free Bot Fight Mode has no custom verified-crawler exception: confirm actual access through verified-bot Security Events and/or an authentic Search Console live inspection. If legitimate crawlers are challenged, disable Bot Fight Mode and investigate; paid Super Bot Fight Mode with finer controls is a separate purchase decision. Do not blanket-skip WAF security, challenge every visitor with Under Attack mode, or exempt speed-test user agents.

Keep Web Analytics enabled, email obfuscation off, and the existing cache/compression safeguards unchanged. Bot detection can add scripts or challenge cookies and affect Pingdom grades; verify the actual result rather than promising the previous score. The privacy dialog discloses bot verification separately from analytics.

**Rollback:** turn Bot Fight Mode off if it disrupts crawlers or visitors. To disable game verification intentionally, set `TURNSTILE_ENABLED=false` and redeploy the server before rolling back compatible client code. Do not delete the secret or break hostname configuration as a rollback mechanism. Active matches must be considered before any server restart.

References: [Bot Fight Mode limitations](https://developers.cloudflare.com/bots/get-started/bot-fight-mode/), [Siteverify](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), and [Security Level / retired threat score](https://developers.cloudflare.com/waf/tools/security-level/).

### Optional aggregate match analytics

The separately deployed Worker in `analytics-worker` accepts authenticated aggregate batches and stores them in Cloudflare D1. No name, chat, room code, password, reconnect key or player identifier is included. The server counts successful new room joins (including hosts), explicit exits, successful match starts, completed matches, queue admissions, total queue wait milliseconds and total completed-match duration milliseconds. Reconnects and accidental disconnects are not counted as joins or explicit exits; aborted matches are not counted as completions or in completed-match duration. These counts do not identify people or provide individual visitor-to-player conversion rates.

When enabled, events are recorded in the server's SQLite outbox with the corresponding saved room state. Batches retain their UTC event day through retries, and D1 rejects conflicting reuse of a batch identifier. D1 deletes details older than 180 UTC calendar days; expired retries remain in the outbox for operator reconciliation. Delivery failures leave batches on disk; a full outbox or disk can prevent affected operations, so monitor both. Disabled analytics retains any backlog but does not collect new events. Socket delivery and in-memory queues are not transactional with SQLite, so do not claim perfect counts.

Production uses this separate Worker and D1 database, with a daily UTC cleanup trigger. The first scheduled retention cleanup was observed advancing the cutoff from `2026-06-30` to `2026-07-01` on December 27, 2026; no expired rows were present. Continue monitoring the cutoff and Worker errors as described in the operations guide.

Before provisioning, verify Cloudflare D1 and Worker quotas, costs, privacy obligations and spending controls. See [match analytics operations](analytics-worker/OPERATIONS.md) for deployment order, backups, retention, recovery, counter definitions and daily SQL reports. The Worker does not expose a public query endpoint. Store the server-to-Worker token only in protected server and Worker secret storage.

## Production infrastructure

The public browser frontend and the game server are separate services:

```text
Browser -- HTTPS --> Cloudflare DNS/proxy/cache --> GitHub Pages static site
Browser -- WSS /ws, HTTPS /ask-josh --> red-dragon-server.onrender.com
                                               --> Render Node service + SQLite disk
```

### Cloudflare: DNS, proxy and analytics

`dragonisles.app` uses Cloudflare nameservers and its public site is proxied through Cloudflare. Manage the zone's DNS records, proxy status, TLS and cache rules in the [Cloudflare dashboard](https://dash.cloudflare.com/). DNS must continue to direct the custom domain to GitHub Pages; changing a record or disabling the proxy can affect HTTPS, caching and analytics. GitHub Pages must also retain `dragonisles.app` as its custom domain. Check the current records and GitHub's domain-verification instructions before changing either side; the domain registrar and DNS provider are not necessarily the same.

The zone is on Cloudflare's Free plan and uses **Full (strict)** TLS to the origin. A compression rule named **Prefer gzip for text** uses the custom order `gzip, auto` for HTML, JavaScript, CSS and other text types. Gzip is preferred for compatibility with Pingdom's legacy grading, with Cloudflare's automatic negotiation as fallback. The browser connects directly to the Render hostname for gameplay and Josh, rather than routing those endpoints through the Pages origin. DNS and cache changes for `dragonisles.app` therefore do not configure the Render service. Cloudflare Web Analytics and the separate edge-traffic dashboard are described in [Cloudflare Web Analytics](#cloudflare-web-analytics).

### GitHub Pages: static frontend

GitHub Pages serves the built HTML, JavaScript, styles and assets at [dragonisles.app](https://dragonisles.app/) with HTTPS enforced. It does not run the Node game server. The [Validate and deploy workflow](.github/workflows/deploy.yml) runs lint, unit tests, a build and browser-test shards; successful `main` pushes or manual workflow runs deploy the Pages artifact after validation. Each attempt uses its own artifact name so a deployment rerun does not collide with an earlier attempt. Before rerunning an older workflow, verify that `main` has not advanced; otherwise it may publish an older build. Artifact availability delays can still cause deployment failures. The build uses `PAGES_BASE=/` and injects `GAME_SERVER_URL` from repository Actions variables.

### Render: Linux game service

The browser uses `wss://red-dragon-server.onrender.com/ws` for the authoritative Node.js simulation and the same host's HTTPS `/ask-josh` endpoint. The public [health check](https://red-dragon-server.onrender.com/healthz) is `/healthz`. The deployment blueprint is [render.yaml](render.yaml): it specifies one Node 22 web instance, `HOST=0.0.0.0`, a Perl syntax check during the build, a metrics-aware start command, a 1 GB disk mounted at `/var/data`, and SQLite at `/var/data/matches.sqlite`. Render is set to automatically deploy changes to its linked branch after CI checks pass. Deployments restart the server and end active matches. The live service uses the dashboard-selected 1 CPU / 2 GB plan; the start command requires a token in a protected file on the persistent disk, which the blueprint does not create. Verify the actual service's settings, plan, billing and deploy status in the [Render dashboard](https://dashboard.render.com/). Never expose the token in source, build variables or logs. `PORT` is supplied by the host.

Configure `ALLOWED_ORIGINS` with the exact HTTPS frontend origin and keep server-side secrets in Render's environment settings. The persistent disk holds saved data and Josh's archive; it is not an independent backup. Run only one server instance against the SQLite disk, and follow [Backups and operations](#backups-and-operations) before restoring or migrating data. A server restart ends active matches as described in [Match capacity and reconnect](#match-capacity-and-reconnect).

### Deployment and verification

1. Publish the repository and enable GitHub Pages with **GitHub Actions** as its source.
2. Provision the Render Node service described in [render.yaml](render.yaml), including its **paid persistent disk**. The blueprint does not itself authorize a purchase.
3. Configure `ALLOWED_ORIGINS` to include `https://dragonisles.app` (and any other exact origin you intend to support).
4. Configure the repository Actions variable `GAME_SERVER_URL` with the resulting `wss://YOUR-SERVICE.onrender.com/ws`.
5. Run the **Validate and deploy** workflow. It builds with `/` for the custom domain. If switching back to a GitHub Pages project URL, change the workflow's `PAGES_BASE` to `/red-dragon/`.
6. Verify `/healthz`, a complete HTTPS/WSS match, disconnect/rejoin, and restart behavior before calling the hosted game ready.

Without a configured server, Pages is only a static frontend and cannot run multiplayer or AI practice. The interface displays this limitation explicitly. Render's normal filesystem is ephemeral; putting the database outside the disk mount loses saves on redeploy.

### Cloudflare: asset caching

The Cloudflare long-lived asset cache is intended only for successful, public responses under `/assets/`. That namespace is reserved for Vite's content-hashed output: do not add `client/public/assets` or emit unhashed files there. The build rejects both, and tests verify that changed script and asset contents receive new URLs. HTML, root-level public files, errors, requests with queries or credentials, and responses with private cache directives must not be eligible for the one-year browser policy.

The page's favicon is inlined from `client/favicon-source.png` into the built HTML, eliminating its separate request without changing the image. Keep it identical to the 32-pixel image in the legacy `client/public/favicon.ico`, which remains available at `/favicon.ico`; an asset-cache test verifies the image and production inlining. Previously deployed hashed favicon URLs remain subject to normal asset retention.

Pages deployments retain retired hashed assets for 31 days after replacement. The deployment reads the published retention manifest and verifies its workflow-run identity against the latest successful Pages deployment, then checks each retained asset's SHA-256 before republishing it. Deployments fail rather than discard retention state if the manifest or assets are unavailable, inconsistent, or altered. The one-time bootstrap uses the Pages artifact from run `51881674343`, which must still be available and must match the live site; if it has expired, bootstrap requires an independently verified copy of that deployment. Manually deployed versions and sessions older than the retention window are not guaranteed. Verify the Cloudflare rules and live responses separately before enabling a long-lived policy.

Cloudflare's request transforms first remove any incoming `x-dragon-cache-public` header and then set it only for qualifying public requests with untruncated headers. Keep those rules active and in that order: the cache response rules use the marker to distinguish public requests, while a separate cache rule bypasses requests with credentials, queries, truncated headers, or other methods. The unsafe-response rule adds `no-store`; the successful-asset Cache Response Rule (still named **30-day content-hashed assets**) now sets `max-age=31536000` and immutable caching before edge-cache evaluation. Test both cache hits and bypasses after changing any rule.

The response-header transform **Expires for immutable hashed assets** sets `Expires: Thu, 31 Dec 2037 23:59:59 GMT` and `Cache-Control: public, max-age=31536000, immutable` only on eligible successful public hashed assets. Its exact pre-transform Cache-Control allowlist accepts either `max-age=2592000, immutable` (existing cache hits) or `max-age=31536000, immutable` (new responses), retaining the method, query, credential, truncated-header, status and Set-Cookie safeguards. This updates browser headers on old hits without a purge; older edge entries can retain their original freshness lifetime. The later **Revalidate HTML entry points** transform removes `Expires` and sets `Cache-Control: no-cache, max-age=0, must-revalidate` for the homepage, story paths and `.html` URLs; **Bypass HTML entry points** also bypasses their edge cache. Clients relying only on `Expires` may behave differently. Other root-level assets retain their separate origin policy. To inspect production, substitute a current hashed JavaScript filename from the homepage:

```powershell
curl.exe -sSI https://dragonisles.app/
curl.exe -sSI "https://dragonisles.app/assets/<current-hashed-file>.js"
curl.exe -sSI -H "Cookie: cache_test=1" "https://dragonisles.app/assets/<current-hashed-file>.js"
curl.exe -sSI https://dragonisles.app/assets/nonexistent-cache-check.js
```

The public asset should show the one-year browser policy and can show `cf-cache-status: HIT`; a credentialed request should bypass shared caching, and a missing asset should be `404` with `no-store`. Do not purge the entire zone to test a rule; use targeted URLs if a purge is necessary.

`asset-expiry-worker` is an experimental, unrouted prototype; the response-header transform above handles production asset expiry instead. A staging test and a temporary favicon-only production route verified the prototype on a cache hit; cache misses and broader routing have not been validated. Conditional `304` responses are passed through unchanged. Do not deploy a production route until those cases, existing cache safeguards, fail-open behavior and the account-wide Worker quota shared with gameplay analytics have been reviewed and verified.

#### Performance tuning runbook

The settings above were applied in the Cloudflare dashboard on 30 December 2026; a repository build alone does not apply them. Live GET/HEAD checks verified HTML revalidation without Expires, the exact one-year asset header and legacy Expires on both fonts, JS and CSS, negotiated compression, the byte-identical inline favicon, and `no-store` for credential/query requests and a missing asset. Global Browser Cache TTL remains **Respect Existing Headers**. Email Address Obfuscation was disabled with the owner's approval; Web Analytics automatic injection was temporarily disabled for measurement, then restored at the owner's request. DNS, TLS and the game service were not changed.

Before these dashboard changes, live checks with `Accept-Encoding: br, gzip` observed:

| Resource | Status / type | Delivery |
| --- | --- | --- |
| `/` | `200`, HTML | gzip, `Cache-Control: max-age=600` |
| `/assets/index-Cy-cgORL.js` | `200`, JavaScript | gzip, `max-age=2592000, immutable` |
| `/assets/index-UQ0tI_4U.css` | `200`, CSS | gzip, `max-age=2592000, immutable` |
| `/assets/cinzel-latin-DMUuCU8H.woff2`, `/assets/dm-sans-latin-Xz1IZZA0.woff2` | `200`, `font/woff2` | Already internally compressed WOFF2, same 30-day cache policy |
| `/assets/favicon-source-BM6G_nyX.png` | `200`, `image/png`, valid 32 x 32 PNG, 2,860 bytes | Same 30-day cache policy; the reported error was not reproducible |
| `/assets/definitely-missing-12345678.js` | `404` | `no-store`, cache bypass |

These baseline checks were header checks, not a load-time benchmark. A curl response omitted the analytics beacon, but the subsequent Pingdom browser waterfall included it: curl alone does not prove that automatic injection is disabled. `/cdn-cgi/` alone does not establish that Web Analytics is enabled.

**1. Keep the actual origin configuration in mind.** This frontend uses **GitHub Pages**, not Cloudflare Pages, Netlify, Vercel, or the Render game server. GitHub Pages does not honor `_headers`, `vercel.json`, or `netlify.toml`, and does not expose custom response-header or precompressed-sidecar configuration. Do not add those files expecting them to change this deployment. Apply browser-header changes at Cloudflare; leave DNS, TLS, the game service, and deployment gates unchanged.

**2. Set one-year browser caching only for successful public hashed assets.**

- In Cloudflare, select `dragonisles.app` and open **Caching > Configuration > Browser Cache TTL**. Choose **Respect Existing Headers**, not a zone-wide one-year override.
- In **Rules > Cache Rules**, preserve the existing public-request marker and bypass safeguards described above. The asset namespace selector is:

  ```text
  (http.host eq "dragonisles.app" and starts_with(http.request.uri.path, "/assets/"))
  ```

  This selector alone is **not** a safe replacement for the existing conditions. Keep the query, method, credential, truncated-header, public-response and error safeguards. The Vite build enforces hashed names in this namespace; do not extend it to `/cdn-cgi/` or the separate asset hostname.
- For qualifying public asset requests, use **Eligible for cache** and **Browser TTL: Respect origin**. Retain the existing guarded edge-cache configuration, or use **Edge TTL: Use cache-control header if present, bypass cache if not**. Do not force-cache private responses, redirects or errors with an unconditional status-code TTL. Edge TTL and browser TTL are independent: a response-header transform changes what browsers see, **not** the edge cache's TTL decision.
- In **Rules > Cache Response Rules**, the existing guarded successful-asset rule sets `max-age` to `31536000` with `immutable` and `public` directives, applying to both Cloudflare and the client. This phase runs before cache evaluation. Cloudflare's delivered header did not retain the explicit `public` directive during verification, so the response transform below supplies the exact browser-facing value.
- In **Rules > Transform Rules > Modify Response Header**, the existing **Expires for immutable hashed assets** rule retains its safeguards and accepts only the two exact pre-transform header values documented above. It sets the **static** `Cache-Control` value to exactly:

  ```http
  Cache-Control: public, max-age=31536000, immutable
  ```

  Keep the unsafe-response `no-store` rule effective. Do not replace its conditions with the namespace selector alone.
- For legacy clients/Pingdom, the existing eligible-asset transform can retain `Expires: Thu, 31 Dec 2037 23:59:59 GMT`. This is a fixed legacy fallback, **not** a rolling one-year expiry; standards-compliant clients prioritize `max-age`. Do not calculate a one-year expiry at build time or set a fake `Content-Encoding` header. For a rolling `Expires = Date + 31536000 seconds`, use an origin that supports dynamic expiry (Nginx example below); standard static header files cannot generate that date per response. The experimental Worker is not approved for this production change.

**3. Revalidate every HTML entry point immediately.** The later **Bypass HTML entry points** Cache Rule uses **Bypass cache** for:

```text
(http.host eq "dragonisles.app" and
 (http.request.uri.path in {"/" "/index.html" "/story" "/story/" "/story/index.html"}
  or ends_with(http.request.uri.path, ".html")))
```

The **Revalidate HTML entry points** response-header transform matches that same expression, **sets** `Cache-Control: no-cache, max-age=0, must-revalidate` and **removes** `Expires`. It replaces the former homepage-only Expires removal rule and covers the story too. Use **Set**, not **Add**, to avoid conflicting duplicate headers. Verify no later rule overrides this policy. Already-fresh browser copies cannot be recalled remotely; the old ten-minute HTML policy can persist until it expires. If stale HTML exists at the edge, purge only the affected HTML URLs after saving the rules, never the entire zone.

Keep the 31-day retired-asset retention window: it supports old pages during normal deployments, but does not guarantee sessions kept open longer than 31 days. A year-long browser TTL is not a promise that an evicted asset remains downloadable forever.

**4. Prefer gzip for Pingdom compatibility.** In **Rules > Overview > Compression Rules**, **Prefer gzip for text** replaces the former HTML-only rule and uses:

```text
(http.host eq "dragonisles.app" and
 http.response.content_type.media_type in {
   "text/html" "text/css" "text/plain" "text/javascript"
   "application/javascript" "application/json" "application/manifest+json"
   "application/xml" "text/xml" "image/svg+xml"
 })
```

The rule selects **Custom**, then **Gzip**, then **Auto** (`gzip, auto`). With Brotli preferred, Pingdom reported gzip grade 56 despite verified `Content-Encoding: br`; changing only the algorithm preference raised that grade to 100. This deliberately favors legacy-score compatibility rather than Brotli's potential transfer savings, and applies to all visitors, not a test-specific user agent. Cloudflare negotiates with `Accept-Encoding`; clients accepting gzip receive gzip, while Auto handles fallback. Do not add `no-transform`, which prevents recompression. Test both a mixed `br, gzip` and a gzip-only request, including a real GET. WOFF2 and PNG/JPEG/WebP are already compressed binary formats: a missing outer `Content-Encoding` is normal and does not justify recompressing them. If uncompressed TTF/OTF fonts are introduced later, include their media types in the compression rule.

Vite's build size report estimates gzip size; it does not configure serving. A `vite-plugin-compression` build emitting `.gz`/`.br` files would **not** make GitHub Pages negotiate those files, and would also need coordinated changes to the hashed-asset guard and retention manifest. No compression dependency is needed here: HTML, JS and CSS are already gzip-compressed at the edge.

**5. Remove the favicon request and review Cloudflare-owned scripts.** Build and publish the inline-favicon change through the existing validation/deploy workflow; the built `rel="icon"` should be a `data:image/png;base64,...` URL. The exact previously flagged URL currently works, so do not claim a confirmed 404/MIME root cause or disable cache protections to address it. If another favicon URL fails, capture the complete URL/status from Pingdom, compare it with freshly fetched HTML, and check deployment/retention history.

In **Web Analytics**, open **Manage site** on the production **Automatic setup** entry. Real User Measurements is **Enable**, saved with **Update**, as requested by the owner after temporarily testing **Disable**. Keep this enabled to preserve browser analytics, accepting the provider beacon's caching-score trade-off. Historical data and server-to-Worker aggregate match metrics were not removed. No manually installed snippet remains in the application. In **Security > Settings**, search for **Email Address Obfuscation** (formerly under Scrape Shield); its switch is **off**, approved and applied to eliminate the separate decoding script. The already-public contact email is no longer hidden from scrapers. Neither feature is required for game functionality.

The pre-removal Pingdom waterfall showed a two-day Expires on `/cdn-cgi/scripts/.../email-decode.min.js` and `Cache-Control: public, max-age=86400` without Expires on `static.cloudflareinsights.com/beacon.min.js/...`. All application JS/CSS/fonts already had the long-lived policy, but Add Expires remained 78. The temporary analytics-off test reached [99/100, 296 ms, 303.8 KB and 5 requests](https://tools.pingdom.com/#68b22f70f5c00000); it does not represent the final analytics-enabled configuration. Do not try to control the beacon hostname's headers from this zone, self-host a stale provider script, give HTML immutable caching, or blanket-disable `/cdn-cgi/` security features. Optional provider scripts can reintroduce the penalty.

With **Web Analytics enabled again**, the final [Washington D.C. HTTPS test](https://tools.pingdom.com/#68b230d558c00000) measured **97/100, 512 ms, 316.1 KB and 7 requests**. Add Expires improved from **78 to 89**; gzip and all five protected categories remained **100**. The retained analytics beacon still has its provider-controlled one-day policy. These single-run timings are not controlled proof of a latency improvement, and the final analytics-enabled result is not 100/100.

**Alternative origin examples (not active on GitHub Pages).** If deliberately migrating later, a Netlify/Cloudflare Pages `_headers` file can express the browser policy below. The wildcard is safe only while `/assets/` contains exclusively immutable build output; verify the platform's error responses do not inherit immutable caching. Keep platform-native compression enabled. `Expires` is omitted here because the file cannot express a rolling date.

```text
/
  Cache-Control: no-cache, max-age=0, must-revalidate
/index.html
  Cache-Control: no-cache, max-age=0, must-revalidate
/story
  Cache-Control: no-cache, max-age=0, must-revalidate
/story/
  Cache-Control: no-cache, max-age=0, must-revalidate
/story/index.html
  Cache-Control: no-cache, max-age=0, must-revalidate
/assets/*
  Cache-Control: public, max-age=31536000, immutable
```

For Nginx, these locations belong inside the static site's `server` block, with the normal `mime.types` included and the document root set to the build output. `expires 1y` generates both rolling `Expires` and `Cache-Control: max-age=31536000`; the second Cache-Control field is combined with it by HTTP clients. Do not use `always` on the asset headers, or route missing assets to the HTML fallback.

```nginx
gzip on;
gzip_vary on;
gzip_min_length 256;
gzip_types text/css application/javascript text/javascript application/json
           application/manifest+json application/xml text/xml image/svg+xml;
# text/html is compressed by gzip automatically.

location ~* "^/assets/[^/]+-[a-z0-9_-]{8}\.[a-z0-9]+$" {
    try_files $uri =404;
    expires 1y;
    add_header Cache-Control "public, immutable";
    error_page 404 = @missing_asset;
}
location /assets/ {
    add_header Cache-Control "no-store" always;
    return 404;
}
location @missing_asset {
    add_header Cache-Control "no-store" always;
    return 404;
}
location / {
    try_files $uri $uri/ =404;
    expires off;
    add_header Cache-Control "no-cache, max-age=0, must-revalidate" always;
}
```

Gzip is built into typical Nginx distributions. Brotli/static `.br` serving requires an installed Brotli module and negotiation configuration; do not enable unsupported directives or serve compressed bytes without the matching encoding. Cloudflare can supply Brotli independently of origin gzip.

**6. Verify after deployment/dashboard changes.** On Windows use `curl.exe`; on macOS/Linux use `curl`. These `-I` checks explicitly advertise compression:

```powershell
curl.exe -sS -I -H "Accept-Encoding: br, gzip" https://dragonisles.app/
curl.exe -sS -I -H "Accept-Encoding: br, gzip" https://dragonisles.app/story/
curl.exe -sS -I -H "Accept-Encoding: br, gzip" https://dragonisles.app/assets/index-BP9mXHE1.js
curl.exe -sS -I -H "Accept-Encoding: gzip" https://dragonisles.app/assets/index-UQ0tI_4U.css
curl.exe -sS -I https://dragonisles.app/assets/cinzel-latin-DMUuCU8H.woff2
curl.exe -sS -I https://dragonisles.app/assets/dm-sans-latin-Xz1IZZA0.woff2
```

Substitute current JS/CSS/font names from deployed HTML/CSS after each build. Also check actual GET headers (body discarded), favicon inlining, and negative cases:

```powershell
curl.exe -sS -D - -o NUL -H "Accept-Encoding: br, gzip" https://dragonisles.app/
curl.exe -sS https://dragonisles.app/ | Select-String 'rel="icon"|beacon|cdn-cgi'
curl.exe -sS -I -H "Cookie: cache_test=1" https://dragonisles.app/assets/index-BP9mXHE1.js
curl.exe -sS -I -H "Authorization: Bearer cache-test" https://dragonisles.app/assets/index-BP9mXHE1.js
curl.exe -sS -I "https://dragonisles.app/assets/index-BP9mXHE1.js?cache-test=1"
curl.exe -sS -I https://dragonisles.app/assets/definitely-missing-12345678.js
```

Expect public successful assets to have the exact one-year Cache-Control policy and an eligible-asset Expires value; HTML should have the revalidation policy and no Expires. Text GETs offering gzip should report `Content-Encoding: gzip` and `Vary: Accept-Encoding`. Unsafe requests must not get the public immutable policy; the missing asset must remain `404`/`no-store`. Repeat a public asset request to check a cache hit, but do not require a HIT from every point of presence.

Finally rerun Pingdom from the same region and inspect its waterfall rather than comparing unlike runs. Keep CSS in the head, same-origin/self-hosted fonts, one reference per JS/CSS asset, no empty `src`/`href`, and no new cookies or external hosts. The inline favicon changes no visual design and removes one explicit network request, at the cost of roughly 3.8 KB of base64 in the uncompressed HTML. In the local production build, Node's default gzip produced 11,416-byte HTML, 3,379 bytes more than the same document with the old external icon URL: about 519 extra combined body bytes after subtracting the removed 2,860-byte PNG, before HTTP headers. This trades a small body-size increase for one fewer request; it is not a measured load-time improvement. Revert `?inline` to `?no-inline` to roll it back; dashboard rules must be rolled back separately.

### Search discovery

The homepage and `/story/` have distinct canonical and social sharing metadata;
the homepage also has structured game data. The static `robots.txt` points
crawlers to `sitemap.xml`, which lists both canonical URLs. After deployment,
check both pages and their links, the sitemap, and the live robots response.
Cloudflare may serve managed robots directives instead of the origin file.
After verifying ownership in Google Search Console, submit the sitemap, inspect
both URLs, and monitor queries, impressions and clicks. Compare mobile
PageSpeed and field data where available; local emulation is not a substitute
for real-user measurements. Search indexing and placement are controlled by
search engines and are not guaranteed.

### Alternative frontend hosting

Vercel is an optional frontend alternative, not required. Its current Functions support WebSockets, but duration limits and external-state coordination make it a poor drop-in replacement for this continuous single-instance simulation.

### Backups and operations

`npm run backup -- PATH_TO_BACKUP.sqlite` uses SQLite's online backup API for a consistent backup. Set `DATABASE_PATH` to the live mounted database. Back up to separate durable storage; the same disk is not disaster recovery. Protect backups because they include private session metadata. Stop the service before restoring a database.

Run one server instance per SQLite disk. Save/protocol versions are checked; incompatible saves must be migrated or opened with a compatible release, not silently discarded. Maintenance can interrupt connections; reconnect/recovery is supported, not zero downtime.

For capacity checks, set `CAPACITY_METRICS=true` to log 30-second p50/p95/maximum timings for individual simulation steps and the complete tick across active matches, including checkpoint submission and snapshot work, plus active match and participant counts, process RSS, and Node's detected memory limit. Worker-side checkpoint serialization and writes are excluded. For a single active match, complete five-second windows also report server-observed tick counts and ratios; pauses, match changes and multiple active matches produce a summary and reset the window. The summary's overall ratio covers the interval between the first and last observed ticks, and its minimum excludes partial windows. The tick budget is 50 ms. Timing metrics exclude asynchronous network delivery, and neither timing nor tick rate alone certifies player experience. Keep metrics disabled in production unless operationally needed.

On an isolated machine matching the intended server tier, run `node scripts/capacity-check.js --seconds 60 --matches 1 --humans 4 --computers 2 --scenario battle --scratch-dir <existing-test-disk-directory>`. This starts its own loopback-only server, temporary SQLite database, one 12-participant game and four WebSocket clients, and deletes only its own scratch database after the run. The default without `--matches 1` tests two matches and overrides the one-match limit only in that isolated server. Use a disposable test disk with performance comparable to the production disk, never a shared production environment. Use `--humans 1` through `--humans 4` and `--computers 1` or `--computers 2` to vary the load. For two matches, `--second-humans 1` through `--second-humans 4` sets a different human count in the second match. The report gives per-match counts and sets the uniform-count fields to `null` when the counts differ. The `--scenario opening`, `economy`, or `battle` options select an opening or a synthetic seeded developed-economy or battle fixture. Humans send repeated gather orders and, in battle, attack-move orders. The report includes tick and simulation timings, overall and complete five-second-window tick rates (1 means real time), command acknowledgements and latency, event-loop delay, combatants damaged or lost, snapshot traffic, received WebSocket wire bytes and checkpoint counts. Wire bytes include framing and other messages but exclude TLS and network overhead. The simulated clients share server CPU, and seeded fixtures are not full matches or a guarantee of representative play. This check alone does not certify production capacity or cost limits.

The island redesign deletes version 1 match records in its transactional schema migration; the complete `josh_messages` archive is retained. Before upgrading, stop the service and make an independently stored, verified backup of the persistent database, then test restoring it in isolation. Deploy matching client and server versions together. The old server cannot open the migrated schema. For rollback, stop the service and preserve a separate copy of the migrated database before restoring the pre-upgrade backup; reconcile any newer Josh replies from that copy before returning to service. Never reset or discard either database as a rollback shortcut.

Server authority limits forged commands and hidden-information leaks, but cannot prevent collusion or all cheating. This release has no ranked matchmaking, accounts, naval gameplay, campaigns, native app package, or offline mode.

## Rearchitecture prompt

The repository includes [`.github/prompts/rearchitecture.prompt.md`](.github/prompts/rearchitecture.prompt.md),
a reusable Copilot prompt for measured, incremental architecture and gameplay improvements.

In VS Code, open Copilot Chat in Agent mode and enter:

```text
/rearchitecture slice=next
```

If VS Code asks for the `slice` input, enter `next`. This selects the first
unfinished backlog item verified against the code and merged pull requests,
not merely the next item mentioned in conversation history. To select a specific
slice, use its number or name instead of `next`.

Each run targets exactly one slice and one reviewable pull request: inspect the
controlling code, make the smallest change, add focused regression tests, and
verify the slice's success metric with lint, affected tests and a build. The
linked prompt contains the ordered backlog (slices 0 through 17), target architecture
and required non-regression checks. Design slices 7 through 17 require confirmation of
player-facing rules before coding.

Unrelated working-tree changes are preserved. Publishing, merging, deployment
and external-service changes require separate approval; restarting the Render
server ends running matches. This command is for implementing one bounded slice;
use the codebase audit prompt below for a broader audit.

## Codebase audit prompt

The repository includes [`.github/prompts/full-codebase-refactor.prompt.md`](.github/prompts/full-codebase-refactor.prompt.md), a reusable Copilot prompt for auditing and refactoring Red Dragon Isles.

In VS Code, open Copilot Chat and choose Agent mode. Enter `/full-codebase-refactor` in the chat, then add the request after the prompt name. For example:

```text
/full-codebase-refactor
Audit the entire repository and report the highest-risk correctness, security, privacy,
performance, test, and deployment findings. Do not edit files or run deployment commands.
```

For implementation, state the approved scope explicitly and identify the findings or areas to change:

```text
/full-codebase-refactor
Implement findings RD-001 and RD-003 with focused regression tests. Do not commit,
push, deploy, or change external services.
```

The prompt preserves unrelated working-tree changes and requires evidence, a prioritized report, small reversible edits, focused validation, and an implementation/rollback plan. Analysis-only requests stop after findings and recommendations; implementation begins only after the chat request clearly authorizes code changes. It never commits, deploys, publishes, rotates secrets, or modifies production data unless separately authorized.

## Validation

Match setup lives in `server/match-setup.js`, while the fixed-step simulation and its systems remain in `server/simulation.js` and `server/systems/`. Match-start validation, capacity reporting, lobby rendering, resource batching, and the Josh panel are isolated in `server/lobby-rules.js`, `server/capacity-metrics.js`, `client/lobby.js`, `client/resource-batches.js`, and `client/josh-panel.js` respectively.

```powershell
npm run lint
npm test
npm run build
npm run test:browser
```

Browser tests launch their own temporary server/site and clean them up. On Windows they use installed Edge. On Linux/CI, install the declared Playwright Chromium browser with `npx playwright install --with-deps chromium`.

### Measurement baseline

Run `npm run measure:checkpoint` in isolation to compare synchronous saves and worker checkpoints on the same local temporary SQLite WAL/FULL database workload: seed 42, four humans, eight computers, 160 ticks at 20 Hz and no clients. It reports checkpoint and other tick times, simulation time, and synchronous checkpoint submission/save time separately. It is a short synthetic comparison, not a production or end-to-end guarantee.

On Windows x64, Intel Celeron N5105 and Node 20.20.2, one run captured eight checkpoints per mode. Checkpoint-tick p50/maximum was 15.06/64.14 ms synchronously and 4.18/6.14 ms with the worker; on-tick save/submission p50/maximum was 12.40/19.05 ms and 1.50/1.95 ms respectively. The synchronous comparison uses the same compact in-memory grids as the worker run. The synchronous maximum included 47.29 ms of simulation, and other worker-run ticks reached 34.28 ms. These few samples do not establish production performance or eliminate snapshot-copy overhead.

Run `node scripts/measurement-harness.js` for a JSON report, or `npm run measure` for the same report with npm's banner. Pass `--quality medium` or `--quality high` to measure a different graphics tier. The harness launches an isolated loopback server and Vite site on ephemeral ports, using an in-memory database; it disables admission verification and analytics only in that isolated server and blocks external browser HTTP requests. It uses the same browser prerequisites as the browser tests and reports the WebGL renderer and actual drawing-buffer size.

The fixed workload uses seed 42, Dragon Isles, one human and one computer, Low graphics by default, reduced motion and a 1440×900 headless browser. After 30 warmup ticks and a stationary-worker check, it selects the first Peasant and clicks March 70 screen pixels to the right, checking that the worker's command was acknowledged. It measures for six seconds after input. Tick time includes synchronous snapshot and checkpoint work; step time is simulation only. WebSocket bytes are server-to-client wire bytes including framing and compression, but excluding TLS. Frame times are animation-frame intervals; draw calls are a single renderer reading near the end. Input-to-motion is pointer-down to the first animation frame where the worker's rendered position differs by more than 0.02 world units. Percentiles use nearest rank.

One local baseline on Windows x64, Intel Celeron N5105, Node 20.20.2 and headless Edge 159.0.4402.78: 121 ticks in 6.04 seconds; tick p50/p95 2.22/8.45 ms, step p50/p95 1.40/6.24 ms, 3,082 WebSocket bytes/s, frame p50/p95 16.7/17.4 ms, 157 draw calls, and 111.1 ms input-to-rendered-motion. This is one short opening workload, not a before/after comparison. Browser and server share the machine; performance and latency vary, and the result does not certify production, full-match or physical-device performance.

On the same machine and browser, one Medium run before resource instancing and the revised graphics budget measured frame p50/p95 33.4/67.9 ms and 157 draw calls. One subsequent run measured 32.7/38.7 ms and 127 draw calls, with a 1074x482 drawing buffer; it advanced 90 ticks in 6.07 seconds. A separate run of the revised implementation measured 47.2/149.4 ms and only 24 ticks in 6.33 seconds. The browser and server shared a heavily loaded machine, and the Medium rendering settings changed between runs. These short, variable samples do not meet the 16.67 ms p95 target or verify performance on a named mid-tier laptop.

The report also pairs each transmitted delta with a hypothetical full state built from the same player-filtered snapshot and room metadata. It models WebSocket frame sizes using the negotiated no-context-takeover compression settings, including framing but excluding TLS and WebSocket control frames; the application comparison also includes other application messages. The estimator is checked against actual local WebSocket frames. On the same named machine and browser, one instrumented run captured 24 paired updates and one other message over 6.07 seconds: modeled full application traffic was 6,015 bytes/s versus 2,479 bytes/s with deltas, a 58.8% reduction; observed total socket traffic was 2,479 bytes/s. A second run captured 18 updates in 6.10 seconds: 4,477 versus 1,827 bytes/s, a 59.2% reduction. Only 98 and 70 ticks respectively advanced under shared-machine load, so these rates are not a full-speed or production capacity claim. Instrumentation itself adds work; compare matching workloads, not its timing values against an uninstrumented run.

The graphics selector is ordered High, Medium, Low and defaults to High on desktop and touch. Before scene initialization, a saved manual choice takes precedence; otherwise the browser's Network Information estimate selects Low for Save-Data, slow-2g/2g or positive downlink below 1.5 Mbps, Medium for 3g or positive downlink below 5 Mbps, and High otherwise. Missing or unusable bandwidth estimates leave High selected. This startup-only selection does not download a speed-test file or overwrite a manual preference; quality primarily changes rendering cost, not asset download size. Functional browser journeys explicitly select Low before scene construction on desktop and touch. Low disables shadow maps and environment reflections and caps the drawing buffer at 147,456 pixels (512x288 equivalent). Medium retains shadows at 1024x1024 and caps the buffer at 518,400 pixels (960x540 equivalent). High retains the previous Medium rendering settings, including 2048x2048 shadows and a device-pixel ratio capped at 1.5. All tiers preserve aspect ratio and full-resolution HTML controls; the buffer budget is recalculated on resize, including orientation changes. Desktop and touch journeys check the actual buffer dimensions. Failed journeys retain action traces and failure screenshots without continuous screenshot or DOM-snapshot capture. These checks are not a hardware-performance certification.

The serial browser suite has a ten-minute global ceiling. Browser tests select Low graphics before scene construction to avoid first rendering the heavier default scene. The audio/guide and portrait touch journeys allow 90 seconds for browser focus, audio initialization and software-rendered orientation checks; desktop/reconnect, onboarding and cinematic journeys allow 75 seconds each. The three-client reconnect journey has a six-minute budget because it keeps three software-rendered clients active together; its returning page allows 60 seconds to load and explicitly verifies the saved reconnect control before tapping it. Ordinary tests retain their 45-second limit and UI actions retain their 10-second limit, except for the three-client test, whose UI actions allow 30 seconds. These budgets accommodate software-rendered CI without disabling assertions or adding retries.

The three-client journey uses 960x640 desktop viewports and a 390x844 touch viewport to reduce simultaneous software-rendering load; the separate desktop journey still covers 1440x900. Independent readiness and running-state checks execute concurrently. Main-page navigation waits for its local assets to load before interactions, followed by locator and state assertions. Per-test timings are printed in CI.

The browser suite covers desktop economy/hero/audio controls, portrait/landscape touch input, and three real browser clients in a mixed desktop/touch 2v1 room, including a guest disconnect and private-key rejoin. Isolated rendering previews exercise the dragon, every troop and building role, and worker-tool animation. The suite also checks for shader compilation errors, not just JavaScript exceptions.

Use a focused selector while developing, for example `npm test -- tests\input.test.js` or `npm run test:browser -- --grep "desktop playable"`. Browser screenshots go to ignored test output, not the source tree.

## Original work and references

The map layout, names, buildings, dragon, UI and effects are original procedural work. The dragon's skin uses an original AI-generated scale texture, resized and compressed for the browser; its model, animated wings, horns and facial details remain genuinely 3D. No Warcraft III game code, models, textures, audio, replay data or saved-game data is bundled.

Hero and humanoid troop artwork adapts the **CC0 KayKit Adventurers Character Pack 1.0** by Kay Lousberg: [source and commercial-use permission](https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0), [included license](client/assets/characters/LICENSE.txt). Knight, Mage and Rogue rigs are cloned with independent skeletons and blended idle/walk/work/attack/cast animations. Workers carry an original attached pickaxe; team rings preserve ownership readability.

The three self-contained character files total approximately 2 MB. `node scripts/prepare-characters.js INPUT.glb OUTPUT.glb` retains eight required animations and repacks referenced accessors, embedded textures and buffer views without altering the licensed models' geometry. This reduces the original three-file download from approximately 10.9 MB. Character load failures visibly identify the simple stand-in; they are not silently ignored.

The opening and match-result presentation use an original animated island diorama: a roaming camera, rigged characters, red dragon, instanced fir forest, relief terrain, reflective stone, and warm/cool accent lighting. The camera stops drifting with `prefers-reduced-motion`; intro rendering is capped at 30 FPS, 15 on Low, and 4 for reduced motion. These limits are not performance guarantees. Low reduces intro forest density, caps the drawing buffer at 147,456 pixels, disables shadows and environment reflections, and removes panel blur. Winning/losing players can review the actual permitted battlefield afterward.

The battlefield uses shallow visual relief while authoritative movement remains two-dimensional. Units, resources, loot, effects and screen picking follow the same visual height function. Atmospheric height mist is calculated per vertex and interpolated across surfaces, then applied before per-pixel strategic visibility darkening; it never replaces fog-of-war or requests hidden enemy state. The sea uses inexpensive animated vertex waves and analytical surface normals. There is no mandatory WebGPU renderer, stochastic SSR, FSR or expensive multipass postprocessing.

Three.js examples inform animation blending, architectural detail, environment lighting, mist, terrain and water techniques, not an asset-copying pipeline. Some current WebGPU examples use APIs newer than this game's installed Three.js release; their effects are adapted to the existing WebGL renderer rather than copied verbatim:

- [Animation blending](https://threejs.org/examples/#webgl_animation_skinning_blending), [animated architecture](https://threejs.org/examples/#webgl_animation_keyframes), and [skinning/morphing](https://threejs.org/examples/#webgl_animation_skinning_morph).
- [Low-poly dungeon presentation](https://threejs.org/examples/#webgl_performance), [height-fog landscape](https://threejs.org/examples/#webgpu_custom_fog), and [environment-lit architecture](https://threejs.org/examples/#webgpu_upscaling_fsr1).
- [Procedural terrain](https://threejs.org/examples/#webgpu_tsl_procedural_terrain), [animated sea](https://threejs.org/examples/#webgpu_tsl_raging_sea), and [reflective victory-scene reference](https://threejs.org/examples/#webgpu_postprocessing_ssr_stochastic).

- [Three.js](https://threejs.org/) — renderer, MIT.
- [Craft Anything](https://github.com/storytold/craft-anything) — study/build/check workflow reference; not a runtime dependency.
- [The Art of Age of Empires III: Definitive Edition](https://www.ageofempires.com/news/the-art-of-aoe3de/) — design reference for exaggerated, readable silhouettes; no assets copied.
- [Isle of Dread Human gameplay](https://www.youtube.com/watch?v=X4C1p1ndgrs) and [Human campaign gameplay](https://www.youtube.com/watch?v=WhOuvZhA46A) — reference videos identified for gameplay comparison, not bundled game content.
- [Three.js topics](https://github.com/topics/threejs), [games](https://github.com/topics/threejs-game), [examples](https://github.com/topics/three-js-example).
- [CloudAI-X](https://github.com/cloudai-x/threejs-skills), [Full Stack Skills](https://github.com/full-stack-skills/threejs-skills), [Alton47](https://github.com/alton47/threejs-skills) — consulted documentation, not installed agent instructions.
- Cinzel and DM Sans Latin font faces are self-hosted (approximately 63 KB combined), avoiding a third-party stylesheet/font load during startup. Both use the SIL Open Font License 1.1: [Cinzel license](client/assets/fonts/Cinzel-OFL.txt), [DM Sans license](client/assets/fonts/DM-Sans-OFL.txt). The unchanged licenses ship in the production assets and are linked from How to play. System serif/sans-serif fallbacks cover unavailable glyphs.

Third-party packages retain their respective licenses. GitHub achievements are incidental to genuine development and are not guaranteed.
