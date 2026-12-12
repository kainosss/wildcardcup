// Runs one organiser command: idempotency lookup → load → engine → guarded atomic batch.

import { apply, buildView, cryptoRandomInt, EngineError, type Command, type CommandResult as EngineResult, type EngineContext, type TournamentState } from '../engine';
import { HttpError } from './http';
import { buildPersistBatch, findMutation, loadState } from './repo';

export interface CommandResponse {
  ok: true;
  /** True when this request repeated an idempotency key that had already been applied. */
  replayed: boolean;
  outcome: Record<string, unknown>;
  version: number;
  state: TournamentState;
  view: ReturnType<typeof buildView>;
}

export class CommandFailed extends Error {
  constructor(readonly error: EngineError) {
    super(error.message);
  }
}

// Writes are serialised by the tournament version. Under contention each request
// re-reads and retries with a short jittered backoff; ample for one organiser and a
// handful of devices, and a request still never applies twice.
const MAX_ATTEMPTS = 12;
const backoff = (attempt: number) => new Promise((r) => setTimeout(r, Math.min(200, 5 * 2 ** attempt) * (0.5 + Math.random())));

export const ACTOR = 'organiser';

export function executeCommand(
  db: D1Database,
  tournamentId: string,
  command: Command,
  idempotencyKey: string,
  newId: () => string = () => crypto.randomUUID(),
): Promise<CommandResponse> {
  return executeChange(db, tournamentId, command.type, idempotencyKey, (state, ctx) => apply(state, command, ctx), newId);
}

/**
 * Applies a change produced by the pure engine (one command, or a practice-mode run of
 * several) and persists it as ONE atomic, idempotent, version-guarded batch.
 */
export async function executeChange(
  db: D1Database,
  tournamentId: string,
  commandType: string,
  idempotencyKey: string,
  change: (state: TournamentState, ctx: EngineContext) => Pick<EngineResult, 'state' | 'audit' | 'events' | 'outcome' | 'changed'>,
  newId: () => string = () => crypto.randomUUID(),
): Promise<CommandResponse> {
  const actor = ACTOR;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (attempt > 1) await backoff(attempt);
    // 1. Already applied? Return the original outcome (never apply twice).
    const prior = await findMutation(db, idempotencyKey);
    if (prior) {
      if (prior.tournament_id !== tournamentId || prior.command_type !== commandType) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'This request key was already used for a different action.');
      }
      const stored = JSON.parse(prior.response ?? '{}') as { outcome?: Record<string, unknown>; version?: number };
      const state = await mustLoad(db, tournamentId);
      return { ok: true, replayed: true, outcome: stored.outcome ?? {}, version: stored.version ?? state.version, state, view: buildView(state) };
    }

    // 2. Load a consistent snapshot and apply the command in the pure engine.
    const before = await mustLoad(db, tournamentId);
    const now = new Date().toISOString();
    let result;
    try {
      result = change(before, { now, newId, randomInt: cryptoRandomInt });
    } catch (e) {
      if (e instanceof EngineError) throw new CommandFailed(e);
      throw e;
    }
    if (!result.changed) {
      return { ok: true, replayed: false, outcome: result.outcome, version: before.version, state: before, view: buildView(before) };
    }

    // 3. Persist atomically. The batch aborts as a whole on a version conflict or
    //    a duplicate key (a concurrent retry of this same request).
    const after = { ...result.state, version: before.version + 1 };
    const response = { outcome: result.outcome, version: after.version };
    try {
      await db.batch(
        buildPersistBatch(db, {
          before,
          after,
          audit: result.audit,
          events: result.events,
          actor,
          now,
          idempotencyKey,
          commandType,
          response,
        }),
      );
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (msg.includes('VERSION_CONFLICT') || msg.includes('mutations.idempotency_key')) continue; // re-read and retry
      throw e;
    }
    return { ok: true, replayed: false, outcome: result.outcome, version: after.version, state: after, view: buildView(after) };
  }
  throw new HttpError(409, 'CONFLICT', 'The tournament changed while saving. Please try again.');
}

async function mustLoad(db: D1Database, id: string): Promise<TournamentState> {
  const s = await loadState(db, id);
  if (!s) throw new HttpError(404, 'NOT_FOUND', 'Tournament not found.');
  return s;
}
