// Backups: a complete JSON export (everything needed to rebuild the tournament, plus its
// history), a CSV of results, and a restore that rebuilds a backup as a NEW tournament.
// A restore never overwrites or deletes anything: if a tournament of the same kind is
// still active, it is refused until that one is archived.

import {
  buildView,
  matchLabel,
  standingsFingerprint,
  teamLabel,
  type Match,
  type ResultAuditEntry,
  type TournamentState,
} from '../engine';
import { HttpError } from './http';
import { activeTournament, buildPersistBatch, findMutation, insertTournamentStatements, listAudit, listEvents, loadState } from './repo';

export const BACKUP_FORMAT = 'wildcardcup-backup';
export const BACKUP_VERSION = 1;

export interface Backup {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  exportedAt: string;
  tournament: TournamentState;
  audit: Awaited<ReturnType<typeof listAudit>>;
  events: Awaited<ReturnType<typeof listEvents>>;
}

export async function exportBackup(db: D1Database, id: string): Promise<Backup> {
  const state = await loadState(db, id);
  if (!state) throw new HttpError(404, 'NOT_FOUND', 'Tournament not found.');
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    tournament: state,
    audit: await listAudit(db, id),
    events: await listEvents(db, id),
  };
}

export function fileStem(state: TournamentState, at: string): string {
  const name = state.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'tournament';
  return `${name}-${at.slice(0, 16).replace(/[:T]/g, '-')}`;
}

// ---------------------------------------------------------------- CSV

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote everything; neutralise spreadsheet formulas in names.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function resultsCsv(state: TournamentState): string {
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const name = (id: string | null) => (id ? (teams.get(id) ? `#${teams.get(id)!.number} ${teamLabel(teams.get(id)!)}` : '') : '');
  const order = { pool: 0, championship: 1, plate: 2 } as const;
  const rows = state.matches
    .filter((m) => m.status !== 'void')
    .sort((a, b) => order[a.competition] - order[b.competition] || a.round - b.round || a.slot.localeCompare(b.slot));
  const result = (m: Match) =>
    m.status !== 'completed' ? '' : m.resultType === 'forfeit' ? (m.competition === 'pool' ? 'Forfeit' : 'Walkover') : 'Played';
  const lines = [['Competition', 'Match', 'Round', 'Court', 'Team A', 'Team B', 'Score A', 'Score B', 'Winner', 'Result', 'Status']];
  for (const m of rows) {
    lines.push([
      m.competition === 'pool' ? `Pool ${m.pool}` : m.competition === 'championship' ? 'Championship' : 'Wildcard Plate',
      matchLabel(m, state),
      String(m.round),
      m.court === null ? '' : String(m.court),
      name(m.teamAId),
      name(m.teamBId),
      m.scoreA === null ? '' : String(m.scoreA),
      m.scoreB === null ? '' : String(m.scoreB),
      name(m.winnerTeamId),
      result(m),
      m.status.replace('_', ' '),
    ]);
  }
  lines.push([]);
  lines.push(['Pool', 'Position', 'Team', 'Played', 'Won', 'Lost', 'Points for', 'Points against', 'Difference']);
  for (const p of buildView(state).standings) {
    for (const r of p.rows) {
      lines.push([`Pool ${p.pool}`, String(r.position), name(r.teamId), String(r.played), String(r.wins), String(r.losses), String(r.pointsFor), String(r.pointsAgainst), String(r.diff)]);
    }
  }
  return '﻿' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- restore

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function invalid(message: string): never {
  throw new HttpError(422, 'INVALID_BACKUP', message);
}

/** Checks the backup's shape before anything is written; the database checks the rest. */
function checkBackup(b: unknown): Backup {
  const x = b as Partial<Backup> | null;
  if (!x || x.format !== BACKUP_FORMAT) invalid('This file is not a Wildcard Cup backup.');
  if (x.formatVersion !== BACKUP_VERSION) invalid('This backup was made by a different version of the app.');
  const t = x.tournament as TournamentState | undefined;
  if (!t || typeof t !== 'object') invalid('The backup has no tournament in it.');
  if (t.kind !== 'live' && t.kind !== 'demo') invalid('The backup has an unknown tournament kind.');
  for (const k of ['teams', 'matches', 'courts', 'tiebreaks', 'plateEntries'] as const) {
    if (!Array.isArray(t[k])) invalid(`The backup is incomplete (${k}).`);
  }
  if (typeof t.name !== 'string' || typeof t.stage !== 'string' || typeof t.scoringMode !== 'string') invalid('The backup is incomplete.');
  const ids = [t.id, ...t.teams.flatMap((tm) => [tm.id, ...(tm.players ?? []).map((p) => p.id)]), ...t.matches.map((m) => m.id)];
  if (!ids.every(isUuid)) invalid('The backup contains unexpected identifiers.');
  if (!Array.isArray(x.audit) || !Array.isArray(x.events)) invalid('The backup is missing its history.');
  return x as Backup;
}

export interface RestoreResult {
  tournamentId: string;
  replayed: boolean;
}

/**
 * Rebuilds a backup as a new tournament with fresh identifiers, in one atomic batch.
 * Every table constraint and trigger applies, so an inconsistent file is rejected whole.
 */
export async function restoreBackup(db: D1Database, raw: unknown, idempotencyKey: string): Promise<RestoreResult> {
  const prior = await findMutation(db, idempotencyKey);
  if (prior) {
    if (prior.command_type !== 'RestoreBackup') throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
    return { tournamentId: prior.tournament_id, replayed: true };
  }

  const backup = checkBackup(raw);
  const original = backup.tournament;
  if (await activeTournament(db, original.kind)) {
    throw new HttpError(409, 'ACTIVE_EXISTS', 'A tournament is still open. Archive it first (More → Danger zone), then restore.');
  }

  // Fresh identifiers, so the restored copy can sit alongside the archived original.
  const map = new Map<string, string>();
  const ids = [original.id, ...original.teams.flatMap((t) => [t.id, ...t.players.map((p) => p.id)]), ...original.matches.map((m) => m.id)];
  for (const id of ids) map.set(id.toLowerCase(), crypto.randomUUID());
  const remap = <T>(v: T): T => JSON.parse(JSON.stringify(v).replace(UUID, (u) => map.get(u.toLowerCase()) ?? u)) as T;

  const restored: TournamentState = remap(original);
  restored.archivedAt = null;
  restored.version = 0;
  // Keep a confirmed-standings state confirmed (the fingerprint includes identifiers).
  restored.standingsConfirmedHash =
    original.standingsConfirmedHash !== null && original.standingsConfirmedHash === standingsFingerprint(original) ? standingsFingerprint(restored) : null;
  try {
    buildView(restored);
  } catch {
    invalid('The backup could not be read as a tournament.');
  }

  const now = new Date().toISOString();
  const empty: TournamentState = { ...restored, teams: [], matches: [], tiebreaks: [], plateEntries: [], version: 0 };
  const audit = remap(backup.audit);
  const events = remap(backup.events);
  const statements = [
    ...insertTournamentStatements(db, empty),
    ...buildPersistBatch(db, {
      before: empty,
      after: restored,
      audit: [] as ResultAuditEntry[],
      events: [{ type: 'restored_from_backup', payload: { exportedAt: backup.exportedAt, originalId: original.id } }],
      actor: 'organiser',
      now,
      idempotencyKey,
      commandType: 'RestoreBackup',
      response: { outcome: { restoredFrom: backup.exportedAt }, version: 1 },
    }),
    // Earlier history, kept with its original times.
    ...audit.map((a) =>
      db
        .prepare('INSERT INTO result_audit (tournament_id, match_id, action, old_a, old_b, new_a, new_b, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(restored.id, a.matchId, a.action, a.oldA, a.oldB, a.newA, a.newB, a.reason, a.actor, a.createdAt),
    ),
    ...events.map((e) =>
      db
        .prepare('INSERT INTO event_log (tournament_id, type, payload, actor, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(restored.id, e.type, JSON.stringify(e.payload ?? {}), e.actor, e.createdAt),
    ),
  ];
  try {
    await db.batch(statements);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (msg.includes('tournaments.kind') || msg.includes('tournaments_one_active_per_kind') || (msg.includes('UNIQUE') && msg.includes('kind'))) {
      throw new HttpError(409, 'ACTIVE_EXISTS', 'A tournament is still open. Archive it first (More → Danger zone), then restore.');
    }
    if (msg.includes('mutations.idempotency_key')) return { tournamentId: (await findMutation(db, idempotencyKey))!.tournament_id, replayed: true };
    console.error('Restore failed', msg);
    invalid('The backup could not be restored: its data is inconsistent. Nothing was changed.');
  }
  return { tournamentId: restored.id, replayed: false };
}
