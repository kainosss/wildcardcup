import { env } from 'cloudflare:workers';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { expect } from 'vitest';
import { createApp } from '../../src/server/app';
import type { Env } from '../../src/server/env';

export const ORIGIN = 'https://cup.example.org';
export const TEAM = 'https://wildcard-test.cloudflareaccess.com';
export const AUD = 'test-aud';
export const ADMIN = 'organiser@example.com';

const keyPair = await generateKeyPair('RS256');
const otherPair = await generateKeyPair('RS256');
const jwk: JWK = { ...(await exportJWK(keyPair.publicKey)), kid: 'k1', alg: 'RS256' };
const jwks = createLocalJWKSet({ keys: [jwk] });

export const app = createApp({ keys: () => jwks });
export const testEnv = env as unknown as Env;

export async function token(opts: { email?: string; aud?: string; iss?: string; exp?: string | number; other?: boolean } = {}) {
  return new SignJWT({ email: opts.email ?? ADMIN })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? TEAM)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(opts.other ? otherPair.privateKey : keyPair.privateKey);
}

let adminToken: string | null = null;

export interface CallOptions {
  auth?: string | null; // JWT; null = none; undefined = valid admin
  headers?: Record<string, string>;
  env?: Partial<Env>;
  origin?: string;
}

export async function call(method: string, path: string, body?: unknown, opts: CallOptions = {}) {
  adminToken ??= await token();
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  const auth = opts.auth === undefined ? adminToken : opts.auth;
  if (auth) headers['Cf-Access-Jwt-Assertion'] = auth;
  if (body !== undefined) headers['Content-Type'] ??= 'application/json';
  const res = await app(
    new Request(`${opts.origin ?? ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    { ...testEnv, ...(opts.env ?? {}) },
  );
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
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
