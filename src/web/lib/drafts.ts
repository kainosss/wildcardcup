// Unsaved score drafts, kept in localStorage so a failed or interrupted save
// survives refresh. A draft is never shown as a result: it is a pending entry.
// The idempotency key travels with it, so retrying after a lost response can
// only ever resolve to the one result the server already has.

export interface ScoreDraft {
  tournamentId: string;
  matchId: string;
  scoreA: number;
  scoreB: number;
  expectedRevision: number;
  idempotencyKey: string;
  reason: string | null;
  status: 'saving' | 'failed';
  error: string | null;
  updatedAt: string;
}

const PREFIX = 'wcc.drafts.v1.';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Drafts are scoped to one tournament id; demo and live never share a key. */
export function loadDrafts(tournamentId: string): Record<string, ScoreDraft> {
  const raw = storage()?.getItem(PREFIX + tournamentId);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, ScoreDraft>;
    const out: Record<string, ScoreDraft> = {};
    for (const [id, d] of Object.entries(parsed)) {
      if (d && d.tournamentId === tournamentId && d.matchId === id && typeof d.idempotencyKey === 'string') {
        // A draft left "saving" by a closed tab is unknown: treat it as failed so it is retried, not trusted.
        out[id] = { ...d, status: 'failed', error: d.status === 'saving' ? 'Save was interrupted. Retry to check it.' : d.error };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveDrafts(tournamentId: string, drafts: Record<string, ScoreDraft>): void {
  const s = storage();
  if (!s) return;
  if (Object.keys(drafts).length === 0) s.removeItem(PREFIX + tournamentId);
  else s.setItem(PREFIX + tournamentId, JSON.stringify(drafts));
}

/** Removes drafts belonging to tournaments that are no longer active (archived or replaced). */
export function pruneOtherTournaments(activeIds: string[]): void {
  const s = storage();
  if (!s) return;
  const keep = new Set(activeIds.map((id) => PREFIX + id));
  for (let i = s.length - 1; i >= 0; i--) {
    const k = s.key(i);
    if (k && k.startsWith(PREFIX) && !keep.has(k)) s.removeItem(k);
  }
}
