import { beforeEach, describe, expect, it } from 'vitest';
import { loadDrafts, pruneOtherTournaments, saveDrafts, type ScoreDraft } from '../../src/web/lib/drafts';

class MemoryStorage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const draft = (over: Partial<ScoreDraft> = {}): ScoreDraft => ({
  tournamentId: 't1',
  matchId: 'm1',
  scoreA: 11,
  scoreB: 7,
  expectedRevision: 0,
  idempotencyKey: 'key-123456',
  reason: null,
  status: 'failed',
  error: 'No connection',
  updatedAt: '2026-12-12T10:00:00Z',
  ...over,
});

beforeEach(() => {
  (globalThis as unknown as { window: unknown }).window = { localStorage: new MemoryStorage() };
});

describe('score drafts', () => {
  it('round-trips per tournament and keeps the idempotency key', () => {
    saveDrafts('t1', { m1: draft() });
    expect(loadDrafts('t1')).toEqual({ m1: draft() });
    expect(loadDrafts('t2')).toEqual({});
  });

  it('treats a draft left "saving" by a closed tab as failed, never as saved', () => {
    saveDrafts('t1', { m1: draft({ status: 'saving', error: null }) });
    const d = loadDrafts('t1').m1!;
    expect(d.status).toBe('failed');
    expect(d.error).toMatch(/interrupted/);
    expect(d.idempotencyKey).toBe('key-123456');
  });

  it('ignores drafts that belong to another tournament or are malformed', () => {
    window.localStorage.setItem('wcc.drafts.v1.t1', JSON.stringify({ m1: draft({ tournamentId: 't2' }), m2: draft({ matchId: 'x' }), m3: null }));
    expect(loadDrafts('t1')).toEqual({});
    window.localStorage.setItem('wcc.drafts.v1.t1', '{not json');
    expect(loadDrafts('t1')).toEqual({});
  });

  it('removes the key when no drafts remain, and prunes archived tournaments', () => {
    saveDrafts('t1', { m1: draft() });
    saveDrafts('old', { m1: draft({ tournamentId: 'old' }) });
    window.localStorage.setItem('unrelated', 'keep');
    pruneOtherTournaments(['t1']);
    expect(window.localStorage.getItem('wcc.drafts.v1.old')).toBeNull();
    expect(window.localStorage.getItem('unrelated')).toBe('keep');
    saveDrafts('t1', {});
    expect(window.localStorage.getItem('wcc.drafts.v1.t1')).toBeNull();
  });
});
