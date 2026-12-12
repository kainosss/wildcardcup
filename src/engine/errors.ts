export type EngineErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_STAGE'
  | 'NOT_FOUND'
  | 'DUPLICATE_PLAYER'
  | 'TEAM_LIMIT'
  | 'TEAMS_INCOMPLETE'
  | 'MEMBERSHIP_LOCKED'
  | 'SCORING_LOCKED'
  | 'INVALID_SCORE'
  | 'MATCH_NOT_PLAYABLE'
  | 'STALE_MATCH'
  | 'ROUND_INCOMPLETE'
  | 'NO_MORE_ROUNDS'
  | 'TEAM_BUSY'
  | 'COURT_OCCUPIED'
  | 'COURT_UNAVAILABLE'
  | 'UNRESOLVED_TIES'
  | 'POOL_PLAY_INCOMPLETE'
  | 'IMPACT_CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_MISMATCH'
  | 'ARCHIVED'
  | 'GF_NOT_READY'
  | 'GRAND_FINAL_IN_PROGRESS'
  | 'AWAITING_TIE'
  | 'NOTHING_TO_START'
  | 'PLATE_STARTED'
  | 'PLATE_SEED_TIES'
  | 'PLATE_LOCKED'
  | 'MATCH_IN_PROGRESS';

export class EngineError extends Error {
  constructor(
    readonly code: EngineErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}

export function fail(code: EngineErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new EngineError(code, message, details);
}
