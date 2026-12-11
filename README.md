# Custom Mope-style multiplayer game

A playable, server-authoritative, browser-based multiplayer "eat → evolve → survive" game with its own
engine, binary protocol, world generator, account server, master/region servers and asset tooling.
All code is original. Art is procedural (SDF circles) unless you supply sprites (see *Assets*).

## Run it

```bash
bun install
bun run build:client
bun run dev            # master :8080, account :9003, game :9001
# open http://localhost:8080
```
`bun run test` runs 11 Bun tests (protocol, world gen, ECS/grid, live game server over WebSocket, account API) and the Python downloader test.
Production: see `docker-compose.yml`, `.env.example`, `deployment/RUNBOOK.md`.

## Architecture

```
client/        TS browser client: WebGL2 batched renderer (+Canvas2D fallback), net Web Worker, prediction, HUD, touch controls
engine/        ECS (typed-array SoA), spatial grid, shared movement sim, seeded world generator
shared/        binary serialization, versioned protocol, animal JSON database, config
servers/       game-server (authoritative 30 Hz), master-server (matchmaking + static + /api proxy), account-server (SQLite), region-server (heartbeat agent)
database/      SQL migrations (applied automatically), seeds
python-tools/  asset_fetcher.py + manifest/config
```
Flow: client → `GET /api/matchmake` (least-loaded healthy server in the chosen region) → `wss` game server. Clients send only intent
(angle, magnitude, ability); the server simulates, validates, and replicates 15 Hz interest-filtered snapshots. The client predicts its own
movement with the *same* movement code and reconciles on each snapshot; other entities are interpolated ~110 ms behind.

## Status vs. the 45-task plan (honest)

| Area | Status |
|---|---|
| Python downloader (T7–14): asyncio+aiohttp, **global `Semaphore(75)`** + per-host limits & pacing, retries/backoff/`Retry-After`, Range resume, SHA-256, dedupe, magic-byte type check, categorisation, JSON+TXT reports, host allowlist | **Done & tested** (peak concurrency measured = 75) |
| ECS, spatial grid, shared fixed-step sim, prediction/reconciliation, interpolation (T16/17/20/21) | **Done & tested** |
| Binary protocol w/ validation, versioning, quantised entity updates, interest management (T23/35) | **Done & tested** (not bit-packed below byte granularity) |
| Procedural world, 5 biomes, lakes/lava, spawning (T24–26) | **Done** (deterministic by seed) |
| Animal DB (36 animals, 9 tiers, 5 lines, evolution graph), movement, XP/evolution, abilities (sprint/harden/roar/dive), hazards (air/cold/thirst/lava), combat incl. tail-bites/knockback, 1v1 duels (T27–32) | **Done**; balance is a first pass |
| Auth server, argon2id, hashed sessions, rate limits, migrations, stats, leaderboard, achievements, daily quests, settings, reports (T36–39) | **Done & tested** |
| Anti-cheat/moderation (T40): server-authoritative movement, strikes→kick, input rate limit, admin kick/ban, report queue | **Basic** — no statistical detection |
| Master + regions (T34), Docker/Caddy HTTPS/backups (T44) | Done; **images not built/tested** (no Docker daemon where this was written) |
| Rendering (T18): WebGL2 instanced + Canvas2D fallback | Done. **WebGPU/WGSL backend is NOT implemented** |
| Multithreading (T22) | Client net/decode worker only. **No server worker threads, no physics worker** |
| Mobile (T43) | Touch joystick/ability button/responsive CSS written, **not tested on devices** |
| Perf pass / load test (T42), launch (T45) | Not done. Server tick ≈ 0.3 ms with ~100 entities; no soak test |
| Original art/audio | Placeholder procedural graphics; no audio |

## Assets (fetcher)
`python3 -I python-tools/asset_fetcher.py [--dry-run]` reads `approved_manifest.json` + `downloader_config.json`.
A host is fetched **only** if it is enabled in the config, and hosts marked `requires_explicit_permission` additionally need a non-empty
`authorization_ref` (record your written permission there). `mope.io` / `s3.mope.io` ship **disabled**; the manifest contains placeholder URLs
(`REPLACE_ME`, `"enabled": false`) because the real asset paths aren't known to this repo. Fill in the URLs you're authorised to fetch,
set `enabled`, run, then `python3 scripts/build_asset_index.py`: the client automatically draws `assets/animals/<key>.png`,
`assets/food/<key>.png`, or animation frames in `assets/animations/<key>/*.png` (12 fps) over the procedural circles.
Animal keys are in `shared/configurations/animals.json`. Sprite atlases/texture-frame parsing is not implemented — one image (or frame set) per key.
Note: Mope.io's published terms prohibit automated collection without authorisation, so keep your permission on file.
