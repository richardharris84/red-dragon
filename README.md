# Red Dragon Isles

An original, browser-based island RTS built with JavaScript and Three.js. Commanders gather resources, build strongholds, lead heroes, and challenge neutral red dragons.

**Free public playtest:** [Play Red Dragon Isles](https://richardharris84.github.io/red-dragon/). The hosted client connects to the game server automatically; players do not need to enter a server address.

**Development build:** the game is being playtested, not presented as a finished AAA production. Mobile browser emulation does not certify performance on a physical phone.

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

Open <http://127.0.0.1:5173>. Create a named room or select one from the server list. A room may optionally require a password. The host can close human slots, configure or close the two computer slots associated with each human, and set alliances. When all joined humans are ready, the host can select **Set sail**; open slots need not be filled.

Commander name is required for creating or joining a room. It starts blank on a first visit; your last entered name is remembered in this browser and remains editable. Reconnecting uses your saved match identity without requiring a new name. The welcome screen and in-game menu include **Report an issue on GitHub**, opening the repository's issue form in a new tab; submitting an issue requires GitHub sign-in.

The local defaults bind to loopback. A phone cannot reach your computer through its own `localhost`. Use an approved HTTPS frontend and WSS server deployment for internet/mobile multiplayer.

## Modes and controls

- Up to eight humans can join, each starting on a separate island with one computer by default and an optional second. Five or more humans use a connected 3×3 layout with the center island blank; fewer use compact layouts.
- The host assigns teams for free-for-all or alliances. Each slot has the same starting resources; there is no hidden handicap. Allied vision is shared; resources and control are not.
- Destroy all of an opponent's buildings to eliminate them. The last surviving team wins.

The maximum roster has not been certified on the hosted server tier. Local timing and browser emulation are not production capacity guarantees.

### Desktop

Click or drag to select; Shift adds units. Right-click moves, gathers, attacks or picks up visible loot. Workers build and gather. **A** arms attack-move; **S** stops. **Ctrl+1–9** saves groups; **1–9** recalls them. Move the mouse to the game window's edges, use arrows, or middle-drag to pan; wheel zooms; **Space** finds your hero. Edge scrolling stops while dragging, using dialogs, losing focus, or leaving the browser window. WASD pans when nothing is selected.

Hover or select a gold deposit or tree to see its resource type, remaining amount and your assigned worker count. Selected workers' gathering targets are ringed in gold or green, and the resource panel separates gold/lumber assignments and carried amounts. Resources enter your treasury only when delivered to a Hearthhold. The Armory trains your combat units.

When a tree is exhausted, a Peasant delivers any remaining lumber and continues to the nearest reachable known tree. If no known tree is reachable, the worker stops.

Construction requires clear ground, including no units under the footprint. The placement footprint is green for a clear visible site, red for an invalid site, and amber when nearby fog makes the result uncertain. The server checks the final placement. Buildings fade when they obscure a visible unit. To resume an interrupted building, select workers and right-click it (or use **Command** then tap on touch).

Heroes learn skills with the `+` buttons and cast learned active skills using **Q/W/E/R** and a target click. Equipment is passive; click consumables to use, Shift-click items to drop. The neutral trader sells items when your hero is nearby.

### Mobile / touch

Both portrait and landscape are supported:

- Tap selects; drag pans; two fingers pinch to zoom.
- **Command** makes the next tap a contextual move/attack/gather/pickup order.
- **Select area** makes a drag select your army instead of moving the camera.
- **Army**, **Workers** and **Hero** provide quick selection.
- **Map** toggles the minimap. Panel tabs expose orders, hero abilities, and items.
- Choose an inventory slot and use **Drop selected item** to drop equipment.
- **Cancel** clears an armed order. A pan, pinch or cancelled gesture does not issue a tap command.

Original synthesized music, sound cues and sea ambience are enabled by default after your first interaction (browsers block unprompted autoplay). The intro and lobby feature an original 80 BPM stadium-hip-hop anthem: dark piano chords, deep bass, weighty drums, swung hats and a choir-like synth. It contains no recording, sample, lyrics or melody from an existing song. Starting a match crossfades to the existing heroic-fantasy score with horn-like lead, sustained harmony, plucked strings and restrained marching percussion; leaving returns to the intro anthem. Each eight-bar score is generated once on first use into a natively looped mono buffer (about 2 MB each at 22.05 kHz), yielding between bars, with no dependency, live note scheduler or recurring synthesis work. Only the current screen's score is audible beneath action cues and sea ambience. Mute/unmute everything together in Menu; your preference is remembered across visits. Audio suspends while the page is hidden. Graphics settings support slower devices. Units have distinct tools, armor, hoods and robes, with walking and worker-tool animation; buildings have role-specific silhouettes and moving banners.

The top navigation credits **Built by Richard Harris**, linking to [his GitHub profile](https://github.com/richardharris84) in a new tab without leaving the match.

New computer slots default to **Easy**, selectable per AI slot by the room creator. Easy plans every four simulation seconds instead of two and does not initiate planned enemy-base raids for the first five simulation minutes; it still defends and can fight neutral camps. There is **no extra unit cap**, resource bonus, or change to combat stats. **Normal** plans every two seconds, and saved rooms/matches without a difficulty setting remain Normal. The selected difficulty applies to allied AI too, not human opponents.

Computer players reserve at least 20% of their combat units, including heroes, near their own base; the reserve can defend against nearby threats. The reserve is rounded up and reassigned as armies change.

The beginner guide shows a compact tip after ten active-play seconds, then at most once every thirty active seconds. Tips fade after twelve active seconds, avoid unavailable actions, and do not pause or block battlefield orders. Timing stops while disconnected, paused, hidden, unfocused, or in a dialog. Progress covers selection/camera, both resources, movement, completed construction/training/research, resumed construction, attack/attack-move/stop, hero skills, and item pickup/buy/use/drop. Completing your first building does not end the full guide. Accepted commands and authoritative completion evidence prevent failed orders or starting buildings from counting. Progress is remembered in this browser; Menu offers hide/show and reset without changing your match or reconnect key.

## Heroes and objectives

Choose Ashwarden (frontline), Cinderweaver (caster), or Tidekeeper (support). Earn experience and skill points up to level 10; ultimates unlock at level 6. Revive a fallen hero at an Oath Sanctuary. Fallen heroes drop their inventory.

Red-dragon bosses award **gold and lumber only**; they cannot be recruited. Neutral camps are dangerous, including to unfinished construction.

## Ask Josh the Dragon

Before creating or joining a match, choose **Ask Josh the Dragon** on the intro screen. Ask a short question (up to 240 characters). Josh gives simple, playful game advice that includes a word from your question, shown beside an AI-generated dragon portrait. The advice is rule-based, not an AI service, and does not create a room. The server still generates and archives the classic `cowsay` output.

Josh starts with **100 distinct pre-generated cowsay replies** covering ten game topics. Archived replies are reused immediately; new ones are generated by the original command and saved before success is reported. Every unique complete reply, including the player's word and full ASCII output, is retained without an automatic limit or expiry in the `josh_messages` table of the existing SQLite database. Duplicate replies are not added again. The collection survives restarts and is included in normal SQLite backups; it is not publicly browsable or served to other players as chat history. Questions themselves and commander identities are not recorded by this feature, but a word from the question is retained. The question dialog discloses this and warns against personal or sensitive input. Monitor disk usage: the requested unlimited archive shares storage with saved matches, and a full disk can affect both. Archiving failures are visible errors, not successful replies.

The 100 checked-in seeds were generated with the original Perl program. To regenerate after changing the advice bank, run `npm run prepare:josh` with Perl available. This uses one offline Perl process rather than spawning 100 processes on startup; no request waits for seeding.

The existing game server runs the original Perl `cowsay` as a separate process, using a fixed dragon cowfile and standard input, not a shell command assembled from player text. The endpoint is `POST /ask-josh` with a plain-text body and the same exact allowed origins as multiplayer. Requests are limited to 1 KiB, two concurrent processes, and 60 attempts per minute across the server. Generation is cancelled after eight seconds; the browser cancels the entire request, including response reading, after ten seconds. Closing Josh cancels the request. Failures are visible and never replaced with fake replies.

A warm server should answer within ten seconds. **A sleeping host can take longer to wake up**; in that case, the deadline produces an error and the player can retry. GitHub Pages cannot run Perl by itself. Deploy the updated Node server and its vendored cowsay files before publishing this client. No new Render service, disk, Docker migration, paid AI, or npm dependency is required. The Render build command checks Perl syntax. On Windows, Git for Windows includes Perl; set `PERL_BIN` to its absolute `usr\bin\perl.exe` path when running the server or tests.

The unmodified cowsay 3.03 script, dragon cowfile and GPLv3 license are included under `server/vendor/cowsay`, from [upstream commit 99058032db7cafbc507a3fbe8cae6be2d9f65ee3](https://github.com/tnalpgge/rank-amateur-cowsay/tree/99058032db7cafbc507a3fbe8cae6be2d9f65ee3). These remain a separately invoked program under their [own license](server/vendor/cowsay/LICENSE).

## Pause and reconnect

The Node server owns the simulation. Clients never calculate authoritative damage, economy, item ownership or movement, and do not receive hidden live enemy state.

When a required human disconnects, the match pauses after socket-close or heartbeat detection. Their slot is reserved **indefinitely**: there is no automatic AI takeover or expiry. Eliminated spectators do not block play.

Reopen the same browser/site and choose **Reconnect to saved match**. Your private reconnect key is stored locally, not in the invite link. Clearing browser data or forgetting the key can make that human slot unrecoverable. Do not share browser storage or private keys.

The server checkpoints active matches and saves paused matches to SQLite. After a server restart, a match resumes from its last durable checkpoint only after all required humans reconnect. Recent actions may roll back. Offline time does not advance gameplay. Disk-write failures halt the match visibly rather than pretending it is safely saved.

The original room creator can explicitly abandon/delete a saved room. No automated cleanup removes paused games. If storage reaches capacity, new rooms are rejected until the operator increases capacity or an authorized user explicitly abandons a room.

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
| `PAGES_BASE` | Build base path, such as `/red-dragon/`. |

## GitHub Pages + Render

1. Publish the repository and enable GitHub Pages with **GitHub Actions** as its source.
2. Provision the Render Node service described in [render.yaml](render.yaml), including its **paid persistent disk**. The blueprint does not itself authorize a purchase.
3. Configure `ALLOWED_ORIGINS` as `https://richardharris84.github.io` (or your exact custom-domain origin), without `/red-dragon`.
4. Configure the repository Actions variable `GAME_SERVER_URL` with the resulting `wss://YOUR-SERVICE.onrender.com/ws`.
5. Run the **Validate and deploy** workflow. It builds with `/red-dragon/` for the project site.
6. Verify `/healthz`, a complete HTTPS/WSS match, disconnect/rejoin, and restart recovery before calling the hosted game ready.

Without a configured server, Pages is only a static frontend and cannot run multiplayer or AI practice. The interface displays this limitation explicitly. Render's normal filesystem is ephemeral; putting the database outside the disk mount loses saves on redeploy.

Vercel is an optional frontend alternative, not required. Its current Functions support WebSockets, but duration limits and external-state coordination make it a poor drop-in replacement for this continuous single-instance simulation.

### Backups and operations

`npm run backup -- PATH_TO_BACKUP.sqlite` uses SQLite's online backup API for a consistent backup. Set `DATABASE_PATH` to the live mounted database. Back up to separate durable storage; the same disk is not disaster recovery. Protect backups because they include private session metadata. Stop the service before restoring a database.

Run one server instance per SQLite disk. Save/protocol versions are checked; incompatible saves must be migrated or opened with a compatible release, not silently discarded. Maintenance can interrupt connections; reconnect/recovery is supported, not zero downtime.

For isolated preview capacity checks, set `CAPACITY_METRICS=true` to log 30-second simulation-step p50/p95/maximum timings, active match and participant counts, process RSS, and Node's detected memory limit. Keep this disabled in production unless operationally needed.

The island redesign deletes version 1 match records in its transactional schema migration; the complete `josh_messages` archive is retained. Before upgrading, stop the service and make an independently stored, verified backup of the persistent database, then test restoring it in isolation. Deploy matching client and server versions together. The old server cannot open the migrated schema. For rollback, stop the service and preserve a separate copy of the migrated database before restoring the pre-upgrade backup; reconcile any newer Josh replies from that copy before returning to service. Never reset or discard either database as a rollback shortcut.

Server authority limits forged commands and hidden-information leaks, but cannot prevent collusion or all cheating. This release has no ranked matchmaking, accounts, naval gameplay, campaigns, native app package, or offline mode.

## Validation

```powershell
npm run lint
npm test
npm run build
npm run test:browser
```

Browser tests launch their own temporary server/site and clean them up. On Windows they use installed Edge. On Linux/CI, install the declared Playwright Chromium browser with `npx playwright install --with-deps chromium`.

Functional browser journeys select Low graphics through the normal UI on desktop; touch devices already default to Low. Your choice is remembered and applied before scene initialization on subsequent visits; Low does not generate an unused environment reflection map. Low disables shadow maps and environment reflections and caps the drawing buffer at 147,456 pixels (512x288 equivalent), maintaining aspect ratio and full-resolution HTML controls. The budget is recalculated on resize, including orientation changes. Desktop and touch journeys check the actual buffer dimensions. Failed journeys retain action traces and failure screenshots without continuous screenshot or DOM-snapshot capture. These checks are not a hardware-performance certification.

The serial browser suite has an eight-minute ceiling, accounting for the added journeys. A combined run reached the former seven-minute limit before the final three-client journey could finish; the new ceiling accommodates its existing 120-second allowance. Browser tests select Low graphics before scene construction to avoid first rendering the heavier default scene. The audio/guide and portrait touch journeys allow 90 seconds for browser focus, audio initialization and software-rendered orientation checks; desktop/reconnect, onboarding and cinematic journeys allow 75 seconds each. Ordinary tests retain their 45-second limit and UI actions retain their 10-second limit, except for the three-client test's initial welcome-form readiness, name entry and room-refresh clicks, which allow 30 seconds after slow page loads. These budgets accommodate software-rendered CI without disabling assertions or adding retries.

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
