-- Stage 4: championship finals and the Wildcard Plate.

ALTER TABLE tournaments ADD COLUMN plate_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (plate_status IN ('pending', 'active', 'skipped', 'closed'));
ALTER TABLE tournaments ADD COLUMN plate_generation INTEGER NOT NULL DEFAULT 0 CHECK (plate_generation >= 0);

-- Withdrawals after the finals are generated keep the team's earned pool position.
ALTER TABLE teams ADD COLUMN withdrawn_in_finals INTEGER NOT NULL DEFAULT 0 CHECK (withdrawn_in_finals IN (0, 1));

-- Knockout matches record where each side comes from: "Q:A1", "S:3", "W:C-SF1", "L:C-SF2".
ALTER TABLE matches ADD COLUMN source_a TEXT CHECK (source_a IS NULL OR length(source_a) BETWEEN 3 AND 40);
ALTER TABLE matches ADD COLUMN source_b TEXT CHECK (source_b IS NULL OR length(source_b) BETWEEN 3 AND 40);

CREATE INDEX matches_competition ON matches (tournament_id, competition, status);
