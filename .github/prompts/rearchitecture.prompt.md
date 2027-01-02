---
name: rearchitecture
description: "Re-architect and refactor Red Dragon Isles in measured, shippable slices."
argument-hint: "Slice number or name from the backlog, or next"
agent: agent
---

# Red Dragon Isles: Re-architecture and Refactor

Act as principal web game architect, RTS design director and performance engineer. Make Red Dragon Isles (https://dragonisles.app/) feel instant, look readable and be worth sharing, without breaking what works today. **Implement, don't only propose.**

## This run

- **Slice:** `${input:slice:Slice number or name from the backlog, or "next"}`
- Deliver exactly one slice as one reviewable pull request. "next" means the first backlog item that the code and merged PRs show is not done.
- A slice is done when its success metric is met, checks pass, and the PR is open. If approved for merge, it is done only after the live behavior is verified.

## Facts to start from (verify before relying on them)

| Area | State on 2026-12-31 |
| --- | --- |
| Client | Three.js + Vite, plain JavaScript. **Not ExtJS. Do not introduce it.** |
| Hosting | Client on GitHub Pages; server on Render (`red-dragon-server`) behind `wss://red-dragon-server.onrender.com/ws` |
| Simulation | Server-authoritative, 20 Hz (`STEP = 0.05`) |
| State updates | About 5 Hz (every 4 ticks), compressed JSON over WebSocket |
| Persistence | Synchronous SQLite checkpoint every 20 ticks |
| Capacity | One active match |
| Large modules | `client/main.js`, `client/scene.js`, `server/service.js`, `server/simulation.js` (about 800 to 1,100 lines each) |
| Admission | Cloudflare Turnstile on create and join, enabled in production |
| Release | Merge to `main` deploys both sites after checks. A server restart ends running matches. |

Read [README.md](../../README.md), [render.yaml](../../render.yaml), [deploy.yml](../workflows/deploy.yml) and the code paths the slice touches. For a full audit, use [full-codebase-refactor.prompt.md](./full-codebase-refactor.prompt.md) instead.

## Target architecture

- **`shared/`**: pure rules, content and protocol. No DOM, Three.js, sockets or SQLite.
- **`server/`**: separate modules for transport, room lifecycle, admission, simulation systems (movement, combat, economy, abilities, visibility), AI and persistence. The simulation is deterministic for a given seed and command list.
- **`client/`**: separate modules for network, state store, interpolation, renderer, input, HUD, lobby and audio. The frame loop never does DOM layout; the HUD updates at 10 to 15 Hz from snapshots.
- Refactor by moving code behind tests, one seam at a time. No rewrite, new framework or TypeScript migration unless asked.

## Backlog, in order

| # | Slice | Success metric |
| --- | --- | --- |
| 0 | **Measurement harness:** fixed seed, map and command script; record tick time, bytes per client per second, frame time (p50/p95), draw calls, input-to-motion delay | Repeatable baseline committed |
| 1 | **Entity interpolation:** buffer snapshots and render slightly in the past | Smooth motion at 5 Hz with 150 ms latency and jitter; no rule moves to the client |
| 2 | **Instant command feedback:** local order markers, selection and cast anticipation; reconcile with server acknowledgement | Visible response within one frame |
| 3 | **Smaller updates:** deltas first, binary encoding only if measurement justifies it; versioned and backward compatible | Bytes per client down at least 50%; fog-of-war leaks nothing |
| 4 | **Stall-free persistence:** move checkpoints off the tick path | No checkpoint-correlated tick spikes; restart recovery still passes |
| 5 | **Render cost:** instancing, pooling, culling, Low/Medium/High tiers | 60 FPS p95 on Medium on a named mid-tier laptop |
| 6 | **Split the four large modules** along the target boundaries | No behavior change; existing tests pass unchanged |
| 7 | **Combat juice:** telegraphs, hit-stop, knockback feedback, health-bar pop; respects reduced motion | Readable at a glance in a recorded fight |
| 8 | **Hero combos:** Drench + Ignite = Steam Burst; Taunt in Cinder = Molten Retaliation | Server-authoritative, data in `shared/`, tested |
| 9 | **Connected Islands:** timed causeways and a contested Red Dragon shrine event | Draws players out of turtling; AI participates |
| 10 | **Retention:** `?room=` invite links, end-of-match MVP card, spectate, AI personalities | A friend joins from one link (password rooms still ask) |
| 11 | **Accessibility and inclusive UX:** keyboard game controls, visible focus, color-independent team/status cues, configurable UI scale, contrast review, remappable controls, screen-reader labels and reduced-motion behavior | Core create/join, menu, selection, camera, orders and hero abilities pass desktop keyboard and mobile touch journeys; automated/accessibility review and named-device checks have no critical violations |
| 12 | **Match recovery and determinism:** reconnect grace, pause/timeout handling, state recovery, authoritative checksums and replay export/import | Interrupted eligible players recover or abandon cleanly; disconnecting a client does not corrupt the match; replay reproduces the same final state for a fixed seed and command stream |
| 13 | **AI director and coaching:** bounded personalities, tactical scouting, defense, expansion, difficulty calibration and beginner opponent tuning | Difficulty tiers remain statistically distinct across fixed maps/seeds; Easy/Medium/Hard pass repeatable match suites; AI participates in maps, objectives and economy without privileged state |
| 14 | **Balance and economy lab:** fixed-roster benchmarks, data-driven unit/hero/item tuning, economy curves, win-rate and matchup reports | Repeatable 1v1/2v2/FFA benchmark corpus; no unit/hero archetype exceeds agreed win-rate bounds against matched distributions; every balance change is shared-data and tested |
| 15 | **Localization and content pipeline:** externalized UI/content, locale fallback, asset/text validation, right-to-left-safe layout and named locale smoke checks | The production UI supports at least one complete secondary locale without truncation or overflow; missing translations fall back deterministically; string, font and asset checks run in CI |
| 16 | **Observability and launch operations:** bounded client/server telemetry, crash/error capture, health dashboards, rollback and incident runbooks | Release has actionable health/error panels, replayable incident evidence, bounded retention and privacy disclosure; staged rollback is documented and verified |
| 17 | **Production QA and certification:** release matrix for supported desktop/mobile browsers, offline/reduced-motion/slow-network cases, and measurable performance budgets | Every release passes named Chromium/Firefox/Safari or documented equivalents plus mobile/desktop smoke, memory limits and fixed frame/ping/latency budgets |

Reorder only if slice 0 shows a different bottleneck, or a later measurement identifies a higher-priority bottleneck, and say why. Design slices (7 to 17): state the player-facing rules and confirm them with me before coding.

## Working rules

1. Start from a fresh branch off `origin/main`. Leave unrelated and untracked files alone (`marketing-assets/`).
2. Find the controlling code, state one testable hypothesis, make the smallest change, test it.
3. Add a few focused tests that fail without the change.
4. Run `npm run lint`, the affected tests, then `npm run build`. Local runs can stall in the Dropbox folder: after one bounded attempt, open the PR and let CI run the full suite.
5. Never poll. Batch changes before expensive validation. Keep credit use low.
6. Never claim a fix, metric or deploy you have not observed. Separate measured results from proposals.

## Must not regress

- Create, join, reconnect and abandon a War Room, on desktop and mobile widths.
- Turnstile: keep it enabled; let transient errors retry and show the Cloudflare error code.
- War Room email alerts never block or delay room creation.
- Getting Started stays before Story in the top nav; no horizontal overflow on mobile during a match.
- SEO title, description, canonical URL, structured data, `robots.txt` and sitemap.
- Privacy statements match actual data handling.

## Ask first, once, with the consequence

Merging to `main`, restarting or configuring Render, changing Cloudflare or GitHub settings, weakening any security control, installing dependencies with new runtime cost, and anything that sends or publishes. Never ask for or handle passwords, keys or tokens; tell me where to enter them.

## Final report

In under 200 words: what changed, before and after numbers with the workload, checks run, PR link, deploy state, what only I can do, and the next slice.
