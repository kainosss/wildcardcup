# The Wildcard Cup — Plan, Requirements & Progress

**Current status:** Stage 4 (Finals & Wildcard Plate) is complete and awaiting organiser review. Stage 5 has not started.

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
| 2 | Foundation, database, auth, engine (teams, draw, fixtures, courts, scoring, standings, withdrawals, corrections), API, tests | ✅ Approved |
| 3 | Mobile organiser UI: navigation, setup, Teams, Pool draw, Live dashboard, court cards, score sheet, drafts, rounds, standings, ties, corrections, courts, More | ✅ Approved |
| 4 | Finals & Wildcard Plate: championship, Bronze → Grand Final stage, plate 0–12 entrants, social play, court overview, safe corrections | ✅ Complete, awaiting review |
| 5 | Public portal: snapshot, search, QR, polling, podium | ⏳ (basic snapshot endpoint exists; results data ready) |
| 6 | Demo mode tooling and full end-to-end / mobile / performance testing | ⏳ (demo isolation exists at data level) |
| 7 | Production deployment. **Requires explicit approval.** | ⏳ |
| — | Export (CSV/JSON), restore procedure, results & statistics page | ⏳ Stages 5–6 (organiser results page done in Stage 4) |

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

### Stage 3 — delivered

- [x] **App shell:** sign-in / loading / error states, tournament creation, bottom navigation (Live · Teams · Pools · Finals · More), Live as the default once pools are confirmed (Teams before).
- [x] **Teams:** setup summary and editing (name, date, scoring); Player 1 → Player 2 → Enter saves and returns to Player 1; automatic numbering; 12/16 progress; live duplicate warnings; edit; delete before confirmation; spelling fixes after confirmation need an explicit tick; withdraw (with reason and forfeit explanation) and undo.
- [x] **Pool draw:** Generate, Redraw, Back to teams, Confirm (dialog explains the lock and the 56 fixtures). Nothing starts until Start Round 1.
- [x] **Live:** Round N of 7, X/8 this round, pool X/56 and a progress bar in a sticky header; All courts / To score filter; 8 court cards (pool, players, status, scores, winner); completed cards muted; Start Round N only when the round is complete; browse previous / upcoming rounds; start an eligible match early; automatic standings-review panel after result 56.
- [x] **Score sheet:** pick winner → tap loser's score → Save (both scoring modes); typed entry with numeric keyboard and Enter-to-advance; invalid scores explained and unsaveable; no confirmation for routine saves; double-tap safe; closes only after the server confirms; toast offers the next court in one tap.
- [x] **Unsaved entries:** drafts in localStorage scoped by tournament and match, with the idempotency key kept across retries and reloads; "Not saved" cards; banner with Retry all; offline banner; lost-response reconciliation; stale-match handling (another device) without silent overwrite.
- [x] **Standings:** Pool A / Pool B tables (#, team, P, W, L, PF, PA, +/−); Q highlight; Provisional / Final; T-positions; withdrawn rows last and struck through; forfeit counts; tie panel to set the order; Confirm final standings (blocked while a qualifying tie is unsettled).
- [x] **Corrections:** shows the saved result, optional reason, impact summary (Now / After) when confirmed standings would change; Score changes log (corrections and forfeits, or everything).
- [x] **Courts (More):** Available / Social / Unavailable per court; move a match (swaps with the match there); start early; every refusal explained.
- [x] **More:** courts, match history (tap to correct), score changes, settings (name, date, scoring lock, public page toggle), status, "coming later" list, separate danger zone (archive requires typing the name).
- [x] **Finals tab:** placeholder showing the semi-final pairing (replaced in Stage 4).
- [x] **Tests:** 36 Playwright tests on a Pixel 7 profile plus 320/360/390/430/tablet/desktop; a 56-match pool phase entered through the UI; unit tests for score options and drafts.

### Stage 4 — delivered

- [x] **Standings → finals:** after result 56 the app moves to standings review on its own. Qualification is blocked while a qualifying tie is unsettled, and withdrawn teams are excluded. One confirmation creates SF1 (A1 v B2, court 1), SF2 (B1 v A2, court 2), the Bronze (court 2) and the Grand Final (court 1). Nothing starts on its own.
- [x] **Championship:** a prominent **Start semi-finals** button (or **Start Semi-final N** when only one can start). The SF winners and losers fill the Grand Final and Bronze automatically. **Start Bronze playoff**, then **Start Grand Final**.
- [x] **Grand Final safeguards:** a checklist shows that the Bronze is complete, that Plate starts are held, and which matches are still in progress (they may finish). An option pauses social courts and restores them afterwards. An explicit override starts the final anyway, and starting a Plate match during the final needs one too.
- [x] **Grand Final stage:** a dedicated `grand_final` stage. The result banner names the champions; results and a podium follow.
- [x] **Finals scoring:** the same score sheet, drafts, idempotency and stale protection as the pools. Still 4 taps per result. The sheet's heading now stays visible on short screens.
- [x] **Wildcard Plate selection:** every non-qualifying, non-withdrawn team is listed with Plate / Social / Left. Select all, Clear, Generate and Skip are available. No team is entered automatically, and fewer than 2 entrants means no Plate. A live summary shows entrants, matches and byes.
- [x] **Plate bracket:**
  - single elimination for 2–12 entrants, with byes to the top seeds;
  - seeding by pool position, wins, difference, points for, then the organiser's order;
  - same-pool opening matches avoided by swapping teams of equal seed level;
  - n − 1 matches; a bye is not a match and adds no stats;
  - 12 entrants gives 4 byes, 4 opening matches, quarter-finals, semi-finals and a final.
- [x] **Courts:** courts 1–2 are for the championship and 3–8 for the Plate and social play. A Plate match that can be played gets a free court automatically but never starts on its own. You can start all ready Plate matches, or one at a time, and you can move a match, mark a court social / unavailable / available, or borrow courts 1–2. Conflicts between teams and courts are rejected by the engine and the database.
- [x] **Live (finals):** one dashboard for 8 courts, with the filters All / To score / Championship / Plate. It has the start banners, a "waiting for a free court" list and the next-court shortcut after a save.
- [x] **Finals tab:** Championship / Plate / Results. The Plate bracket is stacked by round on a phone and shown in columns on desktop.
- [x] **Social play:** a court marked social carries no matches and no scores.
- [x] **Corrections:**
  - pool corrections are allowed during the finals;
  - affected bracket matches are updated and unaffected results kept;
  - anything that replaces a team, discards a played result, restarts a match or rebuilds the Plate needs a plain-language preview and explicit confirmation first;
  - changes are atomic and audited, and stale screens are rejected;
  - if a correction creates a qualifying tie, that competition is frozen until the tie is settled.
- [x] **Knockout withdrawals:** the opponent advances on a walkover, labelled as such and excluded from stats. If both teams have gone, the match is void and no one advances. A team that withdraws during the finals keeps its pool place.
- [x] **Results:** a podium (champion, runner-up, bronze, 4th, Plate winner and runner-up), tournament stats that exclude forfeits, closest matches, finals results and the final pool tables.
- [x] **Completion:** the championship and the Plate complete independently, and the Plate can continue after the Grand Final. The event is complete only when both are, and nothing is archived automatically.
- [x] **Tests:** 191 unit/API tests (47 new for Stage 4) and 49 Playwright tests (13 new), including 6 full finals simulations through the real Worker, D1 and browser. With full participation there are 71 fixtures; from the end of pool play to the podium took 76 organiser taps.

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
| Development | `typescript`, `vite`, `@vitejs/plugin-react`, `wrangler`, `vitest`, `@cloudflare/vitest-plugin`, `@cloudflare/workers-types`, `@types/react*`, `@playwright/test` (pinned to the preinstalled browser) |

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
                                                                                     ▼
                                              completed ⇄ grand_final ⇄ finals (SFs, Bronze, Plate)
```

| Stage | Allowed | Blocked |
|---|---|---|
| `registration` | Add, edit and delete teams; settings including the scoring format; generate the draw with 16 teams | Fixtures and scores |
| `pool_draw` | Regenerate; discard back to registration; edit teams; confirm | Scores |
| `pool_play` | Start round, start match early, move match, court status, record or correct scores, withdraw or reinstate, resolve ties, team name changes, confirmed spelling fixes | Membership changes, redraw, scoring format |
| `standings_review` | Corrections, ties, withdrawals, confirm standings | Rounds |
| `finals` | Start semis / Bronze / Plate matches, scores and corrections (with bracket impact), Plate selection, withdrawals, courts | Pool rounds, Plate on/off setting |
| `grand_final` | Everything in `finals`; other starts need an override | — |
| `completed` | Corrections (with impact preview), results | New starts |
| archived | Read only | Every command (`ARCHIVED`) |

**Standings confirmation.** It stores a fingerprint of every pool result, withdrawal and tie resolution. Later changes are handled like this:
- A change that leaves the order identical keeps the standings confirmed. The confirmation is refreshed automatically and logged.
- A change that alters the order or creates a new tie needs `confirmImpact`. The response explains the impact first, showing before and after positions and qualifiers. Confirming clears the standings confirmation.

During the finals the same mechanism covers brackets. Affected matches are updated in place and are never deleted. A discarded result is voided and audited, and an emptied Plate is voided and rebuilt. The stage moves between `finals`, `grand_final` and `completed` according to the matches, so a correction can reopen a completed event.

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
| D2 | Hand-written router instead of Hono | Seven routes; one fewer dependency; easier to audit (approved) |
| D3 | Plain Vite build served as Worker static assets; Vite proxies `/api` in dev | The Cloudflare Vite plugin's new major version needs a separate config format; plain Vite + Wrangler is simpler (approved) |
| D4 | Diff-based persistence of engine state, rather than hand-written per-command SQL | One generic, well-tested write path; the engine stays pure |
| D5 | Global tournament version as the concurrency guard, plus per-match `revision` for stale screens | Simple and correct for one organiser; retries make concurrent saves transparent |
| D6 | Withdrawn teams ranked below all active teams | Positions of eligible teams stay contiguous for qualification and Plate seeding (approved) |
| D7 | Pool play → standings review happens automatically on the 56th result | Saves a tap; corrections remain possible (approved) |
| D8 | Order-preserving corrections keep standings confirmed (auto re-confirmed and logged) | Avoids needless re-confirmation; any order change still requires explicit confirmation (approved) |
| D9 | `grand_final` is a dedicated stage in the schema now | Confirmed requirement; avoids a later migration |
| D10 | Player-name edits after play starts need `confirmLockedEdit` and are logged | Prevents accidental membership changes while allowing typo fixes |
| D11 | Scores outside 0–15 are rejected by the database too | The cap of 15 makes this a hard invariant |
| D12 | `@cloudflare/vitest-plugin`, the renamed pool-workers package, runs API tests in the real Workers runtime with real local D1 | Tests exercise real SQL, constraints and batch atomicity |
| D13 | No routing library in the web app either: five tabs as `/admin/<tab>` with the History API | Five fixed screens; no dependency (approved with D2) |
| D14 | Plain, high-contrast design with system fonts, big numbers and no decorative visuals | Organiser's request: simple to read outdoors; no font download (approved) |
| D15 | Score entry = pick winner, then loser's score (one tap each); typed entry as a fallback | Every valid result is fixed by the winner and the loser's score: 4 taps per result (approved) |
| D16 | No confirmation dialog for routine saves; the sheet closes only after the server confirms | Speed without ever showing an unconfirmed result |
| D17 | Unsaved entries stored in localStorage per tournament, with their idempotency key; an interrupted "saving" entry reloads as "not saved" | A retry after a lost response can only resolve to the single result the server already has (approved) |
| D18 | API calls use `redirect: 'manual'` and treat redirects or HTML as "signed out" | An expired Cloudflare Access session must never be mistaken for success or a network error (approved) |
| D19 | After a save, a toast offers the next outstanding court | Next court is one tap away; Live keeps its scroll position (approved) |
| D20 | Browser tests run against `wrangler dev` with a throwaway local D1 database (`scripts/e2e-server.sh`) | Real Worker, real SQL, nothing remote |
| D21 | Confirming standings creates all four championship matches at once; SF winners and losers fill the Grand Final and Bronze automatically | No bracket admin; the organiser only starts matches |
| D22 | A qualifying tie created by a correction freezes that competition: its unstarted matches keep their teams and cannot start until the tie is settled | Never plays a match between the wrong teams; the organiser is told why |
| D23 | Changing the Plate entrant count rebuilds the Plate (old matches voided, with a preview) only while no Plate match has been played or started; afterwards the Plate is locked | Keeps byes and seeding right without risking played results |
| D24 | Same-pool avoidance swaps teams within a seed level (1↔2, 3↔4 …), choosing the fewest same-pool matches, then the fewest swaps, then the lowest seeds | Byes still go to the top two/four; seeding changes as little as possible |
| D25 | Plate matches are given courts 3–8 automatically; courts 1–2 can be borrowed by a manual move | Championship courts stay free without forbidding sensible use |
| D26 | A team withdrawing in the finals keeps its pool place (its remaining knockout matches are walkovers); a pool-play withdrawal cannot be undone after the finals begin | Final standings and qualification stay stable |
| D27 | Walkover results are not editable as scores; undo the withdrawal instead | A walkover is not a played result |
| D28 | "Left" on the Plate list only records that the team went home; it does not withdraw them | Withdrawal is a separate, deliberate action |
| D29 | The Grand Final can start before the Bronze is finished with an explicit override; Plate starts during the final need an override too | Safeguards by default, never a dead end |
| D30 | Ending a Plate early awards no Plate winner | A partial bracket has no honest winner |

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
| `tests/engine/finals` | Championship generation and progression, Grand Final safeguards and override, social pause/restore, Plate for every size 0–12 (n − 1 matches, byes, round names), seeding and same-pool avoidance, courts and conflicts, corrections with impact (keep / replace / void / rebuild), tie freeze, walkovers and double withdrawals, completion order, a 71-fixture simulation |
| `tests/api/finals` | 71 fixtures through the API + D1 with identical state after reload; a refused correction changes nothing; stale and idempotent replays; walkovers, rebuilds and the Grand Final pause survive reloads; malformed finals commands rejected |
| `tests/api/persistence` | Persistence after reload; **save → connection lost → retry**; save never arrived → retry; identical resubmission; key reuse; 5 simultaneous duplicates; 8 concurrent saves; stale correction; invalid scores; malformed payloads; atomic rollback on conflict; DB constraints against direct writes; full pool phase through API + D1; demo isolation; ETag/304; public page toggle |

| `tests/web/scores`, `tests/web/drafts` | Every quick-score option is a valid result in both modes (and win-by-two covers every valid result); typed-score parsing; draft scoping, interrupted saves, malformed storage, pruning |

`npm run test:e2e` builds the app and runs Playwright against a fresh local database (Pixel 7 profile unless noted).

| Suite | What it proves |
|---|---|
| `registration` | Create tournament; keyboard flow and focus; numbering; duplicate warnings; edit; delete (number reused); Generate → Redraw → Confirm; nothing auto-starts; back to teams; locked edits need a tick |
| `scoring` | 4-tap entry; toast opens next court; To score filter; double tap sends one request; typed entry and invalid scores; win-by-two options and cap; correction with reason and log; rounds never auto-start; browsing rounds |
| `resilience` | Failed save never shown as complete, survives reload, retries with one key; lost response replays without a duplicate, or clears on reload; offline banner; stale result from another device; 401 / 403 / 503 / expired-Access redirect / unreachable / loading screens |
| `standings` | Automatic standings review; three-way tie blocks confirmation until settled; qualifiers; confirmed standings; Finals preview; withdrawal → 11–0 forfeits labelled on Live and standings, and undo; court unavailable / waiting reason / start early / move |
| `full-pool-phase` | All 56 results entered through the UI: 4 taps each, one audit entry each, no drafts left, automatic standings review |
| `finals` | Six full simulations: (1) no Plate; (2) full participation through the phone: 71 fixtures, podium, Plate winner, tap count; (3) 7-team Plate with a bye; (4) semi-finalist withdraws, Plate correction with preview; (5) championship first, Plate completes later; (6) pool correction that changes a qualifier rebuilds the bracket after a preview. Plus the Grand Final checklist, social pause and override |
| `viewports` | 320, 360, 390, 430, tablet, desktop: no sideways scrolling on any screen (pool and finals screens), tap targets ≥ 40 px, inputs ≥ 16 px (no zoom); screenshots in `docs/screenshots/` |

Every browser test also fails on any uncaught page error.

Planned for later stages: performance on a real phone and network, the public portal, and the restore procedure.

---

## 10. Open items / known limitations

1. **Public portal, export/restore and demo tools** are shown as "coming later" in the UI and are not functional (Stages 5–6).
2. **The public snapshot is basic.** Stage 5 adds caching, polling behaviour, the portal itself and the public podium.
3. **Export and restore are not built yet** (Stage 5/6). D1 Time Travel is the safety net in the meantime.
4. **Retry limit under contention.** The write guard serialises all writes in a tournament. Under extreme contention, say dozens of simultaneous writers, a request can exhaust its 12 retries and return `409 CONFLICT`, with nothing applied, safe to retry. This is not expected with one organiser.
5. **Not yet tried on the organiser's own phone.** Tested in Chromium with Android device emulation; a real-device check over mobile data is recommended before competition day.
6. **Plate selection summary on long lists.** The entrant summary and Generate button sit below the team list rather than staying pinned on screen; with 12 candidates that is one scroll on a phone.
7. **Plate after it has started.** Teams cannot be added to or removed from a Plate once a Plate match has been played or started (D23); a withdrawal is the only change and gives walkovers.
