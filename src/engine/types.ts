// Core tournament types. Pure data: no I/O, no framework imports.

export const TEAM_COUNT = 16;
export const POOL_SIZE = 8;
export const POOL_ROUNDS = 7;
export const COURT_COUNT = 8;
export const POOLS = ['A', 'B'] as const;
export const POOL_COURTS: Record<PoolId, readonly number[]> = { A: [1, 2, 3, 4], B: [5, 6, 7, 8] };
export const MAX_NAME_LENGTH = 40;
export const FORFEIT_WIN_SCORE = 11;

export type PoolId = (typeof POOLS)[number];
export type TournamentKind = 'live' | 'demo';
export type ScoringMode = 'first_to_11' | 'win_by_2';

export type Stage =
  | 'registration'
  | 'pool_draw'
  | 'pool_play'
  | 'standings_review'
  | 'finals'
  | 'grand_final'
  | 'completed';

export type Competition = 'pool' | 'championship' | 'plate';
export type MatchStatus = 'scheduled' | 'in_progress' | 'completed' | 'void';
export type ResultType = 'played' | 'forfeit';
export type CourtManualStatus = 'available' | 'social' | 'unavailable';
/** pending: participation not decided yet; active: bracket generated; skipped: not held; closed: ended early by the organiser. */
export type PlateStatus = 'pending' | 'active' | 'skipped' | 'closed';
export type PlateChoice = 'entered' | 'social' | 'withdrawn';

export interface PlateEntry {
  teamId: string;
  choice: PlateChoice;
}

export interface Player {
  id: string;
  slot: 1 | 2;
  displayName: string;
  nameKey: string;
}

export interface Team {
  id: string;
  number: number; // 1–16, the visible team ID
  name: string | null;
  pool: PoolId | null;
  poolSlot: number | null; // 1–8, order used by the round robin
  withdrawnAt: string | null;
  withdrawalReason: string | null;
  /** True when the team withdrew after the finals were generated: its pool standing is kept as earned. */
  withdrawnInFinals?: boolean;
  players: [Player, Player];
}

export interface Match {
  id: string;
  competition: Competition;
  slot: string; // stable identifier, e.g. "A-R3-M2"
  pool: PoolId | null;
  round: number;
  teamAId: string | null;
  teamBId: string | null;
  court: number | null;
  status: MatchStatus;
  scoreA: number | null;
  scoreB: number | null;
  winnerTeamId: string | null;
  resultType: ResultType | null;
  revision: number;
  updatedAt: string;
  /**
   * Knockout matches only: where each side comes from.
   * "Q:A1" pool qualifier, "S:3" Plate seed, "W:<slot>" / "L:<slot>" winner / loser of another match.
   */
  sourceA?: string | null;
  sourceB?: string | null;
}

export interface Court {
  number: number;
  manualStatus: CourtManualStatus;
  note: string | null;
}

export interface TiebreakResolution {
  context: string; // "pool:A" | "pool:B"
  groupKey: string;
  orderedTeamIds: string[];
  createdAt: string;
}

export interface TournamentState {
  id: string;
  kind: TournamentKind;
  name: string;
  eventDate: string | null;
  stage: Stage;
  scoringMode: ScoringMode;
  currentRound: number | null;
  standingsConfirmedHash: string | null;
  publicVisible: boolean;
  plateEnabled: boolean;
  plateStatus: PlateStatus;
  /** Increments each time the Plate bracket is (re)built, so slots stay unique. */
  plateGeneration: number;
  plateEntries: PlateEntry[];
  version: number;
  createdAt: string;
  archivedAt: string | null;
  teams: Team[];
  matches: Match[];
  courts: Court[];
  tiebreaks: TiebreakResolution[];
}

/** Score audit entry emitted by the engine; persisted append-only. */
export interface ResultAuditEntry {
  matchId: string;
  action: 'entered' | 'corrected' | 'forfeited' | 'forfeit_reverted' | 'voided';
  oldA: number | null;
  oldB: number | null;
  newA: number | null;
  newB: number | null;
  reason: string | null;
}

/** Structural event emitted by the engine; persisted append-only. */
export interface TournamentEvent {
  type: string;
  payload: Record<string, unknown>;
}

/** Injected side-effect sources so the engine stays deterministic and testable. */
export interface EngineContext {
  now: string; // ISO timestamp
  newId: () => string;
  randomInt: (maxExclusive: number) => number;
}
