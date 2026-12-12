// D1 data access. Loads a consistent tournament snapshot and persists engine
// results as ONE atomic batch guarded by the mutations version trigger.

import type {
  Court,
  Match,
  PlateEntry,
  ResultAuditEntry,
  Team,
  TiebreakResolution,
  TournamentEvent,
  TournamentKind,
  TournamentState,
} from '../engine';

type Row = Record<string, unknown>;

const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function loadState(db: D1Database, tournamentId: string): Promise<TournamentState | null> {
  // A read batch runs as one transaction, so the snapshot is consistent.
  const [t, teams, players, matches, courts, ties, plate] = await db.batch<Row>([
    db.prepare('SELECT * FROM tournaments WHERE id = ?').bind(tournamentId),
    db.prepare('SELECT * FROM teams WHERE tournament_id = ? ORDER BY number').bind(tournamentId),
    db.prepare('SELECT * FROM players WHERE tournament_id = ? ORDER BY team_id, slot').bind(tournamentId),
    db.prepare('SELECT * FROM matches WHERE tournament_id = ? ORDER BY round, slot').bind(tournamentId),
    db.prepare('SELECT * FROM courts WHERE tournament_id = ? ORDER BY number').bind(tournamentId),
    db.prepare('SELECT * FROM tiebreak_resolutions WHERE tournament_id = ? ORDER BY group_key').bind(tournamentId),
    db.prepare('SELECT * FROM plate_entries WHERE tournament_id = ? ORDER BY team_id').bind(tournamentId),
  ]);
  const tr = t!.results[0];
  if (!tr) return null;

  const playersByTeam = new Map<string, Row[]>();
  for (const p of players!.results) {
    const list = playersByTeam.get(String(p.team_id)) ?? [];
    list.push(p);
    playersByTeam.set(String(p.team_id), list);
  }

  return {
    id: String(tr.id),
    kind: tr.kind as TournamentKind,
    name: String(tr.name),
    eventDate: str(tr.event_date),
    stage: tr.stage as TournamentState['stage'],
    scoringMode: tr.scoring_mode as TournamentState['scoringMode'],
    currentRound: num(tr.current_round),
    standingsConfirmedHash: str(tr.standings_confirmed_hash),
    plateEnabled: tr.plate_enabled === 1,
    plateStatus: tr.plate_status as TournamentState['plateStatus'],
    plateGeneration: Number(tr.plate_generation),
    plateEntries: plate!.results.map((r) => ({ teamId: String(r.team_id), choice: r.choice as PlateEntry['choice'] })),
    version: Number(tr.version),
    createdAt: String(tr.created_at),
    archivedAt: str(tr.archived_at),
    teams: teams!.results.map((r): Team => {
      const ps = playersByTeam.get(String(r.id)) ?? [];
      const toPlayer = (p: Row | undefined, slot: 1 | 2) => ({
        id: String(p?.id),
        slot,
        displayName: String(p?.display_name),
        nameKey: String(p?.name_key),
      });
      return {
        id: String(r.id),
        number: Number(r.number),
        name: str(r.name),
        pool: str(r.pool) as Team['pool'],
        poolSlot: num(r.pool_slot),
        withdrawnAt: str(r.withdrawn_at),
        withdrawalReason: str(r.withdrawal_reason),
        withdrawnInFinals: r.withdrawn_in_finals === 1,
        players: [toPlayer(ps.find((p) => p.slot === 1), 1), toPlayer(ps.find((p) => p.slot === 2), 2)],
      };
    }),
    matches: matches!.results.map(
      (r): Match => ({
        id: String(r.id),
        competition: r.competition as Match['competition'],
        slot: String(r.slot),
        pool: str(r.pool) as Match['pool'],
        round: Number(r.round),
        teamAId: str(r.team_a_id),
        teamBId: str(r.team_b_id),
        court: num(r.court),
        status: r.status as Match['status'],
        scoreA: num(r.score_a),
        scoreB: num(r.score_b),
        winnerTeamId: str(r.winner_team_id),
        resultType: str(r.result_type) as Match['resultType'],
        revision: Number(r.revision),
        updatedAt: String(r.updated_at),
        sourceA: str(r.source_a),
        sourceB: str(r.source_b),
      }),
    ),
    courts: courts!.results.map(
      (r): Court => ({ number: Number(r.number), manualStatus: r.manual_status as Court['manualStatus'], note: str(r.note) }),
    ),
    tiebreaks: ties!.results.map(
      (r): TiebreakResolution => ({
        context: String(r.context),
        groupKey: String(r.group_key),
        orderedTeamIds: JSON.parse(String(r.ordered_team_ids)) as string[],
        createdAt: String(r.created_at),
      }),
    ),
  };
}

export async function getVersion(db: D1Database, tournamentId: string): Promise<number | null> {
  const r = await db.prepare('SELECT version FROM tournaments WHERE id = ?').bind(tournamentId).first<{ version: number }>();
  return r ? Number(r.version) : null;
}

export async function findMutation(db: D1Database, key: string) {
  return db
    .prepare('SELECT tournament_id, command_type, response FROM mutations WHERE idempotency_key = ?')
    .bind(key)
    .first<{ tournament_id: string; command_type: string; response: string | null }>();
}

export interface PersistInput {
  before: TournamentState;
  after: TournamentState;
  audit: ResultAuditEntry[];
  events: TournamentEvent[];
  actor: string;
  now: string;
  idempotencyKey: string;
  commandType: string;
  response: unknown;
}

/**
 * Writes the difference between two states as a single D1 batch (one transaction).
 * The first statement inserts the idempotency record; its trigger aborts the whole
 * batch if the tournament version moved since `before` was read.
 */
export function buildPersistBatch(db: D1Database, p: PersistInput): D1PreparedStatement[] {
  const { before, after } = p;
  const tid = after.id;
  const s: D1PreparedStatement[] = [];

  s.push(
    db
      .prepare('INSERT INTO mutations (idempotency_key, tournament_id, command_type, expected_version, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(p.idempotencyKey, tid, p.commandType, before.version, p.now),
  );
  s.push(
    db
      .prepare(
        `UPDATE tournaments SET name = ?, event_date = ?, stage = ?, scoring_mode = ?, current_round = ?,
           standings_confirmed_hash = ?, plate_enabled = ?, plate_status = ?, plate_generation = ?,
           archived_at = ?, version = version + 1
         WHERE id = ? AND version = ?`,
      )
      .bind(
        after.name,
        after.eventDate,
        after.stage,
        after.scoringMode,
        after.currentRound,
        after.standingsConfirmedHash,
        after.plateEnabled ? 1 : 0,
        after.plateStatus,
        after.plateGeneration,
        after.archivedAt,
        tid,
        before.version,
      ),
  );

  // ---- teams and players
  const beforeTeams = new Map(before.teams.map((t) => [t.id, t]));
  const afterTeams = new Map(after.teams.map((t) => [t.id, t]));
  const removedTeams = before.teams.filter((t) => !afterTeams.has(t.id));
  const newTeams = after.teams.filter((t) => !beforeTeams.has(t.id));
  const changedTeams = after.teams.filter((t) => beforeTeams.has(t.id) && teamRow(t) !== teamRow(beforeTeams.get(t.id)!));

  const beforePlayers = new Map(before.teams.flatMap((t) => t.players.map((pl) => [pl.id, { ...pl, teamId: t.id }] as const)));
  const afterPlayers = after.teams.flatMap((t) => t.players.map((pl) => ({ ...pl, teamId: t.id })));
  const afterPlayerIds = new Set(afterPlayers.map((pl) => pl.id));
  const playersToDelete = [...beforePlayers.values()].filter(
    (pl) => !afterPlayerIds.has(pl.id) || JSON.stringify(pl) !== JSON.stringify(afterPlayers.find((x) => x.id === pl.id)),
  );
  const playersToInsert = afterPlayers.filter(
    (pl) => !beforePlayers.has(pl.id) || JSON.stringify(beforePlayers.get(pl.id)) !== JSON.stringify(pl),
  );

  // Delete-then-insert changed players so swapped names never trip the unique index mid-batch.
  for (const pl of playersToDelete) s.push(db.prepare('DELETE FROM players WHERE id = ?').bind(pl.id));
  for (const t of removedTeams) s.push(db.prepare('DELETE FROM teams WHERE id = ? AND tournament_id = ?').bind(t.id, tid));
  // Two-phase pool slot update so a re-draw never collides with a slot another team still holds.
  for (const t of changedTeams) s.push(db.prepare('UPDATE teams SET pool = NULL, pool_slot = NULL WHERE id = ?').bind(t.id));
  for (const t of newTeams) {
    s.push(
      db
        .prepare(
          'INSERT INTO teams (id, tournament_id, number, name, pool, pool_slot, withdrawn_at, withdrawal_reason, withdrawn_in_finals) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(t.id, tid, t.number, t.name, t.pool, t.poolSlot, t.withdrawnAt, t.withdrawalReason, t.withdrawnInFinals ? 1 : 0),
    );
  }
  for (const t of changedTeams) {
    s.push(
      db
        .prepare(
          'UPDATE teams SET number = ?, name = ?, pool = ?, pool_slot = ?, withdrawn_at = ?, withdrawal_reason = ?, withdrawn_in_finals = ? WHERE id = ? AND tournament_id = ?',
        )
        .bind(t.number, t.name, t.pool, t.poolSlot, t.withdrawnAt, t.withdrawalReason, t.withdrawnInFinals ? 1 : 0, t.id, tid),
    );
  }
  for (const pl of playersToInsert) {
    s.push(
      db
        .prepare('INSERT INTO players (id, tournament_id, team_id, slot, display_name, name_key) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(pl.id, tid, pl.teamId, pl.slot, pl.displayName, pl.nameKey),
    );
  }

  // ---- matches
  const beforeMatches = new Map(before.matches.map((m) => [m.id, m]));
  const afterMatchIds = new Set(after.matches.map((m) => m.id));
  if (before.matches.some((m) => !afterMatchIds.has(m.id))) throw new Error('Matches are never deleted; void them instead.');
  const changed = after.matches.filter((m) => beforeMatches.has(m.id) && JSON.stringify(m) !== JSON.stringify(beforeMatches.get(m.id)));
  const created = after.matches.filter((m) => !beforeMatches.has(m.id));
  // Phase 1: release courts held by changed matches. Phase 2: matches leaving play first,
  // then matches entering or staying in play — every intermediate state is a subset of the
  // final (valid) state, so the court index and team-busy trigger only reject real conflicts.
  for (const m of changed) s.push(db.prepare('UPDATE matches SET court = NULL WHERE id = ?').bind(m.id));
  const ordered = [
    ...changed.filter((m) => m.status !== 'in_progress').map((m) => ({ m, insert: false })),
    ...created.filter((m) => m.status !== 'in_progress').map((m) => ({ m, insert: true })),
    ...changed.filter((m) => m.status === 'in_progress').map((m) => ({ m, insert: false })),
    ...created.filter((m) => m.status === 'in_progress').map((m) => ({ m, insert: true })),
  ];
  for (const { m, insert } of ordered) {
    if (insert) {
      s.push(
        db
          .prepare(
            `INSERT INTO matches (id, tournament_id, competition, slot, pool, round, team_a_id, team_b_id, court, status,
               score_a, score_b, winner_team_id, result_type, revision, updated_at, source_a, source_b)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            m.id, tid, m.competition, m.slot, m.pool, m.round, m.teamAId, m.teamBId, m.court, m.status,
            m.scoreA, m.scoreB, m.winnerTeamId, m.resultType, m.revision, m.updatedAt, m.sourceA ?? null, m.sourceB ?? null,
          ),
      );
    } else {
      s.push(
        db
          .prepare(
            `UPDATE matches SET team_a_id = ?, team_b_id = ?, court = ?, status = ?, score_a = ?, score_b = ?,
               winner_team_id = ?, result_type = ?, revision = ?, updated_at = ?
             WHERE id = ? AND tournament_id = ? AND revision = ?`,
          )
          .bind(m.teamAId, m.teamBId, m.court, m.status, m.scoreA, m.scoreB, m.winnerTeamId, m.resultType, m.revision, m.updatedAt, m.id, tid, beforeMatches.get(m.id)!.revision),
      );
    }
  }

  // ---- courts
  const beforeCourts = new Map(before.courts.map((c) => [c.number, c]));
  for (const c of after.courts) {
    const b = beforeCourts.get(c.number);
    if (b && b.manualStatus === c.manualStatus && b.note === c.note) continue;
    s.push(
      db
        .prepare(
          `INSERT INTO courts (tournament_id, number, manual_status, note) VALUES (?, ?, ?, ?)
           ON CONFLICT (tournament_id, number) DO UPDATE SET manual_status = excluded.manual_status, note = excluded.note`,
        )
        .bind(tid, c.number, c.manualStatus, c.note),
    );
  }

  // ---- tiebreak resolutions
  const tieKey = (t: TiebreakResolution) => JSON.stringify(t);
  const beforeTies = new Set(before.tiebreaks.map(tieKey));
  const afterTies = new Set(after.tiebreaks.map(tieKey));
  for (const t of before.tiebreaks) {
    if (!afterTies.has(tieKey(t))) s.push(db.prepare('DELETE FROM tiebreak_resolutions WHERE tournament_id = ? AND group_key = ?').bind(tid, t.groupKey));
  }
  for (const t of after.tiebreaks) {
    if (beforeTies.has(tieKey(t))) continue;
    s.push(
      db
        .prepare('INSERT INTO tiebreak_resolutions (tournament_id, context, group_key, ordered_team_ids, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(tid, t.context, t.groupKey, JSON.stringify(t.orderedTeamIds), t.createdAt),
    );
  }

  // ---- Plate participation (small: rewrite when it changes)
  if (JSON.stringify(before.plateEntries) !== JSON.stringify(after.plateEntries)) {
    s.push(db.prepare('DELETE FROM plate_entries WHERE tournament_id = ?').bind(tid));
    for (const e of after.plateEntries) {
      s.push(db.prepare('INSERT INTO plate_entries (tournament_id, team_id, choice) VALUES (?, ?, ?)').bind(tid, e.teamId, e.choice));
    }
  }

  // ---- append-only history
  for (const a of p.audit) {
    s.push(
      db
        .prepare('INSERT INTO result_audit (tournament_id, match_id, action, old_a, old_b, new_a, new_b, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(tid, a.matchId, a.action, a.oldA, a.oldB, a.newA, a.newB, a.reason, p.actor, p.now),
    );
  }
  for (const e of p.events) {
    s.push(
      db
        .prepare('INSERT INTO event_log (tournament_id, type, payload, actor, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(tid, e.type, JSON.stringify(e.payload), p.actor, p.now),
    );
  }

  s.push(db.prepare('UPDATE mutations SET response = ? WHERE idempotency_key = ?').bind(JSON.stringify(p.response), p.idempotencyKey));
  return s;
}

function teamRow(t: Team): string {
  return JSON.stringify([t.number, t.name, t.pool, t.poolSlot, t.withdrawnAt, t.withdrawalReason, Boolean(t.withdrawnInFinals)]);
}

export function insertTournamentStatements(db: D1Database, t: TournamentState): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `INSERT INTO tournaments (id, kind, name, event_date, stage, scoring_mode, current_round, standings_confirmed_hash,
           public_visible, plate_enabled, plate_status, plate_generation, version, created_at, archived_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 0, ?, NULL)`,
      )
      .bind(
        t.id, t.kind, t.name, t.eventDate, t.stage, t.scoringMode, t.currentRound, t.standingsConfirmedHash,
        t.plateEnabled ? 1 : 0, t.plateStatus, t.plateGeneration, t.createdAt,
      ),
    ...t.courts.map((c) =>
      db.prepare('INSERT INTO courts (tournament_id, number, manual_status, note) VALUES (?, ?, ?, ?)').bind(t.id, c.number, c.manualStatus, c.note),
    ),
  ];
}

export async function insertTournament(db: D1Database, t: TournamentState): Promise<void> {
  await db.batch(insertTournamentStatements(db, t));
}

export async function listTournaments(db: D1Database) {
  const r = await db
    .prepare('SELECT id, kind, name, event_date, stage, created_at, archived_at, version FROM tournaments ORDER BY created_at DESC')
    .all<Row>();
  return r.results.map((t) => ({
    id: String(t.id),
    kind: t.kind as TournamentKind,
    name: String(t.name),
    eventDate: str(t.event_date),
    stage: String(t.stage),
    createdAt: String(t.created_at),
    archivedAt: str(t.archived_at),
    version: Number(t.version),
  }));
}

export async function activeTournament(db: D1Database, kind: TournamentKind) {
  return db
    .prepare('SELECT id, version FROM tournaments WHERE kind = ? AND archived_at IS NULL')
    .bind(kind)
    .first<{ id: string; version: number }>();
}

export async function listAudit(db: D1Database, tournamentId: string) {
  const r = await db.prepare('SELECT * FROM result_audit WHERE tournament_id = ? ORDER BY id').bind(tournamentId).all<Row>();
  return r.results.map((a) => ({
    id: Number(a.id),
    matchId: String(a.match_id),
    action: String(a.action),
    oldA: num(a.old_a),
    oldB: num(a.old_b),
    newA: num(a.new_a),
    newB: num(a.new_b),
    reason: str(a.reason),
    actor: String(a.actor),
    createdAt: String(a.created_at),
  }));
}

export async function listEvents(db: D1Database, tournamentId: string) {
  const r = await db.prepare('SELECT * FROM event_log WHERE tournament_id = ? ORDER BY id').bind(tournamentId).all<Row>();
  return r.results.map((e) => ({
    id: Number(e.id),
    type: String(e.type),
    payload: JSON.parse(String(e.payload)) as unknown,
    actor: String(e.actor),
    createdAt: String(e.created_at),
  }));
}
