// Request router. Public routes are GET-only and contain no write paths; every
// admin route authenticates first, then authorises, then validates input.

import { EngineError, newTournament, buildView, type TournamentKind } from '../engine';
import { assertSameOrigin, authenticate, remoteKeys, type KeyResolverFactory } from './auth';
import type { Env } from './env';
import { CommandFailed, executeCommand } from './executor';
import { HttpError, errorResponse, json, readJson, withSecurityHeaders } from './http';
import { publicSnapshot } from './public';
import { insertTournament, listAudit, listTournaments, loadState } from './repo';
import { parseCommand, parseIdempotencyKey } from './validate';

export interface AppDeps {
  keys: KeyResolverFactory;
}

const ID = '([A-Za-z0-9-]{1,64})';
const TOURNAMENT = new RegExp(`^/api/admin/tournaments/${ID}$`);
const COMMANDS = new RegExp(`^/api/admin/tournaments/${ID}/commands$`);
const AUDIT = new RegExp(`^/api/admin/tournaments/${ID}/audit$`);

export function createApp(deps: AppDeps = { keys: remoteKeys }) {
  return async function handle(request: Request, env: Env): Promise<Response> {
    try {
      return withSecurityHeaders(await route(request, env, deps));
    } catch (e) {
      return withSecurityHeaders(toErrorResponse(e));
    }
  };
}

async function route(request: Request, env: Env, deps: AppDeps): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (path === '/api/health') return json({ ok: true });

  if (path.startsWith('/api/public/') || path === '/api/public') {
    if (method !== 'GET' && method !== 'HEAD') return errorResponse(405, 'METHOD_NOT_ALLOWED', 'The public API is read-only.');
    if (path === '/api/public/snapshot') return publicSnapshot(request, env.DB);
    return errorResponse(404, 'NOT_FOUND', 'Not found.');
  }

  if (path.startsWith('/api/admin/') || path === '/api/admin') {
    const organiser = await authenticate(request, env, deps.keys);
    if (method !== 'GET') assertSameOrigin(request);

    if (path === '/api/admin/session' && method === 'GET') return json({ ok: true, email: organiser.email, via: organiser.via });

    if (path === '/api/admin/tournaments') {
      if (method === 'GET') return json({ ok: true, tournaments: await listTournaments(env.DB) });
      if (method === 'POST') {
        const body = (await readJson(request)) as { kind?: unknown; name?: unknown };
        const kind = body?.kind;
        if (kind !== 'live' && kind !== 'demo') throw new HttpError(422, 'INVALID_INPUT', 'kind must be "live" or "demo".');
        const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : kind === 'demo' ? 'Wildcard Cup Demo' : 'The Wildcard Cup';
        const t = newTournament({ now: new Date().toISOString(), newId: () => crypto.randomUUID(), randomInt: () => 0 }, kind as TournamentKind, name);
        try {
          await insertTournament(env.DB, t);
        } catch (e) {
          if (String((e as Error).message).includes('UNIQUE')) {
            throw new HttpError(409, 'ACTIVE_EXISTS', `An active ${kind} tournament already exists. Archive it first.`);
          }
          throw e;
        }
        return json({ ok: true, state: t, view: buildView(t) }, 201);
      }
      return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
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
      return json(await executeCommand(env.DB, m[1]!, command, key, organiser.email));
    }

    m = path.match(AUDIT);
    if (m && method === 'GET') return json({ ok: true, audit: await listAudit(env.DB, m[1]!) });

    return errorResponse(404, 'NOT_FOUND', 'Not found.');
  }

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
