-- The Wildcard Cup — initial schema.
-- Facts only: standings, brackets, court occupancy and statistics are derived by the engine.
-- Every table is scoped by tournament_id (annual events, demo isolation).

PRAGMA foreign_keys = ON;

CREATE TABLE tournaments (
  id                       TEXT PRIMARY KEY,
  kind                     TEXT NOT NULL CHECK (kind IN ('live', 'demo')),
  name                     TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  event_date               TEXT CHECK (event_date IS NULL OR event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  stage                    TEXT NOT NULL CHECK (stage IN
                             ('registration', 'pool_draw', 'pool_play', 'standings_review', 'finals', 'grand_final', 'completed')),
  scoring_mode             TEXT NOT NULL DEFAULT 'first_to_11' CHECK (scoring_mode IN ('first_to_11', 'win_by_2')),
  current_round            INTEGER CHECK (current_round IS NULL OR current_round BETWEEN 1 AND 7),
  standings_confirmed_hash TEXT,
  public_visible           INTEGER NOT NULL DEFAULT 1 CHECK (public_visible IN (0, 1)),
  plate_enabled            INTEGER NOT NULL DEFAULT 1 CHECK (plate_enabled IN (0, 1)),
  version                  INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  created_at               TEXT NOT NULL,
  archived_at              TEXT
);
-- At most one active live tournament and one active demo tournament.
CREATE UNIQUE INDEX tournaments_one_active_per_kind ON tournaments (kind) WHERE archived_at IS NULL;

CREATE TABLE teams (
  id                TEXT PRIMARY KEY,
  tournament_id     TEXT NOT NULL REFERENCES tournaments (id),
  number            INTEGER NOT NULL CHECK (number BETWEEN 1 AND 16),
  name              TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 40),
  pool              TEXT CHECK (pool IN ('A', 'B')),
  pool_slot         INTEGER CHECK (pool_slot BETWEEN 1 AND 8),
  withdrawn_at      TEXT,
  withdrawal_reason TEXT,
  CHECK ((pool IS NULL) = (pool_slot IS NULL)),
  UNIQUE (tournament_id, number),
  UNIQUE (tournament_id, pool, pool_slot)
);
CREATE INDEX teams_tournament ON teams (tournament_id);

CREATE TABLE players (
  id            TEXT PRIMARY KEY,
  tournament_id TEXT NOT NULL REFERENCES tournaments (id),
  team_id       TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  slot          INTEGER NOT NULL CHECK (slot IN (1, 2)),
  display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 40),
  name_key      TEXT NOT NULL CHECK (length(name_key) >= 1),
  UNIQUE (team_id, slot),
  UNIQUE (tournament_id, name_key) -- duplicate players are impossible at the database level
);
CREATE INDEX players_tournament ON players (tournament_id);

CREATE TABLE matches (
  id             TEXT PRIMARY KEY,
  tournament_id  TEXT NOT NULL REFERENCES tournaments (id),
  competition    TEXT NOT NULL CHECK (competition IN ('pool', 'championship', 'plate')),
  slot           TEXT NOT NULL,
  pool           TEXT CHECK (pool IN ('A', 'B')),
  round          INTEGER NOT NULL CHECK (round >= 1),
  team_a_id      TEXT REFERENCES teams (id),
  team_b_id      TEXT REFERENCES teams (id),
  court          INTEGER CHECK (court BETWEEN 1 AND 8),
  status         TEXT NOT NULL CHECK (status IN ('scheduled', 'in_progress', 'completed', 'void')),
  score_a        INTEGER CHECK (score_a IS NULL OR (typeof(score_a) = 'integer' AND score_a BETWEEN 0 AND 15)),
  score_b        INTEGER CHECK (score_b IS NULL OR (typeof(score_b) = 'integer' AND score_b BETWEEN 0 AND 15)),
  winner_team_id TEXT REFERENCES teams (id),
  result_type    TEXT CHECK (result_type IN ('played', 'forfeit')),
  revision       INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at     TEXT NOT NULL,
  UNIQUE (tournament_id, slot),
  CHECK (team_a_id IS NULL OR team_b_id IS NULL OR team_a_id <> team_b_id),
  CHECK (score_a IS NULL OR score_b IS NULL OR score_a <> score_b),
  CHECK (status <> 'in_progress' OR (team_a_id IS NOT NULL AND team_b_id IS NOT NULL)),
  CHECK (
    (status = 'completed'
      AND score_a IS NOT NULL AND score_b IS NOT NULL AND result_type IS NOT NULL
      AND winner_team_id = CASE WHEN score_a > score_b THEN team_a_id ELSE team_b_id END)
    OR
    (status <> 'completed'
      AND score_a IS NULL AND score_b IS NULL AND winner_team_id IS NULL AND result_type IS NULL)
  ),
  CHECK ((competition = 'pool') = (pool IS NOT NULL))
);
CREATE INDEX matches_tournament ON matches (tournament_id);
-- No duplicate pool fixtures, in either order.
CREATE UNIQUE INDEX matches_unique_pool_pair ON matches
  (tournament_id, min(team_a_id, team_b_id), max(team_a_id, team_b_id))
  WHERE competition = 'pool';
-- No two in-progress matches on the same court.
CREATE UNIQUE INDEX matches_one_active_per_court ON matches (tournament_id, court)
  WHERE status = 'in_progress' AND court IS NOT NULL;

-- A team can never be in two in-progress matches at once.
CREATE TRIGGER matches_team_busy_insert BEFORE INSERT ON matches
WHEN NEW.status = 'in_progress'
BEGIN
  SELECT RAISE(ABORT, 'TEAM_BUSY')
  WHERE EXISTS (
    SELECT 1 FROM matches m
    WHERE m.tournament_id = NEW.tournament_id AND m.status = 'in_progress' AND m.id <> NEW.id
      AND (m.team_a_id IN (NEW.team_a_id, NEW.team_b_id) OR m.team_b_id IN (NEW.team_a_id, NEW.team_b_id))
  );
END;
CREATE TRIGGER matches_team_busy_update BEFORE UPDATE ON matches
WHEN NEW.status = 'in_progress'
BEGIN
  SELECT RAISE(ABORT, 'TEAM_BUSY')
  WHERE EXISTS (
    SELECT 1 FROM matches m
    WHERE m.tournament_id = NEW.tournament_id AND m.status = 'in_progress' AND m.id <> NEW.id
      AND (m.team_a_id IN (NEW.team_a_id, NEW.team_b_id) OR m.team_b_id IN (NEW.team_a_id, NEW.team_b_id))
  );
END;

CREATE TABLE courts (
  tournament_id TEXT NOT NULL REFERENCES tournaments (id),
  number        INTEGER NOT NULL CHECK (number BETWEEN 1 AND 8),
  manual_status TEXT NOT NULL DEFAULT 'available' CHECK (manual_status IN ('available', 'social', 'unavailable')),
  note          TEXT,
  PRIMARY KEY (tournament_id, number)
);

CREATE TABLE plate_entries (
  tournament_id TEXT NOT NULL REFERENCES tournaments (id),
  team_id       TEXT NOT NULL REFERENCES teams (id),
  choice        TEXT NOT NULL CHECK (choice IN ('entered', 'social', 'withdrawn')),
  PRIMARY KEY (tournament_id, team_id)
);

CREATE TABLE tiebreak_resolutions (
  tournament_id    TEXT NOT NULL REFERENCES tournaments (id),
  context          TEXT NOT NULL,
  group_key        TEXT NOT NULL, -- includes the tied teams and their stats, so stale resolutions never apply
  ordered_team_ids TEXT NOT NULL CHECK (json_valid(ordered_team_ids)),
  created_at       TEXT NOT NULL,
  PRIMARY KEY (tournament_id, group_key)
);

-- Append-only score history.
CREATE TABLE result_audit (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT NOT NULL REFERENCES tournaments (id),
  match_id      TEXT NOT NULL REFERENCES matches (id),
  action        TEXT NOT NULL CHECK (action IN ('entered', 'corrected', 'forfeited', 'forfeit_reverted', 'voided')),
  old_a         INTEGER,
  old_b         INTEGER,
  new_a         INTEGER,
  new_b         INTEGER,
  reason        TEXT,
  actor         TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX result_audit_tournament ON result_audit (tournament_id, id);
CREATE TRIGGER result_audit_no_update BEFORE UPDATE ON result_audit BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY'); END;
CREATE TRIGGER result_audit_no_delete BEFORE DELETE ON result_audit BEGIN SELECT RAISE(ABORT, 'APPEND_ONLY'); END;

-- Append-only structural history (draws, rounds, withdrawals, settings…).
CREATE TABLE event_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT NOT NULL REFERENCES tournaments (id),
  type          TEXT NOT NULL,
  payload       TEXT NOT NULL CHECK (json_valid(payload)),
  actor         TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX event_log_tournament ON event_log (tournament_id, id);

-- Idempotency and optimistic concurrency. Every write batch starts by inserting
-- here; the trigger aborts the whole batch if the tournament changed since it was read.
CREATE TABLE mutations (
  idempotency_key  TEXT PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 8 AND 100),
  tournament_id    TEXT NOT NULL REFERENCES tournaments (id),
  command_type     TEXT NOT NULL,
  expected_version INTEGER NOT NULL,
  response         TEXT,
  created_at       TEXT NOT NULL
);
CREATE TRIGGER mutations_version_guard BEFORE INSERT ON mutations
BEGIN
  SELECT RAISE(ABORT, 'VERSION_CONFLICT')
  WHERE (SELECT version FROM tournaments WHERE id = NEW.tournament_id) IS NOT NEW.expected_version;
END;
