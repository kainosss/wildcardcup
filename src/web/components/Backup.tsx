// Backup downloads, restore from a file, and the practice-mode tools.
import { useRef, useState } from 'react';
import { api } from '../lib/api';
import { errorText, useStore } from '../lib/store';
import { ConfirmDialog } from './Dialog';

/** Download links: plain links, so they work with any phone browser's download manager. */
export function BackupPanel() {
  const { data } = useStore();
  const id = data!.state.id;
  return (
    <section className="panel" data-testid="backup">
      <h2 style={{ marginTop: 0 }}>Backup</h2>
      <p className="hint">Download a backup whenever you like, for example after each round. It holds everything needed to rebuild the tournament.</p>
      <div className="stack">
        <a className="btn primary block" href={api.exportUrl(id, 'json')} download data-testid="download-backup">
          Download backup (JSON)
        </a>
        <a className="btn block" href={api.exportUrl(id, 'csv')} download data-testid="download-csv">
          Download results (CSV)
        </a>
      </div>
    </section>
  );
}

/** Reads a backup file and rebuilds it as a new tournament (never overwrites anything). */
export function RestoreButton({ label = 'Restore from a backup file' }: { label?: string }) {
  const { restoreBackup } = useStore();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setErr(null);
    try {
      let backup: unknown;
      try {
        backup = JSON.parse(await file.text());
      } catch {
        throw new Error('That file is not a Wildcard Cup backup.');
      }
      await restoreBackup(backup);
    } catch (e) {
      setErr(e instanceof Error ? e.message : errorText(e));
      setBusy(false);
    } finally {
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div>
      <input ref={input} type="file" accept="application/json,.json" hidden data-testid="restore-file" onChange={(e) => void onFile(e.target.files?.[0])} />
      <button className="btn block" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Restoring…' : label}
      </button>
      {err && <p className="field-error">{err}</p>}
    </div>
  );
}

const ACTIONS: { action: string; label: string; when: (stage: string, teams: number) => boolean }[] = [
  { action: 'teams', label: 'Add 16 practice teams', when: (s, n) => s === 'registration' && n < 16 },
  { action: 'pools', label: 'Draw and confirm pools', when: (s, n) => (s === 'registration' && n === 16) || s === 'pool_draw' },
  { action: 'round', label: 'Simulate the current round', when: (s) => s === 'pool_play' },
  { action: 'all-pools', label: 'Simulate all remaining pool matches', when: (s) => s === 'pool_play' },
  { action: 'championship', label: 'Simulate the championship finals', when: (s) => ['pool_play', 'standings_review', 'finals', 'grand_final'].includes(s) },
  { action: 'plate', label: 'Simulate the Wildcard Plate', when: (s) => ['pool_play', 'standings_review', 'finals', 'grand_final'].includes(s) },
];

/** Practice tools (practice mode only) and the way back to the real tournament. */
export function PracticePanel() {
  const { data, mode, setMode, practice, resetPractice, showToast } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  if (mode !== 'demo') {
    return (
      <section className="panel" data-testid="practice-entry">
        <h2 style={{ marginTop: 0 }}>Practice mode</h2>
        <p className="hint">Try everything with made-up teams and results. Practice data is kept completely separate and never touches the real tournament.</p>
        <button className="btn block" onClick={() => void setMode('demo')}>
          Open practice mode
        </button>
      </section>
    );
  }

  const state = data!.state;
  const run = async (action: string, label: string) => {
    if (busy) return;
    setBusy(action);
    setErr(null);
    try {
      const r = await practice(action);
      const stopped = r.outcome.stoppedBy as { message: string } | null;
      if (stopped) setErr(stopped.message);
      else showToast({ tone: 'success', message: (r.outcome.steps as number) > 0 ? `Done: ${label.toLowerCase()}` : 'Nothing left to do for that step.' });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const available = ACTIONS.filter((a) => a.when(state.stage, state.teams.length));
  return (
    <section className="panel practice-panel" data-testid="practice-tools">
      <h2 style={{ marginTop: 0 }}>Practice tools</h2>
      <p className="hint">These only work on practice data. Use the normal screens to try entering scores yourself.</p>
      <div className="stack">
        {available.map((a) => (
          <button key={a.action} className="btn block" disabled={!!busy} onClick={() => void run(a.action, a.label)}>
            {busy === a.action ? 'Working…' : a.label}
          </button>
        ))}
        {available.length === 0 && <p className="muted">The practice tournament is finished. Reset it to start again.</p>}
        <button className="btn block" disabled={!!busy} onClick={() => setConfirmReset(true)}>
          Reset practice data
        </button>
        <button className="btn primary block" disabled={!!busy} onClick={() => void setMode('live')} data-testid="leave-practice">
          Return to the real tournament
        </button>
      </div>
      {err && <p className="field-error">{err}</p>}
      {confirmReset && (
        <ConfirmDialog
          title="Reset practice data?"
          confirmLabel="Reset"
          busy={busy === 'reset'}
          onCancel={() => setConfirmReset(false)}
          onConfirm={() => {
            setBusy('reset');
            resetPractice()
              .then(() => showToast({ tone: 'success', message: 'Practice data reset.' }))
              .catch((e) => setErr(errorText(e)))
              .finally(() => {
                setBusy(null);
                setConfirmReset(false);
              });
          }}
        >
          <p>This starts a fresh, empty practice tournament. The real tournament is not affected.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
