// Organiser authentication: Cloudflare Access JWT, verified by the Worker itself on
// every admin request (defence in depth — a misconfigured Access policy cannot open writes).

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './env';
import { HttpError } from './http';

export interface Organiser {
  email: string;
  via: 'access' | 'dev';
}

export type KeyResolverFactory = (teamDomain: string) => JWTVerifyGetKey;

const remoteSets = new Map<string, JWTVerifyGetKey>();
export const remoteKeys: KeyResolverFactory = (teamDomain) => {
  let set = remoteSets.get(teamDomain);
  if (!set) {
    set = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`));
    remoteSets.set(teamDomain, set);
  }
  return set;
};

function allowList(env: Env): string[] {
  return (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function isLocalHost(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
}

export async function authenticate(request: Request, env: Env, keys: KeyResolverFactory = remoteKeys): Promise<Organiser> {
  const url = new URL(request.url);

  // Local development only: all three conditions must hold.
  if (env.ENVIRONMENT === 'development' && env.DEV_ADMIN_EMAIL && isLocalHost(url)) {
    return { email: env.DEV_ADMIN_EMAIL.toLowerCase(), via: 'dev' };
  }

  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? '').replace(/\/+$/, '');
  const aud = env.ACCESS_AUD ?? '';
  const admins = allowList(env);
  if (!teamDomain.startsWith('https://') || !aud || admins.length === 0) {
    // Fail closed: never allow writes when authentication is not configured.
    throw new HttpError(503, 'AUTH_NOT_CONFIGURED', 'Organiser authentication is not configured.');
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Organiser sign-in required.');

  let email: unknown;
  try {
    const { payload } = await jwtVerify(token, keys(teamDomain), {
      issuer: teamDomain,
      audience: aud,
      algorithms: ['RS256'],
      clockTolerance: 30,
    });
    email = payload.email;
  } catch {
    throw new HttpError(401, 'UNAUTHENTICATED', 'Organiser sign-in is invalid or has expired.');
  }
  if (typeof email !== 'string' || !admins.includes(email.toLowerCase())) {
    throw new HttpError(403, 'FORBIDDEN', 'This account is not an organiser.');
  }
  return { email: email.toLowerCase(), via: 'access' };
}

/** Rejects cross-site writes: a browser always sends Origin on cross-origin POSTs. */
export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) {
    throw new HttpError(403, 'CROSS_ORIGIN', 'Cross-origin requests are not allowed.');
  }
}
