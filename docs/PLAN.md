# The Wildcard Cup — Stage 1: Planning & Architecture

Status: **draft for organiser review**. No application code has been written yet.

---

## 1. Repository inspection

- `kainosss/wildcardcup` was empty at the start of Stage 1: no commits, no branches, no files.
- There is no existing code, configuration or infrastructure to keep or migrate. Everything below is new.
- Toolchain available for development: Node 22, npm 10.

---

## 2. Requirements review — summary of what must be true

| Area | Fixed facts |
|---|---|
| Format | 16 teams × 2 players, 2 pools of 8, single round robin, 7 rounds × 8 matches = 56 pool matches |
| Finals | SF1 = A1 v B2 (Court 1), SF2 = B1 v A2 (Court 2), Grand Final (Court 1), Bronze (Court 2) → 60 main matches |
| Plate | Optional single elimination for 0–12 of the teams placed 3rd–8th; byes to top seeds |
| Scoring | Games to 11; `first_to_11` (default) or `win_by_2`; no ties |
| Ranking | Wins → point diff → points for → H2H (exactly two tied) → manual organiser resolution |
| Courts | 8; pool play A = 1–4, B = 5–8; statuses Available / Championship / Plate / Social / Unavailable |
| Operator | One organiser on one phone, also playing. Every tap matters. |
| Public | Read-only, no login, auto-updating, searchable |

Requirements I am treating as **hard invariants**, enforced by both the engine and the database where possible:

1. A confirmed result is never lost and never changed silently. Every change is audited.
2. No team appears in two in-progress matches at once. No court holds two in-progress matches at once.
3. A consequential tie is never resolved arbitrarily.
4. Demo data can never appear in the live tournament or on the public page.
5. Nobody except the authenticated organiser can write anything.

---

## 3. Architecture recommendation

### 3.1 Recommendation: one Cloudflare Worker + D1 + a Vite/React SPA (not Next.js)

```
                 ┌──────────────────────── Cloudflare ────────────────────────┐
 Organiser phone │  Cloudflare Access  (protects /admin* and /api/admin/*)     │
 ───────────────►│        │                                                    │
                 │        ▼                                                    │
 Public phones   │  ┌──────────── Worker (TypeScript, Hono router) ─────────┐  │
 ───────────────►│  │ static assets (SPA, PWA shell)  — free, not metered   │  │
                 │  │ /api/public/*   read-only snapshot, ETag/304          │  │
                 │  │ /api/admin/*    verifies Access JWT → commands        │  │
                 │  │        │                                              │  │
                 │  │        ▼                                              │  │
                 │  │  engine/ (pure TS, no I/O)  ◄── also bundled into SPA  │  │
                 │  │        │                                              │  │
                 │  │  repo/  (D1 queries, guarded atomic batches)          │  │
                 │  └────────┼──────────────────────────────────────────────┘  │
                 │           ▼                                                 │
                 │      D1 (SQLite)  — Time Travel point-in-time recovery      │
                 └─────────────────────────────────────────────────────────────┘
```

**Why not Next.js.** Next.js on Workers needs the OpenNext adapter, which adds build complexity, Node-compatibility surface and slower cold starts. In return it offers server rendering, which this app doesn't need:
- The organiser UI sits behind Access and is fully interactive.
- The public page is one small, frequently refreshed view.

A single Worker that serves a static SPA and a JSON API is simpler, cheaper, faster and easier to test. It stays inside the stack you already know: TypeScript, Workers, D1, Access and GitHub.

**Dependencies (deliberately few)**

| Purpose | Choice | Notes |
|---|---|---|
| Server routing | `hono` | Tiny, zero dependencies, built for Workers |
| UI | `react`, `react-dom`, `react-router` | Familiar to you |
| Build | `vite`, `@cloudflare/vite-plugin`, `wrangler` | |
| JWT verification | `jose` | Verifies the Cloudflare Access JWT with WebCrypto |
| Tests | `vitest`, `@cloudflare/vitest-pool-workers` (real D1 via Miniflare), `@playwright/test` (mobile end-to-end) | |
| Styling | Plain CSS with custom-property design tokens | No Tailwind or UI kit, so the look is our own |
| Excluded | State libraries, ORMs, UI component kits, analytics, external services | |

### 3.2 Layering (the engine is independently testable)

```
src/
  engine/      pure TypeScript. No fetch, no D1, no DOM. Deterministic given an injected RNG.
    types.ts           Tournament, Team, Match, Court, Stage …
    teams.ts           validation, duplicate-player detection, name normalisation
    draw.ts            unbiased Fisher–Yates with crypto RNG + rejection sampling
    roundRobin.ts      circle method, 8 teams → 7 rounds × 4 matches
    courts.ts          balanced court rotation, conflict checks, occupancy
    scoring.ts         score validation for both scoring modes, winner detection
    standings.ts       derived standings + tiebreak cascade + manual resolution
    championship.ts    qualification, SF/GF/Bronze, progression, placements
    plate.ts           0–12 entrants, byes, seeding, same-pool avoidance, progression
    lifecycle.ts       stage machine, allowed commands per stage
    commands.ts        apply(state, command) → { ok, changes, events } | { error }
    impact.ts          "what would this correction change downstream?"
    stats.ts           final results and statistics
  server/      Worker: routing, auth, validation, repo (D1), snapshot cache
  web/         React SPA: admin app + public app (code-split; public bundle has no admin code)
migrations/    D1 SQL migrations
tests/         engine unit tests, API + D1 integration tests, Playwright e2e
```

**Command pattern.** Every organiser action is a typed command, such as `RecordScore`, `StartNextRound` or `ConfirmStandings`. The flow is:

1. The server loads state.
2. `engine.apply()` validates the command and returns a precise change set.
3. The repo writes that change set in **one atomic D1 batch**.
4. The server returns the new state.

The SPA ships the same engine so it can give instant feedback, such as validating a score, showing the winner, or previewing the effect of a correction. The **server is always authoritative**.

A full simulated tournament can therefore run three ways:
- purely in memory, with engine tests in milliseconds;
- through the real API against a real local D1, with integration tests;
- through the browser on a phone-sized viewport, with Playwright.

### 3.3 Automatic public updates and cost

Public pages poll `GET /api/public/snapshot`:
- every 15 s while the tab is visible;
- paused when it is hidden;
- with backoff after errors.

Each tournament row carries a `version` that every write increments. Polls send `If-None-Match: <version>`. The Worker reads **one row**, and if nothing has changed it returns `304`. When the version has changed, the full snapshot is built once and stored in the Workers Cache API under that version.

No WebSockets or Durable Objects are needed. A 15-second delay is fine for a social event.

**Cost check (important).** The Workers free plan allows 100,000 requests per day. If the account goes over that, *all* Worker requests fail, including the organiser's.

Example: 60 phones polling every 15 s for 8 hours, all visible the whole time, would make about 115,000 requests. Pausing polls on hidden tabs brings the realistic figure well under the limit, but the margin is not huge.

> **Recommendation:** run on the free plan, and switch on Workers Paid ($5) for the month of the event. This removes any chance that spectator traffic locks you out on competition day. D1 stays inside its free tier because of the one-row version checks.

### 3.4 Progressive Web App

- Manifest and icons, so the app can be installed to the home screen.
- A minimal service worker that caches **only the hashed static app shell**. It never caches `/api/*`, which always goes to the network. That avoids stale-data risk while still loading fast on poor signal.

---

## 4. Database schema (D1 / SQLite) — draft

Design principles:
- **Store facts, derive everything else.** Standings, bracket positions, court occupancy and statistics are computed by the engine from stored facts. There are no running counters.
- **Every table is scoped by `tournament_id`.** That gives annual events and demo isolation for free.
- **No separate `pools` or `rounds` tables.** The format is fixed at 2 pools and 7 rounds, so pool and round are columns. Fewer tables means fewer ways for data to disagree.

```sql
CREATE TABLE tournaments (
  id                  TEXT PRIMARY KEY,                 -- ULID
  kind                TEXT NOT NULL CHECK (kind IN ('live','demo')),
  name                TEXT NOT NULL DEFAULT 'The Wildcard Cup',
  event_date          TEXT,                             -- YYYY-MM-DD
  stage               TEXT NOT NULL CHECK (stage IN
                        ('registration','pool_draw','pool_play','standings_review',
                         'finals','completed')),
  scoring_mode        TEXT NOT NULL DEFAULT 'first_to_11'
                        CHECK (scoring_mode IN ('first_to_11','win_by_2')),
  current_round       INTEGER CHECK (current_round BETWEEN 1 AND 7),
  standings_confirmed_hash TEXT,                        -- hash of results at confirmation
  public_visible      INTEGER NOT NULL DEFAULT 1,
  plate_enabled       INTEGER NOT NULL DEFAULT 1,
  version             INTEGER NOT NULL DEFAULT 0,       -- bumped by every write
  created_at          TEXT NOT NULL,
  archived_at         TEXT                              -- "reset" archives; it never deletes
);
-- At most one active live tournament, and at most one active demo:
CREATE UNIQUE INDEX one_active_per_kind ON tournaments(kind) WHERE archived_at IS NULL;

CREATE TABLE teams (
  id             TEXT PRIMARY KEY,
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  number         INTEGER NOT NULL CHECK (number BETWEEN 1 AND 16),  -- visible team ID
  name           TEXT,                                               -- optional
  pool           TEXT CHECK (pool IN ('A','B')),                     -- set by the draw
  pool_slot      INTEGER CHECK (pool_slot BETWEEN 1 AND 8),          -- order used by the round robin
  UNIQUE (tournament_id, number),
  UNIQUE (tournament_id, pool, pool_slot)
);

CREATE TABLE players (
  id             TEXT PRIMARY KEY,
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  team_id        TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  slot           INTEGER NOT NULL CHECK (slot IN (1,2)),
  display_name   TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 40),
  name_key       TEXT NOT NULL,          -- lower-cased, whitespace-collapsed, accents folded
  UNIQUE (team_id, slot),
  UNIQUE (tournament_id, name_key)       -- the DB itself rejects duplicate players
);

CREATE TABLE matches (
  id             TEXT PRIMARY KEY,
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  competition    TEXT NOT NULL CHECK (competition IN ('pool','championship','plate')),
  slot           TEXT NOT NULL,          -- 'A-R3-2', 'SF1', 'GF', 'BRONZE', 'P-R1-3' …
  pool           TEXT CHECK (pool IN ('A','B')),
  round          INTEGER,                -- pool round 1–7, or knockout round number
  team_a_id      TEXT REFERENCES teams(id),   -- NULL = not yet decided (TBD)
  team_b_id      TEXT REFERENCES teams(id),
  source_a       TEXT,                   -- e.g. 'pool:A:1', 'winner:SF1', 'seed:5'
  source_b       TEXT,
  court          INTEGER CHECK (court BETWEEN 1 AND 8),
  status         TEXT NOT NULL CHECK (status IN
                   ('scheduled','in_progress','completed','void')),
  score_a        INTEGER CHECK (score_a IS NULL OR (typeof(score_a)='integer' AND score_a >= 0)),
  score_b        INTEGER CHECK (score_b IS NULL OR (typeof(score_b)='integer' AND score_b >= 0)),
  winner_team_id TEXT REFERENCES teams(id),
  revision       INTEGER NOT NULL DEFAULT 0,   -- bumped on every score change
  updated_at     TEXT NOT NULL,
  UNIQUE (tournament_id, slot),
  CHECK (team_a_id IS NULL OR team_b_id IS NULL OR team_a_id <> team_b_id),
  CHECK (score_a IS NULL OR score_a <> score_b),
  CHECK ((status = 'completed') = (score_a IS NOT NULL AND score_b IS NOT NULL
                                   AND winner_team_id IS NOT NULL))
);
-- No duplicate pool fixtures, in either order:
CREATE UNIQUE INDEX uniq_pool_pair ON matches
  (tournament_id, min(team_a_id, team_b_id), max(team_a_id, team_b_id))
  WHERE competition = 'pool';
-- No two in-progress matches on the same court:
CREATE UNIQUE INDEX uniq_active_court ON matches (tournament_id, court)
  WHERE status = 'in_progress';

CREATE TABLE courts (
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  number         INTEGER NOT NULL CHECK (number BETWEEN 1 AND 8),
  manual_status  TEXT NOT NULL DEFAULT 'available'
                   CHECK (manual_status IN ('available','social','unavailable')),
  note           TEXT,
  PRIMARY KEY (tournament_id, number)
);
-- The displayed status is derived: an in_progress match on the court gives
-- Championship or Plate; otherwise manual_status is shown.

CREATE TABLE plate_entries (
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  team_id        TEXT NOT NULL REFERENCES teams(id),
  choice         TEXT NOT NULL CHECK (choice IN ('entered','social','withdrawn')),
  PRIMARY KEY (tournament_id, team_id)
);

CREATE TABLE tiebreak_resolutions (
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  context        TEXT NOT NULL,          -- 'pool:A', 'pool:B', 'plate-seeding'
  group_key      TEXT NOT NULL,          -- hash of the tied team IDs + their stats
  ordered_team_ids TEXT NOT NULL,        -- JSON array chosen by the organiser
  created_at     TEXT NOT NULL,
  PRIMARY KEY (tournament_id, context, group_key)
);
-- Because group_key includes the stats, a later score correction that changes
-- the tie automatically makes the old resolution inapplicable. No stale answers.

CREATE TABLE result_audit (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  match_id       TEXT NOT NULL REFERENCES matches(id),
  action         TEXT NOT NULL CHECK (action IN ('entered','corrected','voided','rebuilt')),
  old_a INTEGER, old_b INTEGER, new_a INTEGER, new_b INTEGER,
  reason         TEXT,
  actor          TEXT NOT NULL,          -- organiser identity from Access
  created_at     TEXT NOT NULL
);

CREATE TABLE event_log (                -- structural actions: draw confirmed, round started, reset …
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id  TEXT NOT NULL REFERENCES tournaments(id),
  type           TEXT NOT NULL,
  payload        TEXT NOT NULL,          -- JSON
  actor          TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE TABLE mutations (                 -- idempotency + optimistic concurrency guard
  idempotency_key TEXT PRIMARY KEY,
  tournament_id   TEXT NOT NULL REFERENCES tournaments(id),
  expected_version INTEGER NOT NULL,
  response        TEXT,                  -- stored result, replayed on a duplicate submission
  created_at      TEXT NOT NULL
);
CREATE TRIGGER mutation_version_guard BEFORE INSERT ON mutations
BEGIN
  SELECT RAISE(ABORT, 'VERSION_CONFLICT')
  WHERE (SELECT version FROM tournaments WHERE id = NEW.tournament_id) <> NEW.expected_version;
END;
```

### 4.1 Atomic, idempotent, concurrency-safe writes

D1 has no interactive transactions, but `db.batch([...])` runs as **a single transaction**: if any statement fails, the whole batch rolls back. Every write therefore has this shape:

```
batch [
  INSERT INTO mutations (idempotency_key, tournament_id, expected_version)   ← trigger aborts if stale
  UPDATE tournaments SET version = version + 1 …
  … the engine's change set (match updates, audit rows, event_log row) …
  UPDATE mutations SET response = … WHERE idempotency_key = …
]
```

- **Duplicate submission** (double tap, or a retry after the response was lost): the client reuses the same idempotency key. The primary key rejects the second insert. The server sees the key already exists and returns the **stored original response**. The write is never applied twice.
- **Interrupted request**: either the whole batch committed or none of it did. A retry with the same key resolves to exactly one outcome.
- **Concurrent requests** (two tabs, or two devices): `expected_version` is the version the *server* read while validating. If another write landed in between, the trigger aborts the batch. The server then reloads, re-validates and retries automatically, up to 3 times.
- **Stale intent from the client**: when you correct a score, the request carries the match `revision` you saw. If someone changed that match in the meantime, you are shown the new value and asked to confirm. Nothing is overwritten blind.
- A save is shown as successful **only after the batch has committed** and the server has replied.

The trigger-based guard and batch rollback will be proven with integration tests against real local D1 at the start of Stage 2, before anything depends on them.

### 4.2 Backups and recovery

- **D1 Time Travel**: point-in-time restore to any minute within the retention window (7 days on free, 30 days on paid). This protects against the worst case.
- **Reset never deletes.** It archives the tournament (`archived_at`) and starts a fresh one. An accidental reset can be undone from More → Settings → Archived tournaments.
- **Export** of the full tournament as JSON (lossless) plus results as CSV. A **"Restore from JSON export"** command (guarded, admin only) is planned for Stage 5.

---

## 5. Tournament lifecycle

```
registration ──(16 valid teams)──► pool_draw ──(Confirm pools)──► pool_play (rounds 1–7)
      ▲                              │  ▲                                   │
      └──(Back to teams; no fixtures)┘  └─(Regenerate: unlimited, pre-confirm)
                                                                             │ all 56 completed
                                                                             ▼
   completed ◄──(GF + Bronze done; Plate done or skipped)── finals ◄──(Confirm standings)── standings_review
```

| Stage | What the organiser sees first | Allowed | Blocked |
|---|---|---|---|
| `registration` | "12/16 teams" + quick-add form | Add, edit and delete teams; settings | Draw (until 16/16 valid) |
| `pool_draw` | Pools A and B; **Regenerate** / **Confirm pools** | Regenerate, back to registration | Scoring |
| `pool_play` | Live dashboard: Round *n* of 7, 8 court cards | Scores, corrections, next round, court moves, player name typo fixes | Team membership changes, redraw |
| `standings_review` | Final tables, tie resolution prompts, **Confirm standings** | Corrections (these clear the confirmation) | Finals until confirmed |
| `finals` | SF/GF/Bronze + Plate + court board | Scores, corrections with impact preview, plate entry, social courts | Pool redraw, team changes |
| `completed` | Podium + results page | Corrections (with impact preview), export | — |

Rules:
- `setup` from your list is folded into `registration`. Settings are editable there, so it doesn't need its own screen.
- `scoring_mode` locks once the first score is recorded.
- During `pool_play`, a player-name typo fix is allowed, but moving a player between teams is not.
- The Plate can be generated and played during `finals` alongside the championship. The tournament is `completed` when the GF and Bronze are done and the Plate is finished, skipped or never entered.

---

## 6. Key algorithms

**Pool draw.** Fisher–Yates over the 16 team IDs, using `crypto.getRandomValues` with rejection sampling so there is no modulo bias. The first 8 go to Pool A and the rest to Pool B, and the shuffled order becomes `pool_slot`.

Tests:
- structural tests over 10,000 draws;
- a chi-square check that every team lands in Pool A about 50% of the time and that every pair of teams shares a pool about 7/15 of the time.

**Round robin.** The standard circle (Berger) method: fix slot 1 and rotate slots 2–8. This gives 7 rounds × 4 matches per pool. The tests prove every invariant you listed. Home and away sides are alternated so each team is "Team A" about half the time.

**Court rotation.** Pool A uses courts 1–4 and Pool B uses 5–8. Within each round, the 4 matches are assigned to the 4 courts by a small deterministic backtracking search. The target is that no team plays on the same court more than twice in 7 games, which gives a 2/2/2/1 spread. The search space is tiny, so this is instant.

**Rounds.** Starting round *n* sets its 8 matches to `in_progress` in one atomic write. **Start next round** is enabled when all 8 results for round *n* are recorded.

*Override:* any individual match in round *n + 1* can be started early if both teams are free and its court is free. For example, if court 3 finishes early while court 6 is still playing, the next court 3 match can start, provided neither team is still on court. The engine refuses any start that would double-book a team or a court.

**Score validation**

| Mode | Valid when |
|---|---|
| `first_to_11` | Winner scores exactly 11 and the loser scores 0–10 |
| `win_by_2` | Winner scores 11 and the loser scores ≤ 9, **or** the winner scores more than 11 and won by exactly 2 |

All scores must be non-negative integers, ties are rejected, and the winner is derived automatically.

**Standings.** Rebuilt from completed pool matches on every read. Order:
1. wins
2. point differential
3. points for
4. head-to-head, only when *exactly two* teams are still tied and they have played each other
5. manual resolution

Display:
- *Provisional* (pool play): unresolved ties are shown as shared positions, e.g. "T3", never arbitrarily split.
- *Final* (standings review): every remaining tie must be resolved by you, using a drag-to-order sheet, before **Confirm standings** is enabled.
- The confirmation stores a hash of the results. If any pool result changes later, the hash no longer matches and the standings revert to "needs re-confirmation".

**Championship.** Generated when the standings are confirmed:
- SF1 = A1 v B2 on court 1; SF2 = B1 v A2 on court 2.
- Both SFs start immediately.
- GF and Bronze slots are filled automatically from SF results and start on courts 1 and 2 when those courts are free.
- Final placements come from GF and Bronze.

**Plate (0–12 entrants, N).**
- Bracket size P = next power of two ≥ N; byes = P − N, given to the top seeds.
- N = 12 → 16-draw with 4 byes, which matches your example.
- N = 2 → a single final.
- N = 0 → no Plate.
- N = 1 → see open question 3.

Seeding by finishing tier:
1. both 3rd-placed teams, then both 4th-placed, and so on
2. within a tier: wins, then point differential, then points for, then manual resolution

Standard bracket placement (1 v P, 2 v P−1 …) keeps the bracket valid. To avoid same-pool opening matches, the engine is only allowed to swap seeds **within the same finishing tier**. That keeps the seeding honest while removing most same-pool rematches. Tests cover all N from 0 to 12.

Plate matches start automatically on the lowest free court from 3–8 when both teams are known. Otherwise they show as "Waiting for court". You can move any match to another free court.

**Corrections with downstream impact.** Before saving any correction, the engine computes an impact report, for example:

> "Pool A 2nd changes from Team 7 to Team 3. SF2 (completed 11–8) will be voided and replayed with Team 3. Grand Final (not started) will be reset."

- If no downstream match is affected, the correction saves immediately.
- If one is affected, you must confirm. The affected matches are marked `void` with audit rows, never deleted, and the slots are rebuilt.
- Plate results never affect championship qualification or pool standings. The two brackets are separate competitions.

---

## 7. Edge cases catalogue (all to be covered by tests)

**Registration**
- Same name with different case, spacing or accents → treated as a duplicate.
- The same person entered twice in one team.
- An empty or whitespace-only name.
- Deleting team 5 of 16: team numbers stay stable, and the next new team takes the lowest free number.

**Draw**
- Generate tapped twice quickly → idempotent.
- Regenerate after confirmation → refused by the stage machine, not just hidden in the UI.

**Scores**
- 11–11, 12–10 in first-to-11 mode, 11–10 in win-by-2 mode, −1, 7.5, "abc", 0–11.
- A score entered on the wrong match → correct it, and it is audited.
- A correction while that match's next-round fixture is already in play: pool play has no downstream bracket, so standings are simply recomputed.

**Network**
- Response lost after commit → the retry returns the original result.
- Phone locked mid-save → the pending entry is kept locally and offered again when the app returns.
- Two devices logged in at once.
- A tab left open for hours → the app refetches state on `visibilitychange` and on every save.

**Ties**
- Two-way tie that head-to-head resolves.
- Three-way tie that cannot be resolved (head-to-head never applies to three teams).
- Head-to-head not yet played during provisional standings → shown as a shared position.
- A manual resolution that becomes invalid after a correction.

**Courts**
- A court becomes unavailable mid-round → move the match to a free court, checked for conflicts.
- Social play set on a court that has a scheduled match.

**Finals**
- A correction to a semi-final after the Grand Final has been scored.
- A pool correction after the finals have been generated.

**Plate**
- 0, 1, 2, 3 and 12 entrants.
- Every eligible team from one pool.
- A team withdraws after the Plate is generated (see open question 2).

**Auth**
- Access session expires mid-event → set the Access session duration to 24 h. The app detects a 401 or a redirect and keeps unsaved input.

**Demo**
- The public page must never show demo data, even if demo is the only tournament.

---

## 8. Security approach

- **Cloudflare Access** (Zero Trust free tier, up to 50 users) protects `/admin*` and `/api/admin/*` with a one-time PIN to your email, or Google login. Public paths are not covered by Access, so they stay open.
- **Defence in depth.** The Worker itself verifies the `Cf-Access-Jwt-Assertion` JWT on every `/api/admin/*` request:
  - signature, using the team's JWKS;
  - `aud`;
  - expiry;
  - that the email is on an allow-list in a Worker secret.

  A misconfigured Access policy therefore cannot open up writes.
- **Public API is read-only by construction.** It is a separate router that exposes only `GET` handlers and contains no write code paths. It only ever resolves the active `kind='live'` tournament. Tests assert that every non-GET request to a public path returns 405, and that admin routes return 401 without a valid JWT.
- **Input validation.** All command payloads are validated server-side with hand-written schema guards that the engine re-checks. D1 constraints provide a third line of defence.
- **Headers.** A strict CSP (`default-src 'self'`, no inline scripts), `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, HSTS, and `X-Content-Type-Options`.
- **Secrets.** Only the Access team domain, AUD and admin email list exist as Worker secrets or vars. Nothing goes in the repo; `.dev.vars` is git-ignored. Code splitting keeps admin code and strings out of the public bundle.
- **Destructive actions** (reset, regenerate pools, rebuild bracket):
  - you type a confirmation, e.g. the tournament name for a reset;
  - a stage guard is checked server-side;
  - resets archive rather than delete.
- **Personal data minimisation.** Player display names only. No emails, phones or accounts for participants. The public page can be hidden in settings.

---

## 9. UX approach for competition day (detail for Stage 3)

- **Live tab = the dashboard.**
  - A sticky header shows the stage, "Round 3 of 7" and "5/8 scored".
  - Below it, 8 court cards. Cards with outstanding results sort first. The order is stable within a round, so cards don't jump around under your thumb.
- **Score entry is a bottom sheet** within thumb reach. Two large score fields use `inputmode="numeric"`, with 0–11 quick-pick chips under each team.
  - Tapping **11** for one side focuses the other side.
  - The winner is highlighted live, and invalid combinations explain themselves.
  - **Save** shows "Saving…" until the server confirms, then "Saved ✓".
  - On failure, the values stay in the sheet with a **Retry** button.
  - Typical entry: open sheet, tap 11, tap 7, Save = **4 taps**.
- **Start next round** is a full-width button that appears only when it is valid.
- **Visual language.**
  - High-contrast palette that works in sunlight: near-black on off-white, with a single bold accent colour.
  - Condensed athletic display type for court numbers and scores.
  - Status shown by colour *and* label/icon, never colour alone.
  - No gradients, and only minimal motion.
- **Bottom navigation:** Live · Teams · Pools · Finals · More.

---

## 10. Implementation plan

| Stage | Deliverable | Done when |
|---|---|---|
| **1 Planning** | This document | You approve, or amend the open questions |
| **2 Foundation & engine** | Repo scaffold, Worker + D1 migrations, Access JWT middleware, the full `engine/` (teams, draw, round robin, courts, scoring, standings, lifecycle, commands), the repo layer with guarded batches, a minimal admin API | Engine unit tests + D1 integration tests green; an in-memory simulated full pool phase passes |
| **3 Mobile organiser UI** | Design system, navigation, Teams, Pool draw, Live dashboard, court cards, score sheet, round progression, standings | Playwright on an iPhone-sized viewport runs registration → round 7 |
| **4 Finals & Plate** | Championship + Plate engine and UI, court management, social play, correction impact flow | All Plate sizes 0–12 tested; e2e through to the podium |
| **5 Public, demo, export, results** *(proposed; your message was cut off here)* | Public page + search + polling, demo mode, results and statistics page, CSV/JSON export and restore, PWA | Isolation tests; full simulated tournament e2e |
| **6 Hardening & deploy** *(proposed)* | Security headers review, Access setup guide, a deploy runbook, a competition-day checklist, a rehearsal in demo mode | You have run a full demo tournament on your phone |

Each stage ends with green tests, a pushed branch, and a short report to you before the next stage begins.

---

## 11. Open questions for the organiser

1. **Win-by-two cap.** In win-by-two mode, should there be a hard cap (for example 15–14 wins), or no cap?
2. **Withdrawal or injury mid-pool.** If a team can't finish pool play, should their remaining matches be recorded as forfeits (proposal: 11–0, shown as "W/O" and counted in standings)? Or should this be handled ad hoc?
3. **Plate with exactly one entrant.** Declare them Plate winner, or don't run the Plate?
4. **Domain.** Do you have a domain on Cloudflare to use, for example `cup.yourdomain.com`? Path-based Access policies work best on a custom domain. A `workers.dev` address works, but it's less tidy.
5. **Organiser login.** Email one-time PIN (no setup) or Google login?
6. **Grand Final and Bronze timing.** Played simultaneously on courts 1 and 2, as I've assumed, or Bronze first so everyone can watch the Grand Final?
7. **The remainder of your brief.** Your message ended at "Stage 4 — Finals and backdraw … Dynamic back". Please resend everything from Stage 4 onward so I can reconcile stages 4–6 and any later requirements with this plan.
