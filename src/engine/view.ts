// Derived, read-only views for the dashboard and public page.

import { courtBoard, type CourtCard } from './courts';
import {
  championshipMatches,
  currentPlateMatches,
  frozenCompetitions,
  grandFinalReadiness,
  isFinalsStage,
  isReady,
  plateEligible,
  plateEntrants,
  plateRoundName,
  plateSeeding,
  qualifier,
  type GrandFinalReadiness,
} from './knockout';
import { tournamentResults, type TournamentResults } from './results';
import { computePoolStandings, standingsConfirmed, type PoolStandings, type TieGroup } from './standings';
import { registrationProgress, type RegistrationProgress } from './teams';
import {
  COURT_COUNT,
  POOL_ROUNDS,
  POOLS,
  type EngineContext,
  type PlateChoice,
  type PlateStatus,
  type PoolId,
  type TournamentKind,
  type TournamentState,
} from './types';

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
  finals: FinalsView | null;
}

export interface PlateCandidate {
  teamId: string;
  pool: PoolId;
  position: number;
  wins: number;
  diff: number;
  pointsFor: number;
  choice: PlateChoice | null;
}

export interface FinalsView {
  /** Current qualifier for each championship place (null while a tie decides it). */
  qualifiers: Record<'A1' | 'A2' | 'B1' | 'B2', string | null>;
  /** A bracket waits while an unresolved tie decides one of its places. */
  frozen: { championship: boolean; plate: boolean };
  championshipMatchIds: string[];
  grandFinal: GrandFinalReadiness;
  plate: {
    status: PlateStatus;
    enabled: boolean;
    /** Eliminated teams that may enter (or have entered), in seeding order. */
    candidates: PlateCandidate[];
    entrants: number;
    /** Entrant team ids by seed (index 0 = seed 1). */
    seeds: string[];
    seedTies: TieGroup[];
    byes: string[];
    rounds: { round: number; name: string; matchIds: string[] }[];
    readyMatchIds: string[];
    /** True once a Plate match has begun or been played. */
    started: boolean;
  };
  results: TournamentResults;
}

export function buildFinalsView(state: TournamentState): FinalsView | null {
  if (!isFinalsStage(state.stage)) return null;
  const q = (pool: PoolId, place: number) => {
    const s = qualifier(state, pool, place);
    return s.kind === 'team' ? s.teamId : null;
  };
  const choices = new Map(state.plateEntries.map((e) => [e.teamId, e.choice]));
  const eligible = plateEligible(state);
  const entrants = plateEntrants(state);
  // Show eligible teams plus any entrant who has since withdrawn, so the bracket stays explicable.
  const shown = [...eligible, ...entrants.filter((e) => !eligible.some((x) => x.teamId === e.teamId))];
  const seeding = plateSeeding(state, entrants);
  const plate = state.plateStatus === 'active' ? currentPlateMatches(state) : [];
  const rounds = [...new Set(plate.map((m) => m.round))].sort((a, b) => a - b);
  const last = rounds.length ? rounds[rounds.length - 1]! : 0;
  const firstRoundSeeds = new Set(plate.filter((m) => m.round === 1).flatMap((m) => [m.sourceA, m.sourceB]));
  return {
    qualifiers: { A1: q('A', 1), A2: q('A', 2), B1: q('B', 1), B2: q('B', 2) },
    frozen: frozenCompetitions(state),
    championshipMatchIds: championshipMatches(state).map((m) => m.id),
    grandFinal: grandFinalReadiness(state),
    plate: {
      status: state.plateStatus,
      enabled: state.plateEnabled,
      candidates: shown.map((r) => ({
        teamId: r.teamId,
        pool: r.pool,
        position: r.position,
        wins: r.wins,
        diff: r.diff,
        pointsFor: r.pointsFor,
        choice: choices.get(r.teamId) ?? null,
      })),
      entrants: plate.length > 0 ? entrants.length : 0,
      seeds: seeding.order.map((r) => r.teamId),
      seedTies: seeding.ties,
      byes: plate.length > 0 ? seeding.order.filter((_, i) => !firstRoundSeeds.has(`S:${i + 1}`)).map((r) => r.teamId) : [],
      rounds: rounds.map((round) => ({
        round,
        name: plateRoundName(2 ** (last - round + 1)),
        matchIds: plate.filter((m) => m.round === round).map((m) => m.id),
      })),
      readyMatchIds: plate.filter(isReady).map((m) => m.id),
      started: plate.some((m) => m.status === 'in_progress' || (m.status === 'completed' && m.resultType === 'played')),
    },
    results: tournamentResults(state),
  };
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
    finals: buildFinalsView(state),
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
    plateStatus: 'pending',
    plateGeneration: 0,
    plateEntries: [],
    version: 0,
    createdAt: ctx.now,
    archivedAt: null,
    teams: [],
    matches: [],
    courts: Array.from({ length: COURT_COUNT }, (_, i) => ({ number: i + 1, manualStatus: 'available' as const, note: null })),
    tiebreaks: [],
  };
}
