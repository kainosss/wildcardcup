// Application state: which tournament is open, its latest server state, unsaved
// score drafts, and the operations that change them. The server is always the
// source of truth; local state only ever mirrors a confirmed response.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Command, Match } from '../../engine';
import { api, ApiError, NetworkError, newKey, type CommandResult, type Loaded } from './api';
import { loadDrafts, pruneOtherTournaments, saveDrafts, type ScoreDraft } from './drafts';

export type Phase = 'loading' | 'unreachable' | 'setup' | 'ready';
export type Mode = 'live' | 'demo';

const MODE_KEY = 'wcc.mode';
const readMode = (): Mode => {
  try {
    return localStorage.getItem(MODE_KEY) === 'demo' ? 'demo' : 'live';
  } catch {
    return 'live';
  }
};

export interface Toast {
  id: number;
  message: string;
  tone: 'success' | 'error' | 'info';
  action?: { label: string; run: () => void };
}

interface Store {
  phase: Phase;
  /** Which tournament is open: the real one, or practice data. */
  mode: Mode;
  data: Loaded | null;
  drafts: Record<string, ScoreDraft>;
  online: boolean;
  refreshing: boolean;
  toast: Toast | null;
  boot: () => Promise<void>;
  refresh: () => Promise<void>;
  createTournament: (name?: string) => Promise<void>;
  setMode: (mode: Mode) => Promise<void>;
  resetPractice: () => Promise<void>;
  practice: (action: string) => Promise<CommandResult>;
  restoreBackup: (backup: unknown) => Promise<void>;
  run: (command: Command, key: string) => Promise<CommandResult>;
  saveScore: (args: SaveScoreArgs) => Promise<CommandResult>;
  discardDraft: (matchId: string) => void;
  showToast: (t: Omit<Toast, 'id'>) => void;
  dismissToast: () => void;
}

export interface SaveScoreArgs {
  match: Match;
  scoreA: number;
  scoreB: number;
  reason?: string | null;
  confirmImpact?: boolean;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside provider');
  return s;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [mode, setModeState] = useState<Mode>(readMode);
  const modeRef = useRef<Mode>(mode);
  const [data, setData] = useState<Loaded | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ScoreDraft>>({});
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const idRef = useRef<string | null>(null);
  const toastSeq = useRef(0);

  const showToast = useCallback((t: Omit<Toast, 'id'>) => setToast({ ...t, id: ++toastSeq.current }), []);
  const dismissToast = useCallback(() => setToast(null), []);

  const updateDrafts = useCallback((fn: (d: Record<string, ScoreDraft>) => Record<string, ScoreDraft>) => {
    setDrafts((prev) => {
      const next = fn(prev);
      if (idRef.current) saveDrafts(idRef.current, next);
      return next;
    });
  }, []);

  /** Drop drafts the server already has (a "lost response" save that did land). */
  const reconcile = useCallback(
    (loaded: Loaded) => {
      updateDrafts((prev) => {
        const next = { ...prev };
        for (const [matchId, d] of Object.entries(prev)) {
          const m = loaded.state.matches.find((x) => x.id === matchId);
          if (!m) delete next[matchId];
          else if (m.status === 'completed' && m.scoreA === d.scoreA && m.scoreB === d.scoreB) delete next[matchId];
        }
        return next;
      });
    },
    [updateDrafts],
  );

  const accept = useCallback(
    (loaded: Loaded) => {
      setData((prev) => (prev && prev.state.id === loaded.state.id && prev.state.version > loaded.state.version ? prev : loaded));
      reconcile(loaded);
    },
    [reconcile],
  );

  const openTournament = useCallback(
    async (id: string) => {
      idRef.current = id;
      setDrafts(loadDrafts(id));
      const loaded = await api.load(id);
      setData(loaded);
      reconcile(loaded);
      setPhase('ready');
    },
    [reconcile],
  );

  const boot = useCallback(async () => {
    setPhase('loading');
    try {
      const list = await api.tournaments();
      const active = list.filter((t) => !t.archivedAt);
      pruneOtherTournaments(active.map((t) => t.id));
      const open = active.find((t) => t.kind === modeRef.current);
      if (open) return await openTournament(open.id);
      if (modeRef.current === 'demo') {
        // Practice mode always has a practice tournament ready.
        const created = await api.create('demo');
        return await openTournament(created.state.id);
      }
      idRef.current = null;
      setData(null);
      setPhase('setup');
    } catch {
      setPhase('unreachable');
    }
  }, [openTournament]);

  const setMode = useCallback(
    async (next: Mode) => {
      modeRef.current = next;
      setModeState(next);
      try {
        localStorage.setItem(MODE_KEY, next);
      } catch {
        // Private browsing: the choice lasts until the page is closed.
      }
      setData(null);
      await boot();
    },
    [boot],
  );

  const refresh = useCallback(async () => {
    const id = idRef.current;
    if (!id) return;
    setRefreshing(true);
    try {
      accept(await api.load(id));
    } catch {
      // Keep showing the last confirmed state; the offline banner covers lost signal.
    } finally {
      setRefreshing(false);
    }
  }, [accept]);

  const createTournament = useCallback(
    async (name?: string) => {
      const created = await api.create('live', name);
      await openTournament(created.state.id);
    },
    [openTournament],
  );

  const resetPractice = useCallback(async () => {
    const fresh = await api.resetPractice(newKey());
    await openTournament(fresh.state.id);
  }, [openTournament]);

  const practice = useCallback(
    async (action: string) => {
      const id = idRef.current;
      if (!id || modeRef.current !== 'demo') throw new Error('Practice tools only work in practice mode');
      const r = await api.practice(id, action, newKey());
      accept(r);
      return r;
    },
    [accept],
  );

  const restoreBackup = useCallback(
    async (backup: unknown) => {
      const restored = await api.restore(backup, newKey());
      const kind = restored.state.kind;
      modeRef.current = kind;
      setModeState(kind);
      try {
        localStorage.setItem(MODE_KEY, kind);
      } catch {
        // ignore
      }
      await openTournament(restored.state.id);
    },
    [openTournament],
  );

  const run = useCallback(
    async (command: Command, key: string) => {
      const id = idRef.current;
      if (!id) throw new Error('No tournament open');
      try {
        const r = await api.command(id, command, key);
        accept(r);
        if (r.state.archivedAt) void boot();
        return r;
      } catch (e) {
        if (e instanceof ApiError && (e.code === 'STALE_MATCH' || e.code === 'CONFLICT')) void refresh();
        throw e;
      }
    },
    [accept, boot, refresh],
  );

  const saveScore = useCallback(
    async ({ match, scoreA, scoreB, reason = null, confirmImpact }: SaveScoreArgs) => {
      const id = idRef.current;
      if (!id) throw new Error('No tournament open');
      // Reuse the key of an identical unsaved attempt so a retry can never apply twice.
      const existing = drafts[match.id];
      const sameAttempt = existing && existing.scoreA === scoreA && existing.scoreB === scoreB && existing.expectedRevision === match.revision;
      const draft: ScoreDraft = {
        tournamentId: id,
        matchId: match.id,
        scoreA,
        scoreB,
        expectedRevision: sameAttempt ? existing.expectedRevision : match.revision,
        idempotencyKey: sameAttempt ? existing.idempotencyKey : newKey(),
        reason,
        status: 'saving',
        error: null,
        updatedAt: new Date().toISOString(),
      };
      updateDrafts((d) => ({ ...d, [match.id]: draft }));
      try {
        const r = await run(
          {
            type: 'RecordScore',
            matchId: match.id,
            scoreA,
            scoreB,
            expectedRevision: draft.expectedRevision,
            reason,
            ...(confirmImpact ? { confirmImpact: true } : {}),
          },
          draft.idempotencyKey,
        );
        updateDrafts((d) => {
          const { [match.id]: _done, ...rest } = d;
          return rest;
        });
        return r;
      } catch (e) {
        if (e instanceof NetworkError) {
          updateDrafts((d) => ({ ...d, [match.id]: { ...draft, status: 'failed', error: e.message } }));
        } else {
          // The server definitively refused: nothing was saved, so the draft is not kept.
          updateDrafts((d) => {
            const { [match.id]: _gone, ...rest } = d;
            return rest;
          });
        }
        throw e;
      }
    },
    [drafts, run, updateDrafts],
  );

  const discardDraft = useCallback(
    (matchId: string) =>
      updateDrafts((d) => {
        const { [matchId]: _gone, ...rest } = d;
        return rest;
      }),
    [updateDrafts],
  );

  useEffect(() => {
    void boot();
  }, [boot]);

  // Stale tabs: refresh whenever the organiser comes back to the app or regains signal.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && void refresh();
    const onOnline = () => {
      setOnline(true);
      void refresh();
    };
    const onOffline = () => setOnline(false);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('pageshow', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pageshow', onVisible);
    };
  }, [refresh]);

  const value = useMemo<Store>(
    () => ({ phase, mode, data, drafts, online, refreshing, toast, boot, refresh, createTournament, setMode, resetPractice, practice, restoreBackup, run, saveScore, discardDraft, showToast, dismissToast }),
    [phase, mode, data, drafts, online, refreshing, toast, boot, refresh, createTournament, setMode, resetPractice, practice, restoreBackup, run, saveScore, discardDraft, showToast, dismissToast],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Runs a command with an idempotency key that survives retries: the key is kept
 * after a network failure (outcome unknown) and replaced only after a definite answer.
 */
export function useCommand() {
  const { run } = useStore();
  // The key is reused only for a retry of the *identical* command after a network failure.
  const keyRef = useRef<{ command: string; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | NetworkError | null>(null);
  // Mirrors `error` synchronously so callers can inspect it right after `await exec()`.
  const lastError = useRef<ApiError | NetworkError | null>(null);
  const exec = useCallback(
    async (command: Command): Promise<CommandResult | null> => {
      if (busy) return null;
      const fingerprint = JSON.stringify(command);
      if (keyRef.current?.command !== fingerprint) keyRef.current = { command: fingerprint, key: newKey() };
      setBusy(true);
      setError(null);
      lastError.current = null;
      try {
        const r = await run(command, keyRef.current.key);
        keyRef.current = null;
        return r;
      } catch (e) {
        if (!(e instanceof NetworkError)) keyRef.current = null;
        if (e instanceof ApiError || e instanceof NetworkError) {
          lastError.current = e;
          setError(e);
        } else throw e;
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, run],
  );
  return { exec, busy, error, lastError, clearError: () => setError(null) };
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError || e instanceof NetworkError) return e.message;
  return 'Something went wrong.';
}
