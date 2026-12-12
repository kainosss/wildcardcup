# The Wildcard Cup

A mobile-first tournament manager for **The Wildcard Cup**, an annual social-but-competitive pickleball tournament. The format:
- 16 doubles teams in 2 random pools of 8;
- 56 round-robin pool games over 7 rounds on 8 courts;
- cross-pool semi-finals, a Bronze playoff and a Grand Final;
- the optional Wildcard Plate backdraw.

The organiser runs everything from a phone while also playing. It is one application, the organiser interface: there is no sign-in and no public page.

> **Status: Stage 5 complete; production deployment (Stage 6) awaits approval.** The whole tournament (registration, pool draw, 56 pool matches, semi-finals, Bronze, Grand Final, the Plate and the results podium) runs from the organiser app, with practice mode, JSON/CSV backup and restore. Deployment steps, recovery and after-event removal: [`docs/DEPLOY.md`](docs/DEPLOY.md). Plan, requirements and decision log: [`docs/PLAN.md`](docs/PLAN.md).

## Architecture at a glance

```
src/engine/   Pure TypeScript tournament engine. No I/O; deterministic with injected time, ids and randomness.
src/server/   Cloudflare Worker: router, input validation, D1 repository, command executor, backup/restore.
src/web/      React organiser app (screens, score sheet, drafts), built by Vite into dist/client and served as Worker static assets.
migrations/   D1 schema migrations (SQL).
tests/engine  Engine unit, property and simulation tests (Node).
tests/api     API + real D1 integration tests, run inside the Workers runtime (Miniflare).
tests/web     Unit tests for the web app's score options and unsaved-entry storage.
tests/e2e     Playwright browser tests (phone sizes to desktop) against a local Worker and a throwaway D1 database,
              including six full finals simulations.
```

**Request flow for a write:**
1. `POST /api/admin/tournaments/:id/commands` with `{ idempotencyKey, command }`.
2. The Worker checks the request is same-origin JSON and validates the payload.
3. It loads a consistent snapshot of the tournament, and `engine.apply()` produces the new state plus audit and event records.
4. The repository writes the difference in **one atomic D1 batch**. The first statement records the idempotency key; a trigger aborts the whole batch if the tournament changed in the meantime, and the Worker then re-reads and retries.
5. If the same key arrives again (a retry after a lost response), the original outcome is returned and nothing is applied twice.

## Requirements

- Node.js 22+ and npm.
- No Cloudflare account is needed for local development or tests.

## Getting started

```bash
npm install
```

```bash
npm run check
```

`npm run check` runs type-checking, all tests and the production build.

### Try the organiser app locally

The quickest way to click through the app is to build it and let the Worker serve it:

```bash
npm run build
```

```bash
npm run dev:api
```

Then open http://localhost:8787/ (use your browser's device toolbar for a phone-sized view). You start at "New tournament"; everything is stored in a local database under `.wrangler/`.

### Local development

Run the API in one terminal and the web app in another:

```bash
npm run dev:api
```

```bash
npm run dev:web
```

- `dev:api` applies migrations to a local D1 database (stored in `.wrangler/`) and starts the Worker on port 8787.
- `dev:web` starts Vite on port 5173 and proxies `/api` to the Worker.

### Scripts

| Script | Purpose |
|---|---|
| `npm run typecheck` | Strict TypeScript check of source and tests |
| `npm test` | All tests (engine + API/D1) |
| `npm run test:engine` | Engine tests only (fast) |
| `npm run test:api` | API + D1 integration tests in the Workers runtime |
| `npm run build` | Production build of the web app into `dist/client` |
| `npm run db:migrate:local` | Apply migrations to the local D1 database |
| `npm run check` | Type-check + tests + build |
| `npm run test:e2e` | Build, then run the Playwright browser tests against a fresh local database |
| `npm run check:all` | `check` plus the browser tests |
| `scripts/deploy.sh` | Production deploy to your own Cloudflare account (needs approval; see `docs/DEPLOY.md`) |

## API

| Method | Path | Access |
|---|---|---|
| GET | `/api/health` | Health check |
| GET / POST | `/api/admin/tournaments` | List, or create a `live` or `demo` (practice) tournament |
| GET | `/api/admin/tournaments/:id` | Full state plus derived view (standings, courts, round progress, finals) |
| POST | `/api/admin/tournaments/:id/commands` | Apply one command (idempotent) |
| GET | `/api/admin/tournaments/:id/audit` | Score audit history |
| GET | `/api/admin/tournaments/:id/export.json` | Complete backup (download) |
| GET | `/api/admin/tournaments/:id/export.csv` | Results as CSV (download) |
| POST | `/api/admin/restore` | Rebuild a backup as a new tournament (only when none is open) |
| POST | `/api/admin/tournaments/:id/demo` | Practice tools (`teams`, `pools`, `round`, `all-pools`, `championship`, `plate`); practice tournament only |
| POST | `/api/admin/demo/reset` | Archive the practice tournament and start a fresh one |

There is no sign-in. Every write must be same-origin JSON with an idempotency key.

**Commands:**
- *Teams and setup:* `CreateTeam`, `UpdateTeam`, `DeleteTeam`, `UpdateSettings`.
- *Pool draw:* `GeneratePools`, `ReturnToRegistration`, `ConfirmPools`.
- *Rounds and courts:* `StartNextRound`, `StartMatch`, `MoveMatch`, `SetCourtStatus`.
- *Results:* `RecordScore`, `WithdrawTeam`, `ReinstateTeam`.
- *Standings:* `ResolveTie`, `ConfirmStandings`.
- *Finals:* `StartSemiFinals`, `GeneratePlate`, `SkipPlate`, `ClosePlate`, `StartReadyPlateMatches`.
- *Reset:* `ArchiveTournament`.

## Security summary

- **No sign-in, by the organiser's choice.** Anyone who learns the address can use the app. The production address is random, never advertised, and not indexed (`X-Robots-Tag: noindex`, `robots.txt`, meta tag). Take the Worker offline after the event (`docs/DEPLOY.md`).
- Cross-origin and non-JSON writes are refused; every command is validated against a strict allow-list.
- Integrity: idempotent writes, a version guard, stale-screen protection, database constraints and triggers, append-only score history.
- Practice tools only run on practice data.
- Strict security headers on API responses and static assets.
- No secrets in the repository. The production config (Worker name, database id) is generated locally and git-ignored.
- Archiving never deletes. Restoring creates a new copy and never overwrites.

## Infrastructure and cost

Nothing has been deployed yet. Production deployment (Stage 6) requires explicit approval. It uses one dedicated Worker on a `workers.dev` address and one dedicated D1 database in the organiser's existing paid Cloudflare account; nothing else. See [`docs/DEPLOY.md`](docs/DEPLOY.md).
