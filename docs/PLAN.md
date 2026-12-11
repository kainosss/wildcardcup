# The Wildcard Cup — Plan, Requirements & Progress

**Current status:** Stage 2 (Foundation & Tournament Engine) is complete and awaiting organiser review. Stage 3 has not started.

This document is the single source of truth for:
- confirmed requirements;
- architecture;
- the decision log;
- progress.

Keep it updated at the end of every stage.

---

## 1. Progress tracker

| Stage | Scope | Status |
|---|---|---|
| 1 | Planning & architecture | ✅ Approved |
| 2 | Foundation, database, auth, engine (teams, draw, fixtures, courts, scoring, standings, withdrawals, corrections), API, tests | ✅ Complete, awaiting review |
| 3 | Mobile organiser UI: design system, navigation, Teams, Pool draw, Live dashboard, court cards, score sheet, rounds, standings | ⏳ Not started |
| 4 | Finals & Wildcard Plate: championship, Bronze → Grand Final stage, plate 0–12 entrants, social play, court overview, safe corrections | ⏳ |
| 5 | Public portal: snapshot, search, QR, polling, podium | ⏳ (basic snapshot endpoint exists) |
| 6 | Demo mode tooling and full end-to-end / mobile / performance testing | ⏳ (demo isolation exists at data level) |
| 7 | Production deployment. **Requires explicit approval.** | ⏳ |
| — | Export (CSV/JSON), restore procedure, results & statistics page | ⏳ Stages 5–6 |

### Stage 2 — delivered

- [x] Project foundation:
  - strict TypeScript, Vite + React scaffold, Wrangler config;
  - local D1;
  - `.dev.vars` handling;
  - npm scripts.
- [x] D1 schema and migration `migrations/0001_initial.sql`, with constraints and triggers (see §5).
- [x] Authentication architecture:
  - Cloudflare Access JWT verification in the Worker (fails closed);
  - organiser allow-list;
  - a local-only dev login guarded three ways;
  - same-origin and JSON-only writes.
- [x] Tournament lifecycle state machine, with every command checked against the stage.
- [x] Team management:
  - create, edit and delete;
  - stable team numbers 1–16;
  - optional team name;
  - registration progress;
  - membership locked after pools are confirmed (only a deliberate, logged spelling correction is allowed).
- [x] Duplicate player prevention, insensitive to case, accents and spacing, in both the engine and the database.
- [x] Random pool draw:
  - crypto Fisher–Yates with rejection sampling;
  - regenerate until confirmed, then locked.
- [x] Round-robin fixtures (circle method): 56 matches in 7 rounds of 8.
- [x] Automatic court allocation:
  - Pool A on courts 1–4, Pool B on 5–8;
  - no team on one court more than twice;
  - every team visits all four of its pool's courts.
- [x] Scoring validation: first to 11 (default), and win by two with a hard cap of 15.
- [x] Atomic, idempotent result submission, with optimistic concurrency and automatic retry.
- [x] Standings derived from results, with the full tiebreak cascade and organiser tie resolution.
- [x] Withdrawals:
  - remaining games become 11–0 forfeits, labelled as forfeits;
  - the team is ranked last and is ineligible;
  - a reinstate command undoes a mistaken withdrawal.
- [x] Score corrections:
  - append-only audit;
  - stale-screen protection;
  - impact confirmation when confirmed standings would change.
- [x] Round progression:
  - one tap starts all 8 matches;
  - the next round unlocks when 8/8 are recorded;
  - an early-start override that is checked for conflicts;
  - court moves and swaps;
  - court status (available, social, unavailable).
- [x] Pool play ends automatically after the 56th result; standings confirmation is then required.
- [x] Basic public snapshot: live tournament only, ETag/304, can be hidden.
- [x] 135 automated tests (see §9).

---

## 2. Confirmed requirements (organiser decisions)

### Format (fixed unless explicitly changed)
- 32 players, 16 doubles teams, 2 randomly drawn pools of 8, single round robin.
- 7 rounds × 8 matches = 56 pool matches; 7 games per team.
- 8 courts. Pool play uses courts 1–4 for Pool A and 5–8 for Pool B.
- Top 2 per pool qualify. SF1 = A1 v B2, SF2 = B1 v A2. Then Bronze, then the Grand Final: 60 main matches.
- Optional Wildcard Plate for teams placed 3rd–8th; Social play; Withdrawn.

### Scoring
- Games to 11. The default is **first to 11**: the winner has exactly 11 and the loser 0–10.
- **Win by two** has a **hard cap of 15**. Valid results:
  - 11–0 to 11–9;
  - 12–10, 13–11, 14–12;
  - 15–13 and 15–14.
- No ties, negatives or decimals. The winner is derived automatically.
- The scoring format **locks once competitive play begins**, which is when pools are confirmed.

### Withdrawals
- Completed results are kept, and the remaining games are recorded as **11–0 forfeits**, clearly labelled.
- Withdrawn teams cannot qualify for the championship or the Plate. Eligibility is recalculated, and the organiser reviews qualification before confirming standings.
- Forfeits count in standings as 11–0. Statistics must distinguish forfeits from games actually played (Stage 5/6).

### Wildcard Plate
- Participation is optional and can be 0–12 teams. **At least 2 entrants** are needed. With 0 or 1 entrant the Plate does not run, and no winner is awarded.
- Byes go to the top seeds. Seeding order:
  1. pool finishing position;
  2. wins;
  3. point differential;
  4. points for;
  5. manual resolution.
- Avoid same-pool opening matches where practical.
- The Plate is fully independent of the championship and of pool standings.

### Finals scheduling
- SF1 on court 1 and SF2 on court 2, simultaneously.
- Then the **Bronze playoff** (court 2), then the **Grand Final** (court 1).
- The Grand Final has its **own tournament stage**. Other matches and social play are paused so everyone can watch.
- Courts 3–8 are available for the Plate and social play during the semi-finals and Bronze.
- Manual court overrides are always possible, always conflict-checked.

### Authentication
- Cloudflare Access with **email one-time PIN**, restricted to the organiser's approved email. This is configured during deployment (Stage 7).

### Infrastructure
- Use the organiser's **existing paid Cloudflare account**: a dedicated Worker, a dedicated D1 database, isolated configuration and secrets, and separate production and local environments.
- **Do not** modify existing Cloudflare apps, sites, databases or domains.
- **Do not** buy a domain or activate paid services without approval.
- The domain will be decided closer to deployment. It does not block development.

### Public polling (Stage 5)
- Check every 15 s, pause when the tab is hidden, and stop when the tournament is completed.
- Use ETag/304 so unchanged data is not downloaded again.
- Back off exponentially after failures.
- Never overlap requests (one request in flight at a time).
- Show the last successful update, with its time, while offline.
- Prioritise reliability and simplicity over free-tier limits (the account is paid).

### Public portal (Stage 5)
- Read-only; no accounts.
- Shows:
  - stage and round;
  - teams and pools;
  - live standings;
  - current, upcoming and completed fixtures with courts;
  - championship and Plate brackets;
  - podium.
- Search by player or team name. Shareable link and QR code. Updates automatically.
- Can be disabled without affecting administration.
- Shows the minimum personal data: first names, display names or nicknames only.
- No registration, messaging or player score submission.

### Demo mode (Stage 6)
- Fully isolated and clearly labelled. Supports the whole tournament:
  - populate 32 players and 16 teams;
  - randomise pools and generate 56 fixtures;
  - start rounds;
  - enter scores manually, simulate a round, or simulate all remaining matches;
  - corrections, withdrawals and forfeits;
  - confirm standings;
  - finals and different Plate configurations;
  - courts;
  - complete the tournament and review results;
  - reset.

### Export, recovery & results (Stages 5–6)
- CSV and JSON export. The JSON must be enough to reconstruct the whole tournament:
  - configuration, players, teams and pools;
  - fixtures, results and forfeits;
  - tiebreaks;
  - both brackets;
  - courts;
  - correction history;
  - stage.
- A documented **and tested** restore procedure. Reset archives the tournament and never deletes it.
- Results page:
  - Champion, runner-up, Bronze, 4th, Plate winner;
  - final pool standings;
  - complete match history;
  - totals.
- Optional statistics come after core work:
  - highest-scoring team;
  - best point differential;
  - fewest points conceded;
  - closest matches.

  Forfeits are excluded from "played" statistics.

### Competition-day UX (Stage 3)
- Expected flow:
  1. enter 16 teams;
  2. generate pools;
  3. confirm (fixtures and courts are created automatically);
  4. start round 1;
  5. enter 8 scores;
  6. start the next round, and repeat to round 7;
  7. confirm standings;
  8. finals and Plate;
  9. complete.
- The **Live** tab is the fastest way to administer every match. It shows:
  - stage and round;
  - all 8 courts with teams and players;
  - Enter Score / Edit Score;
  - outstanding results and progress;
  - **Start Next Round**.
- After a successful save, return to the dashboard.
- No confirmation dialog for routine saves. Destructive actions need clear confirmation.
- Entered scores are kept locally if a save fails. They are never shown as confirmed.
- One-handed use; large targets; no horizontal overflow; outdoor contrast; minimal animation and transitions.
- Bottom navigation: Live · Teams · Pools · Finals · More.

### Development standards
- Strict TypeScript and minimal dependencies.
- Layered: engine / database / API / frontend.
- Tests alongside critical code.
- Keep the README and this plan current, and record decisions.
- Descriptive commits. Never commit secrets.
- No unrelated features and no infrastructure without approval.
- Report at the end of every stage.

---

## 3. Architecture

```
            ┌──────────── Cloudflare (dedicated Worker + dedicated D1) ─────────────┐
 Organiser  │ Cloudflare Access (email OTP) on /admin* and /api/admin/*             │
 phone ────►│        ▼                                                              │
 Public ───►│ Worker: static SPA assets (dist/client) + /api router                 │
 phones     │   /api/public/*  GET-only, live tournament only, ETag/304             │
            │   /api/admin/*   verify Access JWT → validate → command executor      │
            │         │                                                             │
            │   src/engine (pure) ── apply(state, command) → new state + audit      │
            │         │                                                             │
            │   src/server/repo ── one atomic D1 batch per command (guarded)        │
            │         ▼                                                             │
            │   D1 (SQLite) + Time Travel point-in-time recovery                    │
            └───────────────────────────────────────────────────────────────────────┘
```

### Dependencies

| Kind | Packages |
|---|---|
| Runtime | `jose` (JWT verification), `react`, `react-dom` |
| Development | `typescript`, `vite`, `@vitejs/plugin-react`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`, `@cloudflare/workers-types`, `@types/react*` |

No router framework, ORM, state library, UI kit or third-party service.

### Layers

- **Engine (`src/engine`).** Pure and deterministic. Time, ids and randomness are injected. A test enforces that it imports nothing outside itself.
- **Repository (`src/server/repo.ts`).**
  - Loads a consistent snapshot with a read batch.
  - Writes the *difference* between the before and after states as one batch.
  - Uses two-phase updates so the unique indexes never trip on transient states: courts and pool slots are released first, and players are deleted then re-inserted.
  - Orders updates so matches leaving play are written before matches entering it.
- **Executor (`src/server/executor.ts`).**
  1. Idempotency lookup.
  2. Load the snapshot.
  3. Run the engine.
  4. Write a guarded batch.
  5. On a version conflict, retry with jittered backoff, up to 12 attempts.
- **Router (`src/server/app.ts`).** Hand-written; small and auditable.

### Write protocol (exactly-once)

```
client: { idempotencyKey: <uuid kept until a final answer>, command }
server: key already stored?  → return the stored outcome (replayed: true)
        else load state v → engine.apply → batch[
          INSERT mutations(key, expected_version = v)   ← trigger aborts if version ≠ v
          UPDATE tournaments … version = v + 1
          …row changes, audit rows, event rows…
          UPDATE mutations SET response = …
        ]  → on VERSION_CONFLICT / duplicate key: re-read and retry
```

Scenarios this covers:
- **Lost response.** The organiser saves, connectivity drops, they reconnect and retry. The same key returns the original outcome; there is no duplicate and nothing is lost.
- **Simultaneous duplicates.** Exactly one is applied.
- **Concurrent different writes.** They are serialised by the version guard.
- **Stale screen.** `RecordScore` carries `expectedRevision`. If the match changed elsewhere, the save is refused with the current value (`STALE_MATCH`).
- **Re-saving an identical score** with a new key is a harmless no-op.

---

## 4. Tournament lifecycle

```
registration ⇄ pool_draw ─ConfirmPools→ pool_play (rounds 1–7) ─56th result→ standings_review
                                                     ▲                               │ ConfirmStandings
                                                     └──── reinstate (reverts) ──────┤
                                                                                     ▼ (Stage 4)
                                              completed ← grand_final ← finals (SFs, Bronze, Plate)
```

| Stage | Allowed | Blocked |
|---|---|---|
| `registration` | Add, edit and delete teams; settings including the scoring format; generate the draw with 16 teams | Fixtures and scores |
| `pool_draw` | Regenerate; discard back to registration; edit teams; confirm | Scores |
| `pool_play` | Start round, start match early, move match, court status, record or correct scores, withdraw or reinstate, resolve ties, team name changes, confirmed spelling fixes | Membership changes, redraw, scoring format |
| `standings_review` | Corrections, ties, withdrawals, confirm standings | Rounds |
| `finals` / `grand_final` / `completed` | Stage 4 | — |
| archived | Read only | Every command (`ARCHIVED`) |

**Standings confirmation.** It stores a fingerprint of every pool result, withdrawal and tie resolution. Later changes are handled like this:
- A change that leaves the order identical keeps the standings confirmed. The confirmation is refreshed automatically and logged.
- A change that alters the order or creates a new tie needs `confirmImpact`. The response explains the impact first, showing before and after positions and qualifiers. Confirming clears the standings confirmation.

Stage 4 will extend the same mechanism to void and rebuild affected bracket matches, which are never deleted.

---

## 5. Database

The schema is in **[`migrations/0001_initial.sql`](../migrations/0001_initial.sql)**; that file is authoritative.

**Tables:**

| Table | Holds |
|---|---|
| `tournaments` | Settings, stage, version, archive flag |
| `teams` | Number, name, pool, pool slot, withdrawal |
| `players` | Player names per team |
| `matches` | All competitions; result type `played` / `forfeit` |
| `courts` | Manual status |
| `plate_entries` | Plate participation |
| `tiebreak_resolutions` | Organiser tie decisions |
| `result_audit` | Score history (append-only) |
| `event_log` | Structural history (append-only) |
| `mutations` | Idempotency keys and the concurrency guard |

**Guarantees enforced by the database itself**, independently of the engine:
- At most one active live tournament and one active demo tournament.
- Duplicate players are impossible: unique `(tournament, name_key)`.
- No duplicate pool fixture, in either order: a unique expression index.
- No two in-progress matches on one court: a partial unique index.
- No team in two in-progress matches: triggers.
- Scores are integers from 0 to 15, never tied, and the winner must match the scores. Completed ⇔ a full result is present.
- Score history is append-only: triggers block `UPDATE` and `DELETE`.
- Every write batch is guarded by the version trigger and is atomic.

**Backups and recovery:**
- D1 Time Travel gives point-in-time restore (paid account: 30 days).
- Archive-not-delete reset.
- JSON export and a tested restore procedure come in Stage 5/6.

---

## 6. Key algorithms

| Topic | Approach |
|---|---|
| **Draw** | Fisher–Yates over the 16 team ids with `crypto.getRandomValues`. Rejection sampling avoids modulo bias. The first 8 become Pool A, in slot order. |
| **Fixtures** | Circle method with slot 1 fixed. Sides are balanced so each team is listed first 3–4 times. |
| **Courts** | Depth-first search over the 24 court permutations per round, with the constraint ≤ 2 games per team per court. |
| **Rounds** | `StartNextRound` starts every scheduled match in the next round whose court is available and whose teams are free. Any match that can't start is reported as "waiting" with the reason. |
| **Ranking** | Wins → point differential → points for → head-to-head (exactly two tied, and they have played) → organiser resolution. |

More on ranking:
- An unresolved tie is shown as a shared position, e.g. "T3", and is never split arbitrarily.
- Withdrawn teams rank below all active teams.
- A team "qualifies" only when it is definitely in the top two *eligible* teams.
- A stored tie resolution is keyed by the tied teams *and their stats*, so it stops applying automatically if a correction changes the tie.

---

## 7. Security

- **Access JWT verification on every admin request.**
  - The token comes from the `Cf-Access-Jwt-Assertion` header.
  - Checks: RS256 signature against the team JWKS, issuer, audience, expiry (30 s tolerance), and that the email is on `ADMIN_EMAILS` (case-insensitive).
- **Fail closed.** If the Access configuration is missing or malformed, the response is 503, never open.
- **Local dev login.** Only when `ENVIRONMENT === "development"`, `DEV_ADMIN_EMAIL` is set **and** the host is localhost. Production sets `ENVIRONMENT=production`.
- **Write hygiene.**
  - JSON content type required.
  - Same-origin check on `Origin`.
  - 16 KB body limit.
  - Strict per-command field allow-list. Unknown fields are rejected.
- **Public routes are GET/HEAD only.** They expose only the active live tournament, and never demo data, name keys, audit trails, actor emails or settings internals.
- **Headers.** CSP, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, HSTS, `Permissions-Policy` and COOP/CORP on the API. A `_headers` file covers static assets.
- **No secrets in the repo.** Production `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ADMIN_EMAILS` will be set as Worker vars or secrets in Stage 7.
- **Stage 7 checks.**
  - The `workers.dev` URL and any preview hostnames must not bypass Access: disable `workers.dev` or protect it.
  - Every admin endpoint independently enforces auth. This is already covered by tests.

---

## 8. Decision log

| # | Decision | Reason |
|---|---|---|
| D1 | Worker + D1 + React SPA, not Next.js | No SSR needed; simpler, faster, fewer moving parts (approved) |
| D2 | Hand-written router instead of Hono | Seven routes; one fewer dependency; easier to audit |
| D3 | Plain Vite build served as Worker static assets; Vite proxies `/api` in dev | The Cloudflare Vite plugin's new major version needs a separate config format; plain Vite + Wrangler is simpler |
| D4 | Diff-based persistence of engine state, rather than hand-written per-command SQL | One generic, well-tested write path; the engine stays pure |
| D5 | Global tournament version as the concurrency guard, plus per-match `revision` for stale screens | Simple and correct for one organiser; retries make concurrent saves transparent |
| D6 | Withdrawn teams ranked below all active teams | Positions of eligible teams stay contiguous for qualification and Plate seeding |
| D7 | Pool play → standings review happens automatically on the 56th result | Saves a tap; corrections remain possible |
| D8 | Order-preserving corrections keep standings confirmed (auto re-confirmed and logged) | Avoids needless re-confirmation; any order change still requires explicit confirmation |
| D9 | `grand_final` is a dedicated stage in the schema now | Confirmed requirement; avoids a later migration |
| D10 | Player-name edits after play starts need `confirmLockedEdit` and are logged | Prevents accidental membership changes while allowing typo fixes |
| D11 | Scores outside 0–15 are rejected by the database too | The cap of 15 makes this a hard invariant |
| D12 | `@cloudflare/vitest-plugin`, the renamed pool-workers package, runs API tests in the real Workers runtime with real local D1 | Tests exercise real SQL, constraints and batch atomicity |

---

## 9. Testing

`npm test` runs both projects.

| Suite | What it proves |
|---|---|
| `tests/engine/scoring` | Both scoring modes, exhaustively for every score from 0–20 against the rule definition; negative, decimal, non-numeric and tied scores |
| `tests/engine/teams` | 16-team limit, duplicate detection (case, accents, spacing), incomplete teams, number reuse, edits locked after start |
| `tests/engine/draw` | 8/8 split with no missing or duplicate teams (2,000 draws); unbiased pool membership and pairings (20,000 draws); chi-square permutation test; modulo-bias rejection; regeneration locks |
| `tests/engine/fixtures` | 500 random draws: 56 unique fixtures, 7 rounds × 8, each team once per round, 7 games, all opponents, default courts, ≤ 2 per court, all 4 courts used |
| `tests/engine/standings` | W/L/PF/PA/diff, each tiebreak step, unplayed head-to-head, three-way ties, manual resolution and its automatic invalidation, recalculation after correction |
| `tests/engine/lifecycle` | Stage restrictions, scoring lock, archive, purity, round gating, early-start override, court conflicts, swaps, unavailable courts, score entry, corrections, stale screens, win-by-two, withdrawals and forfeits, reinstatement, standings confirmation and correction impact |
| `tests/engine/simulation` | 12 seeded full pool phases (both scoring modes, corrections, withdrawals) with invariants checked after every command |
| `tests/engine/boundaries` | The engine has no I/O or framework imports |
| `tests/api/auth` | Every admin route without a token, wrong key, audience, issuer, expired token, non-organiser, fail-closed configuration, dev bypass scope, CSRF and content type, public read-only, security headers |
| `tests/api/persistence` | Persistence after reload; **save → connection lost → retry**; save never arrived → retry; identical resubmission; key reuse; 5 simultaneous duplicates; 8 concurrent saves; stale correction; invalid scores; malformed payloads; atomic rollback on conflict; DB constraints against direct writes; full pool phase through API + D1; demo isolation; ETag/304; public page toggle |

Planned for later stages: Playwright mobile end-to-end, network interruption in the browser, performance, all Plate sizes, finals, and the restore procedure.

---

## 10. Open items / known limitations

1. **The organiser UI does not exist yet** (Stage 3). The web app is a placeholder that checks API health.
2. **Pool corrections during the finals stages** are refused for now. Stage 4 adds impact handling for brackets.
3. **The public snapshot is basic.** Stage 5 adds caching, polling behaviour and the portal itself.
4. **Export and restore are not built yet** (Stage 5/6). D1 Time Travel is the safety net in the meantime.
5. **Retry limit under contention.** The write guard serialises all writes in a tournament. Under extreme contention, say dozens of simultaneous writers, a request can exhaust its 12 retries and return `409 CONFLICT`, with nothing applied, safe to retry. This is not expected with one organiser.
6. **Grand Final stage.** `grand_final` exists in the schema; its behaviour (pausing other courts) is defined in Stage 4.
