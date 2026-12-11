# The Wildcard Cup

A mobile-first tournament manager for **The Wildcard Cup**, an annual social-but-competitive pickleball tournament. The format:
- 16 doubles teams in 2 random pools of 8;
- 56 round-robin pool games over 7 rounds on 8 courts;
- cross-pool semi-finals, a Bronze playoff and a Grand Final;
- the optional Wildcard Plate backdraw.

The organiser runs everything from a phone while also playing. Participants get a read-only live page.

> **Status: Stage 2 complete (foundation and tournament engine).** The organiser UI arrives in Stage 3. See [`docs/PLAN.md`](docs/PLAN.md) for the full plan, the confirmed requirements, the decision log and the progress tracker.

## Architecture at a glance

```
src/engine/   Pure TypeScript tournament engine. No I/O; deterministic with injected time, ids and randomness.
src/server/   Cloudflare Worker: router, Access JWT auth, input validation, D1 repository, command executor.
src/web/      React single-page app (Stage 3+), built by Vite into dist/client and served as Worker static assets.
migrations/   D1 schema migrations (SQL).
tests/engine  Engine unit, property and simulation tests (Node).
tests/api     API + real D1 integration tests, run inside the Workers runtime (Miniflare).
```

**Request flow for a write:**
1. `POST /api/admin/tournaments/:id/commands` with `{ idempotencyKey, command }`.
2. The Worker verifies the Access JWT and validates the payload.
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
cp .dev.vars.example .dev.vars
```

```bash
npm run check
```

`npm run check` runs type-checking, all tests and the production build.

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

Locally, the organiser is signed in as `DEV_ADMIN_EMAIL` from `.dev.vars`. That bypass only works when **all** of these are true:
- `ENVIRONMENT` is exactly `development`;
- `DEV_ADMIN_EMAIL` is set;
- the request host is `localhost`.

Anywhere else the Worker requires a valid Cloudflare Access token, and fails closed if Access is not configured.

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

## API (Stage 2)

| Method | Path | Access |
|---|---|---|
| GET | `/api/health` | Public |
| GET | `/api/public/snapshot` | Public, read-only. Live tournament only; ETag/304 |
| GET | `/api/admin/session` | Organiser |
| GET / POST | `/api/admin/tournaments` | Organiser: list, or create a `live`/`demo` tournament |
| GET | `/api/admin/tournaments/:id` | Organiser: full state plus derived view (standings, courts, round progress) |
| POST | `/api/admin/tournaments/:id/commands` | Organiser: apply one command (idempotent) |
| GET | `/api/admin/tournaments/:id/audit` | Organiser: score audit history |

**Commands:**
- *Teams and setup:* `CreateTeam`, `UpdateTeam`, `DeleteTeam`, `UpdateSettings`.
- *Pool draw:* `GeneratePools`, `ReturnToRegistration`, `ConfirmPools`.
- *Rounds and courts:* `StartNextRound`, `StartMatch`, `MoveMatch`, `SetCourtStatus`.
- *Results:* `RecordScore`, `WithdrawTeam`, `ReinstateTeam`.
- *Standings:* `ResolveTie`, `ConfirmStandings`.
- *Reset:* `ArchiveTournament`.

## Security summary

- The organiser signs in with Cloudflare Access (email one-time PIN). The Worker independently verifies the Access JWT on every admin request: signature, issuer, audience, expiry, and the organiser email allow-list.
- The public API only accepts GET and contains no write code paths. Cross-origin and non-JSON writes are refused.
- Strict security headers are set on API responses and static assets.
- No secrets are in the repository. `.dev.vars` is git-ignored, and production values are configured as Worker variables or secrets in Stage 7.
- Reset archives rather than deletes. Score history is append-only, enforced by database triggers.

## Infrastructure and cost

Nothing has been deployed yet. Production deployment (Stage 7) requires explicit approval. It will use:
- a dedicated Worker;
- a dedicated D1 database;
- its own configuration and secrets in your existing Cloudflare account.

It will not touch any existing Cloudflare project.
