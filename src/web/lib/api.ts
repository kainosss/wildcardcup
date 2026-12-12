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
    });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    // Not our API answering (a captive Wi-Fi page, a proxy error…): the outcome is unknown.
    throw new NetworkError('The server sent an unexpected response. Your entry is kept on this phone.');
  }
  if (!res.ok) {
    const err = (parsed as { error?: ApiErrorBody })?.error ?? { code: 'HTTP_' + res.status, message: `Request failed (${res.status}).` };
    throw new ApiError(res.status, err);
  }
  return parsed as T;
}

export const api = {
  tournaments: () => request<{ tournaments: TournamentSummary[] }>('GET', '/api/admin/tournaments').then((r) => r.tournaments),
  create: (kind: 'live' | 'demo', name?: string) => request<Loaded>('POST', '/api/admin/tournaments', { kind, name }),
  load: (id: string) => request<Loaded>('GET', `/api/admin/tournaments/${encodeURIComponent(id)}`),
  command: (id: string, command: Command, idempotencyKey: string) =>
    request<CommandResult>('POST', `/api/admin/tournaments/${encodeURIComponent(id)}/commands`, { idempotencyKey, command }),
  practice: (id: string, action: string, idempotencyKey: string) =>
    request<CommandResult>('POST', `/api/admin/tournaments/${encodeURIComponent(id)}/demo`, { idempotencyKey, action }),
  resetPractice: (idempotencyKey: string) => request<Loaded>('POST', '/api/admin/demo/reset', { idempotencyKey }),
  restore: (backup: unknown, idempotencyKey: string) => request<Loaded & { replayed: boolean }>('POST', '/api/admin/restore', { idempotencyKey, backup }),
  exportUrl: (id: string, format: 'json' | 'csv') => `/api/admin/tournaments/${encodeURIComponent(id)}/export.${format}`,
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
