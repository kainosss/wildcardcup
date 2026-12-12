import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/server/env';

export const ORIGIN = 'https://cup.example.org';

export const app = createApp();
export const testEnv = env as unknown as Env;

export interface CallOptions {
  headers?: Record<string, string>;
  origin?: string;
}

export async function call(method: string, path: string, body?: unknown, opts: CallOptions = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== undefined) headers['Content-Type'] ??= 'application/json';
  const res = await app(
    new Request(`${opts.origin ?? ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    testEnv,
  );
  const text = await res.text();
  const type = res.headers.get('Content-Type') ?? '';
  return { status: res.status, headers: res.headers, text, body: text && type.includes('json') ? JSON.parse(text) : null };
}

let keySeq = 0;
export const newKey = () => `test-${Date.now().toString(36)}-${(++keySeq).toString(36)}`;

export async function command(tournamentId: string, cmd: Record<string, unknown>, key = newKey()) {
  return call('POST', `/api/admin/tournaments/${tournamentId}/commands`, { idempotencyKey: key, command: cmd });
}

export async function ok(tournamentId: string, cmd: Record<string, unknown>, key?: string) {
  const r = await command(tournamentId, cmd, key);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

export async function createTournament(kind: 'live' | 'demo' = 'live') {
  const r = await call('POST', '/api/admin/tournaments', { kind });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.state.id as string;
}

export async function registerTeams(id: string, n = 16, prefix = 'P') {
  for (let i = 0; i < n; i++) await ok(id, { type: 'CreateTeam', player1: `${prefix}${i}a`, player2: `${prefix}${i}b` });
}

export async function toPoolPlay(id: string) {
  await registerTeams(id);
  await ok(id, { type: 'GeneratePools' });
  return ok(id, { type: 'ConfirmPools' });
}

export async function getState(id: string) {
  const r = await call('GET', `/api/admin/tournaments/${id}`);
  expect(r.status).toBe(200);
  return r.body as { state: import('../../src/engine').TournamentState; view: import('../../src/engine').TournamentView };
}

export async function count(sql: string, ...binds: unknown[]) {
  const r = await testEnv.DB.prepare(sql).bind(...binds).first<{ n: number }>();
  return Number(r?.n ?? 0);
}
