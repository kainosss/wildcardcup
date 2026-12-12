// Thin client for the organiser API. Distinguishes "the server answered no"
// from "we don't know what happened" (network/timeout), which matters for retries.

import type { Command, TournamentState, TournamentView } from '../../engine';

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

/** The server answered with an error: nothing was applied. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody,
  ) {
    super(body.message);
  }
  get code() {
    return this.body.code;
  }
}

/** No answer (offline, timeout, dropped connection): the outcome is unknown. */
export class NetworkError extends Error {
  constructor(message = 'No connection. Your entry is kept on this phone.') {
    super(message);
  }
}

export interface Loaded {
  state: TournamentState;
  view: TournamentView;
}

export interface CommandResult extends Loaded {
  ok: true;
  replayed: boolean;
  outcome: Record<string, unknown>;
  version: number;
}

export interface TournamentSummary {
  id: string;
  kind: 'live' | 'demo';
  name: string;
  stage: string;
  archivedAt: string | null;
  createdAt: string;
}

const TIMEOUT_MS = 15000;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
      credentials: 'same-origin',
      cache: 'no-store',
      // An expired Access session answers with a redirect to the sign-in page; never follow it silently.
      redirect: 'manual',
    });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new ApiError(401, { code: 'UNAUTHENTICATED', message: 'Your sign-in has expired. Reload to sign in again.' });
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    // An HTML page here usually means Cloudflare Access wants a fresh sign-in.
    if (res.ok || res.status === 302 || res.redirected) throw new ApiError(401, { code: 'UNAUTHENTICATED', message: 'Please sign in again.' });
    throw new NetworkError('The server sent an unexpected response.');
  }
  if (!res.ok) {
    const err = (parsed as { error?: ApiErrorBody })?.error ?? { code: 'HTTP_' + res.status, message: `Request failed (${res.status}).` };
    throw new ApiError(res.status, err);
  }
  return parsed as T;
}

export const api = {
  session: () => request<{ email: string; via: string }>('GET', '/api/admin/session'),
  tournaments: () => request<{ tournaments: TournamentSummary[] }>('GET', '/api/admin/tournaments').then((r) => r.tournaments),
  create: (kind: 'live' | 'demo', name?: string) => request<Loaded>('POST', '/api/admin/tournaments', { kind, name }),
  load: (id: string) => request<Loaded>('GET', `/api/admin/tournaments/${encodeURIComponent(id)}`),
  command: (id: string, command: Command, idempotencyKey: string) =>
    request<CommandResult>('POST', `/api/admin/tournaments/${encodeURIComponent(id)}/commands`, { idempotencyKey, command }),
  audit: (id: string) =>
    request<{ audit: AuditEntry[] }>('GET', `/api/admin/tournaments/${encodeURIComponent(id)}/audit`).then((r) => r.audit),
};

export interface AuditEntry {
  id: number;
  matchId: string;
  action: string;
  oldA: number | null;
  oldB: number | null;
  newA: number | null;
  newB: number | null;
  reason: string | null;
  actor: string;
  createdAt: string;
}

export function newKey(): string {
  return crypto.randomUUID();
}
