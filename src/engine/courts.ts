// Court occupancy and conflict prevention. Shared by pool, championship and plate matches.

import { fail } from './errors';
import { COURT_COUNT, type Court, type Match, type TournamentState } from './types';

export type CourtDisplayStatus = 'available' | 'pool' | 'championship' | 'plate' | 'social' | 'unavailable';

export interface CourtCard {
  number: number;
  status: CourtDisplayStatus;
  manualStatus: Court['manualStatus'];
  note: string | null;
  activeMatchId: string | null;
  /** Scheduled matches waiting for this court, in round order. */
  queuedMatchIds: string[];
}

export function activeMatchOnCourt(matches: readonly Match[], court: number, exceptId?: string): Match | undefined {
  return matches.find((m) => m.status === 'in_progress' && m.court === court && m.id !== exceptId);
}

export function activeMatchForTeam(matches: readonly Match[], teamId: string, exceptId?: string): Match | undefined {
  return matches.find(
    (m) => m.status === 'in_progress' && m.id !== exceptId && (m.teamAId === teamId || m.teamBId === teamId),
  );
}

export function assertValidCourt(court: unknown): asserts court is number {
  if (typeof court !== 'number' || !Number.isInteger(court) || court < 1 || court > COURT_COUNT) {
    fail('INVALID_INPUT', `Court must be a whole number from 1 to ${COURT_COUNT}.`);
  }
}

/** Why a match cannot start right now, or null if it can. */
export function startBlocker(state: TournamentState, match: Match): { code: 'TEAM_BUSY' | 'COURT_OCCUPIED' | 'COURT_UNAVAILABLE' | 'MATCH_NOT_PLAYABLE'; message: string } | null {
  if (match.status !== 'scheduled') return { code: 'MATCH_NOT_PLAYABLE', message: 'Only scheduled matches can be started.' };
  if (!match.teamAId || !match.teamBId) return { code: 'MATCH_NOT_PLAYABLE', message: 'Both teams must be known before the match starts.' };
  if (match.court === null) return { code: 'MATCH_NOT_PLAYABLE', message: 'Assign a court first.' };
  const court = state.courts.find((c) => c.number === match.court);
  if (court && court.manualStatus !== 'available') {
    return { code: 'COURT_UNAVAILABLE', message: `Court ${match.court} is marked ${court.manualStatus}.` };
  }
  if (activeMatchOnCourt(state.matches, match.court, match.id)) {
    return { code: 'COURT_OCCUPIED', message: `Court ${match.court} already has a match in progress.` };
  }
  for (const teamId of [match.teamAId, match.teamBId]) {
    if (activeMatchForTeam(state.matches, teamId, match.id)) {
      return { code: 'TEAM_BUSY', message: 'A team in this match is already playing on another court.' };
    }
  }
  return null;
}

export function courtBoard(state: TournamentState): CourtCard[] {
  return state.courts
    .slice()
    .sort((a, b) => a.number - b.number)
    .map((c) => {
      const active = activeMatchOnCourt(state.matches, c.number);
      let status: CourtDisplayStatus;
      if (active) status = active.competition;
      else if (c.manualStatus !== 'available') status = c.manualStatus;
      else status = 'available';
      const queued = state.matches
        .filter((m) => m.status === 'scheduled' && m.court === c.number)
        .sort((a, b) => a.round - b.round)
        .map((m) => m.id);
      return { number: c.number, status, manualStatus: c.manualStatus, note: c.note, activeMatchId: active?.id ?? null, queuedMatchIds: queued };
    });
}

/** Invariant check used by tests and as a final guard after every command. */
export function assertNoConflicts(matches: readonly Match[]): void {
  const courts = new Set<number>();
  const teams = new Set<string>();
  for (const m of matches) {
    if (m.status !== 'in_progress') continue;
    if (m.court !== null) {
      if (courts.has(m.court)) throw new Error(`Invariant violated: two active matches on court ${m.court}`);
      courts.add(m.court);
    }
    for (const t of [m.teamAId, m.teamBId]) {
      if (!t) continue;
      if (teams.has(t)) throw new Error(`Invariant violated: team ${t} in two active matches`);
      teams.add(t);
    }
  }
}
