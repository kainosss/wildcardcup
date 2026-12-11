// Derived, read-only views for the dashboard and public page.

import { courtBoard, type CourtCard } from './courts';
import { computePoolStandings, standingsConfirmed, type PoolStandings } from './standings';
import { registrationProgress, type RegistrationProgress } from './teams';
import { COURT_COUNT, POOL_ROUNDS, POOLS, type EngineContext, type TournamentKind, type TournamentState } from './types';

export interface RoundProgress {
  currentRound: number | null;
  totalRounds: number;
  recorded: number; // results recorded in the current round
  matchesInRound: number;
  canStartNextRound: boolean;
  nextRound: number | null;
  outstandingMatchIds: string[];
}

export interface TournamentProgress {
  poolMatchesCompleted: number;
  poolMatchesTotal: number;
}

export interface TournamentView {
  registration: RegistrationProgress;
  round: RoundProgress;
  progress: TournamentProgress;
  courts: CourtCard[];
  standings: PoolStandings[];
  standingsConfirmed: boolean;
}

export function roundProgress(state: TournamentState): RoundProgress {
  const current = state.currentRound;
  const inRound = current === null ? [] : state.matches.filter((m) => m.competition === 'pool' && m.round === current);
  const outstanding = inRound.filter((m) => m.status !== 'completed');
  const roundDone = current === null || outstanding.length === 0;
  const hasNext = (current ?? 0) < POOL_ROUNDS;
  return {
    currentRound: current,
    totalRounds: POOL_ROUNDS,
    recorded: inRound.length - outstanding.length,
    matchesInRound: inRound.length,
    canStartNextRound: state.stage === 'pool_play' && roundDone && hasNext,
    nextRound: hasNext ? (current ?? 0) + 1 : null,
    outstandingMatchIds: outstanding.map((m) => m.id),
  };
}

export function buildView(state: TournamentState): TournamentView {
  const pool = state.matches.filter((m) => m.competition === 'pool');
  return {
    registration: registrationProgress(state.teams),
    round: roundProgress(state),
    progress: { poolMatchesCompleted: pool.filter((m) => m.status === 'completed').length, poolMatchesTotal: pool.length },
    courts: courtBoard(state),
    standings: state.teams.some((t) => t.pool) ? POOLS.map((p) => computePoolStandings(state, p)) : [],
    standingsConfirmed: standingsConfirmed(state),
  };
}

/** A fresh tournament in the registration stage with the fixed default format. */
export function newTournament(ctx: EngineContext, kind: TournamentKind, name = 'The Wildcard Cup'): TournamentState {
  return {
    id: ctx.newId(),
    kind,
    name,
    eventDate: null,
    stage: 'registration',
    scoringMode: 'first_to_11',
    currentRound: null,
    standingsConfirmedHash: null,
    publicVisible: kind === 'live',
    plateEnabled: true,
    version: 0,
    createdAt: ctx.now,
    archivedAt: null,
    teams: [],
    matches: [],
    courts: Array.from({ length: COURT_COUNT }, (_, i) => ({ number: i + 1, manualStatus: 'available' as const, note: null })),
    tiebreaks: [],
  };
}
