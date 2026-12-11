import { describe, expect, it } from 'vitest';
import { ADMIN, ORIGIN, call, createTournament, token } from './helpers';

const ADMIN_ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/admin/session'],
  ['GET', '/api/admin/tournaments'],
  ['POST', '/api/admin/tournaments', { kind: 'live' }],
  ['GET', '/api/admin/tournaments/abc'],
  ['POST', '/api/admin/tournaments/abc/commands', { idempotencyKey: 'abcdefgh', command: { type: 'GeneratePools' } }],
  ['GET', '/api/admin/tournaments/abc/audit'],
  ['DELETE', '/api/admin/tournaments/abc'],
  ['GET', '/api/admin/unknown'],
];

describe('organiser authentication', () => {
  it('every admin route rejects requests without an Access token', async () => {
    for (const [method, path, body] of ADMIN_ROUTES) {
      const r = await call(method, path, body, { auth: null });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
  });

  it.each([
    ['a token signed by another key', { other: true }],
    ['the wrong audience', { aud: 'someone-else' }],
    ['the wrong issuer', { iss: 'https://evil.cloudflareaccess.com' }],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 3600 }],
  ])('rejects %s', async (_label, opts) => {
    const r = await call('GET', '/api/admin/session', undefined, { auth: await token(opts) });
    expect(r.status).toBe(401);
  });

  it('rejects garbage tokens', async () => {
    expect((await call('GET', '/api/admin/session', undefined, { auth: 'not.a.jwt' })).status).toBe(401);
  });

  it('rejects valid Access users who are not on the organiser allow-list', async () => {
    const r = await call('GET', '/api/admin/session', undefined, { auth: await token({ email: 'player@example.com' }) });
    expect(r.status).toBe(403);
    for (const [method, path, body] of ADMIN_ROUTES) {
      const w = await call(method, path, body, { auth: await token({ email: 'player@example.com' }) });
      expect(w.status, `${method} ${path}`).toBe(403);
    }
  });

  it('accepts the organiser (email match is case-insensitive)', async () => {
    const r = await call('GET', '/api/admin/session', undefined, { auth: await token({ email: ADMIN.toUpperCase() }) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ email: ADMIN, via: 'access' });
  });

  it('fails closed when Access is not configured', async () => {
    for (const env of [{ ACCESS_AUD: '' }, { ACCESS_TEAM_DOMAIN: '' }, { ADMIN_EMAILS: '' }, { ACCESS_TEAM_DOMAIN: 'http://insecure.example' }]) {
      const r = await call('GET', '/api/admin/session', undefined, { env });
      expect(r.status).toBe(503);
    }
  });

  it('only honours the local development login on localhost in development', async () => {
    const dev = { ENVIRONMENT: 'development', DEV_ADMIN_EMAIL: 'dev@example.com' };
    const local = await call('GET', '/api/admin/session', undefined, { auth: null, env: dev, origin: 'http://localhost:5173' });
    expect(local.body).toMatchObject({ email: 'dev@example.com', via: 'dev' });
    // Same settings on a real hostname, or outside development: no bypass.
    expect((await call('GET', '/api/admin/session', undefined, { auth: null, env: dev })).status).toBe(401);
    for (const ENVIRONMENT of ['production', 'test', 'Development']) {
      const r = await call('GET', '/api/admin/session', undefined, { auth: null, env: { ...dev, ENVIRONMENT }, origin: 'http://localhost:5173' });
      expect(r.status, ENVIRONMENT).toBe(401);
    }
  });

  it('rejects cross-origin and non-JSON writes', async () => {
    const id = await createTournament();
    const cross = await call('POST', `/api/admin/tournaments/${id}/commands`, { idempotencyKey: 'abcdefgh1', command: { type: 'GeneratePools' } }, {
      headers: { Origin: 'https://evil.example' },
    });
    expect(cross.status).toBe(403);
    const sameOrigin = await call('POST', `/api/admin/tournaments/${id}/commands`, { idempotencyKey: 'abcdefgh2', command: { type: 'UpdateSettings', name: 'X' } }, {
      headers: { Origin: ORIGIN },
    });
    expect(sameOrigin.status).toBe(200);
    const form = await call('POST', `/api/admin/tournaments/${id}/commands`, 'x', { headers: { 'Content-Type': 'text/plain' } });
    expect(form.status).toBe(415);
  });
});

describe('public API is read-only', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s on public routes is refused', async (method) => {
    for (const path of ['/api/public/snapshot', '/api/public', '/api/public/anything']) {
      const r = await call(method, path, { anything: true }, { auth: null });
      expect(r.status, `${method} ${path}`).toBe(405);
    }
  });

  it('is reachable without authentication and sends security headers', async () => {
    const r = await call('GET', '/api/health', undefined, { auth: null });
    expect(r.status).toBe(200);
    expect(r.headers.get('X-Frame-Options')).toBe('DENY');
    expect(r.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(r.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(r.headers.get('Cache-Control')).toBe('no-store');
  });
});
