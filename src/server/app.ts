// Request router for the organiser API. There is deliberately no sign-in: the organiser
// is the only user (see docs/PLAN.md, D31). Every write is still validated, idempotent,
// version-guarded and checked by the database, and cross-site writes are refused.

import { DEMO_ACTIONS, EngineError, newTournament, buildView, runDemoAction, type DemoAction, type TournamentKind } from '../engine';
import { exportBackup, fileStem, restoreBackup, resultsCsv } from './backup';
import type { Env } from './env';
import { CommandFailed, executeChange, executeCommand } from './executor';
import { HttpError, assertSameOrigin, errorResponse, json, readJson, withSecurityHeaders } from './http';
import { activeTournament, insertTournament, listAudit, listTournaments, loadState } from './repo';
import { parseCommand, parseIdempotencyKey } from './validate';

const ID = '([A-Za-z0-9-]{1,64})';
const TOURNAMENT = new RegExp(`^/api/admin/tournaments/${ID}$`);
const COMMANDS = new RegExp(`^/api/admin/tournaments/${ID}/commands$`);
const AUDIT = new RegExp(`^/api/admin/tournaments/${ID}/audit$`);
const EXPORT = new RegExp(`^/api/admin/tournaments/${ID}/export\\.(json|csv)$`);
const DEMO = new RegExp(`^/api/admin/tournaments/${ID}/demo$`);

const MAX_BACKUP_BYTES = 4 * 1024 * 1024;

export function createApp() {
  return async function handle(request: Request, env: Env): Promise<Response> {
    try {
      return withSecurityHeaders(await route(request, env));
    } catch (e) {
      return withSecurityHeaders(toErrorResponse(e));
    }
  };
}

async function createTournament(db: D1Database, kind: TournamentKind, name?: string) {
  const t = newTournament({ now: new Date().toISOString(), newId: () => crypto.randomUUID(), randomInt: () => 0 }, kind, name ?? (kind === 'demo' ? 'Practice Cup' : 'The Wildcard Cup'));
  try {
    await insertTournament(db, t);
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) {
      throw new HttpError(409, 'ACTIVE_EXISTS', kind === 'demo' ? 'Practice data already exists.' : 'A tournament is already open. Archive it first.');
    }
    throw e;
  }
  return t;
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (path === '/api/health') return json({ ok: true });
  if (!path.startsWith('/api/admin/')) return errorResponse(404, 'NOT_FOUND', 'Not found.');
  if (method !== 'GET' && method !== 'HEAD') assertSameOrigin(request);

  if (path === '/api/admin/tournaments') {
    if (method === 'GET') return json({ ok: true, tournaments: await listTournaments(env.DB) });
    if (method === 'POST') {
      const body = (await readJson(request)) as { kind?: unknown; name?: unknown };
      const kind = body?.kind;
      if (kind !== 'live' && kind !== 'demo') throw new HttpError(422, 'INVALID_INPUT', 'kind must be "live" or "demo".');
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : undefined;
      const t = await createTournament(env.DB, kind, name);
      return json({ ok: true, state: t, view: buildView(t) }, 201);
    }
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
  }

  // Restore a JSON backup as a new tournament (never overwrites anything).
  if (path === '/api/admin/restore' && method === 'POST') {
    const body = (await readJson(request, MAX_BACKUP_BYTES)) as { idempotencyKey?: unknown; backup?: unknown };
    const key = parseIdempotencyKey(body?.idempotencyKey);
    const r = await restoreBackup(env.DB, body?.backup, key);
    const state = (await loadState(env.DB, r.tournamentId))!;
    return json({ ok: true, replayed: r.replayed, state, view: buildView(state) }, r.replayed ? 200 : 201);
  }

  // Practice mode: archive the current practice tournament (kept, not deleted) and start a fresh one.
  if (path === '/api/admin/demo/reset' && method === 'POST') {
    const body = (await readJson(request)) as { idempotencyKey?: unknown };
    const key = parseIdempotencyKey(body?.idempotencyKey);
    const current = await activeTournament(env.DB, 'demo');
    if (current) {
      const s = (await loadState(env.DB, current.id))!;
      await executeCommand(env.DB, current.id, { type: 'ArchiveTournament', confirmName: s.name }, `${key}-archive`);
    }
    let t;
    try {
      t = await createTournament(env.DB, 'demo');
    } catch (e) {
      // A repeated reset request: the fresh practice tournament already exists.
      const again = await activeTournament(env.DB, 'demo');
      if (!(e instanceof HttpError) || !again) throw e;
      t = (await loadState(env.DB, again.id))!;
    }
    return json({ ok: true, state: t, view: buildView(t) }, 201);
  }

  let m = path.match(TOURNAMENT);
  if (m && method === 'GET') {
    const state = await loadState(env.DB, m[1]!);
    if (!state) throw new HttpError(404, 'NOT_FOUND', 'Tournament not found.');
    return json({ ok: true, state, view: buildView(state) });
  }

  m = path.match(COMMANDS);
  if (m && method === 'POST') {
    const body = (await readJson(request)) as { idempotencyKey?: unknown; command?: unknown };
    const key = parseIdempotencyKey(body?.idempotencyKey);
    const command = parseCommand(body?.command);
    return json(await executeCommand(env.DB, m[1]!, command, key));
  }

  m = path.match(DEMO);
  if (m && method === 'POST') {
    const body = (await readJson(request)) as { idempotencyKey?: unknown; action?: unknown };
    const key = parseIdempotencyKey(body?.idempotencyKey);
    const action = body?.action;
    if (typeof action !== 'string' || !(DEMO_ACTIONS as readonly string[]).includes(action)) {
      throw new HttpError(422, 'INVALID_INPUT', `action must be one of ${DEMO_ACTIONS.join(', ')}.`);
    }
    return json(
      await executeChange(env.DB, m[1]!, `Demo:${action}`, key, (state, ctx) => {
        // The isolation rule: practice tools never run against the real tournament.
        if (state.kind !== 'demo') throw new HttpError(403, 'DEMO_ONLY', 'Practice tools only work in practice mode.');
        const run = runDemoAction(state, action as DemoAction, ctx);
        return {
          state: run.state,
          audit: run.audit,
          events: run.events.length ? [...run.events, { type: 'practice_simulated', payload: { action, steps: run.steps } }] : [],
          outcome: { action, steps: run.steps, stoppedBy: run.stoppedBy },
          changed: run.steps > 0,
        };
      }),
    );
  }

  m = path.match(EXPORT);
  if (m && method === 'GET') {
    const backup = await exportBackup(env.DB, m[1]!);
    const stem = fileStem(backup.tournament, backup.exportedAt);
    if (m[2] === 'json') {
      return new Response(JSON.stringify(backup, null, 1), {
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${stem}-backup.json"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return new Response(resultsCsv(backup.tournament), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${stem}-results.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  m = path.match(AUDIT);
  if (m && method === 'GET') return json({ ok: true, audit: await listAudit(env.DB, m[1]!) });

  return errorResponse(404, 'NOT_FOUND', 'Not found.');
}

const ENGINE_STATUS: Partial<Record<EngineError['code'], number>> = {
  INVALID_INPUT: 422,
  INVALID_SCORE: 422,
  NOT_FOUND: 404,
};

function toErrorResponse(e: unknown): Response {
  if (e instanceof HttpError) return errorResponse(e.status, e.code, e.message);
  if (e instanceof CommandFailed) return errorResponse(ENGINE_STATUS[e.error.code] ?? 409, e.error.code, e.error.message, e.error.details);
  console.error('Unhandled error', e);
  return errorResponse(500, 'INTERNAL', 'Something went wrong. Nothing was saved unless confirmed.');
}
