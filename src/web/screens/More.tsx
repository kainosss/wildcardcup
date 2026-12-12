import { useEffect, useMemo, useState } from 'react';
import { isFinalsStage, matchLabel, startBlocker, type CourtManualStatus, type Match, type Team, type TournamentState } from '../../engine';
import { api, type AuditEntry } from '../lib/api';
import { players, resultText, scoringLabel, STAGE_LABEL } from '../lib/labels';
import { errorText, useCommand, useStore } from '../lib/store';
import { ConfirmDialog } from '../components/Dialog';
import { ScoreSheet } from '../components/ScoreSheet';
import { StatusBanners, TopBar } from '../components/Shell';

type Section = 'menu' | 'courts' | 'history' | 'corrections' | 'settings';

const TITLES: Record<Section, string> = {
  menu: 'More',
  courts: 'Courts',
  history: 'Match history',
  corrections: 'Score changes',
  settings: 'Settings',
};

export function MoreScreen() {
  const { data } = useStore();
  const [section, setSection] = useState<Section>('menu');
  const state = data!.state;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section]);

  return (
    <>
      <TopBar title={TITLES[section]} chip={STAGE_LABEL[state.stage]} />
      <main className="main">
        <StatusBanners />
        {section !== 'menu' && (
          <button className="link-btn back" onClick={() => setSection('menu')}>
            ‹ Back to More
          </button>
        )}
        {section === 'menu' && <Menu open={setSection} />}
        {section === 'courts' && <CourtsSection />}
        {section === 'history' && <HistorySection />}
        {section === 'corrections' && <CorrectionsSection />}
        {section === 'settings' && <SettingsSection />}
      </main>
    </>
  );
}

function Menu({ open }: { open: (s: Section) => void }) {
  const { data, email } = useStore();
  const state = data!.state;
  const view = data!.view;
  const offCourts = state.courts.filter((c) => c.manualStatus !== 'available').length;
  const items: { s: Section; label: string; hint: string }[] = [
    { s: 'courts', label: 'Courts', hint: offCourts ? `${offCourts} not available` : 'All 8 available' },
    { s: 'history', label: 'Match history', hint: `${view.progress.poolMatchesCompleted} results` },
    { s: 'corrections', label: 'Score changes', hint: 'Every entry and correction' },
    { s: 'settings', label: 'Settings', hint: `${scoringLabel(state.scoringMode)} · public page ${state.publicVisible ? 'on' : 'off'}` },
  ];
  return (
    <>
      <ul className="menu">
        {items.map((i) => (
          <li key={i.s}>
            <button onClick={() => open(i.s)}>
              <span>{i.label}</span>
              <small>{i.hint}</small>
            </button>
          </li>
        ))}
      </ul>

      <h2>Status</h2>
      <dl className="kv panel">
        <dt>Tournament</dt>
        <dd>{state.name}</dd>
        <dt>Stage</dt>
        <dd>{STAGE_LABEL[state.stage]}</dd>
        <dt>Pool results</dt>
        <dd className="num">
          {view.progress.poolMatchesCompleted}/{view.progress.poolMatchesTotal || 56}
        </dd>
        <dt>Signed in as</dt>
        <dd>{email}</dd>
      </dl>

      <h2>Coming later</h2>
      <ul className="plain muted" data-testid="coming-later">
        <li>Public results page (later stage)</li>
        <li>Export and restore a backup (later stage)</li>
        <li>Demo tournament for practice (later stage)</li>
      </ul>

      <DangerZone />
    </>
  );
}

const COURT_STATUS: { value: CourtManualStatus; label: string }[] = [
  { value: 'available', label: 'Available' },
  { value: 'social', label: 'Social' },
  { value: 'unavailable', label: 'Unavailable' },
];

function CourtsSection() {
  const { data, showToast } = useStore();
  const state = data!.state;
  const view = data!.view;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const setStatus = useCommand();
  const move = useCommand();
  const start = useCommand();
  const current = state.currentRound ?? 0;
  // Matches the organiser may want to shuffle: anything not finished in the current or next round.
  const finals = isFinalsStage(state.stage);
  const movable = state.matches
    .filter((m) =>
      finals
        ? m.competition !== 'pool' && (m.status === 'in_progress' || (m.status === 'scheduled' && !!m.teamAId && !!m.teamBId))
        : m.competition === 'pool' && m.status !== 'completed' && m.status !== 'void' && m.round >= Math.max(current, 1) && m.round <= current + 1,
    )
    .sort((a, b) => a.round - b.round || (a.court ?? 0) - (b.court ?? 0));
  const err = setStatus.error ?? move.error ?? start.error;

  return (
    <>
      <p>
        {finals
          ? 'Mark a court as social play or unavailable when it is not free for finals. Plate matches only go on available courts; courts 1–2 are kept for the championship.'
          : "Mark a court as social play or unavailable when it can't host a pool match. Pool matches only start on available courts."}
      </p>
      {err && (
        <p className="field-error" role="alert">
          {err.message}
        </p>
      )}
      <ul className="list">
        {view.courts.map((c) => {
          const active = c.activeMatchId ? state.matches.find((m) => m.id === c.activeMatchId) : undefined;
          return (
            <li key={c.number} className="panel court-manage" data-testid={`manage-court-${c.number}`}>
              <div className="row">
                <strong className="court-num-inline">Court {c.number}</strong>
                <span className="muted">{active ? `Playing: ${players(teams.get(active.teamAId!))} v ${players(teams.get(active.teamBId!))}` : c.manualStatus === 'available' ? 'Free' : ''}</span>
              </div>
              <div className="segmented" role="group" aria-label={`Court ${c.number} status`}>
                {COURT_STATUS.map((s) => (
                  <button
                    key={s.value}
                    aria-pressed={c.manualStatus === s.value}
                    disabled={setStatus.busy}
                    onClick={async () => {
                      if (c.manualStatus === s.value) return;
                      const r = await setStatus.exec({ type: 'SetCourtStatus', court: c.number, status: s.value });
                      if (r) showToast({ tone: 'info', message: `Court ${c.number}: ${s.label.toLowerCase()}` });
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>

      <h2>Move or start matches</h2>
      {movable.length === 0 ? (
        <p className="empty">{finals ? 'No finals match is waiting or being played.' : 'Nothing waiting. Matches from the current and next round appear here.'}</p>
      ) : (
        <ul className="list">
          {movable.map((m) => (
            <MovableMatch key={m.id} match={m} teams={teams} move={move} start={start} />
          ))}
        </ul>
      )}
    </>
  );
}

function MovableMatch({ match: m, teams, move, start }: { match: Match; teams: Map<string, Team>; move: ReturnType<typeof useCommand>; start: ReturnType<typeof useCommand> }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const blocker = startBlocker(state, m);
  const label = m.status === 'in_progress' ? 'Playing now' : m.competition !== 'pool' ? 'Waiting' : m.round === state.currentRound ? 'Waiting' : `Round ${m.round}`;
  return (
    <li className="panel" data-testid={`movable-${m.slot}`}>
      <p style={{ margin: 0 }}>
        {m.competition === 'pool' ? <span className={`tag pool-${m.pool}`}>Pool {m.pool}</span> : <span className="tag">{matchLabel(m, state)}</span>} <strong>{label}</strong> ·{' '}
        {m.court ? `Court ${m.court}` : 'No court yet'}
      </p>
      <p className="names" style={{ margin: '6px 0' }}>
        {players(teams.get(m.teamAId!))} <span className="muted">v</span> {players(teams.get(m.teamBId!))}
      </p>
      <div className="row">
        <label className="grow">
          <span className="sr-only">Move to court</span>
          <select
            className="input"
            value={m.court ?? ''}
            disabled={move.busy || (m.competition !== 'pool' && m.status === 'in_progress')}
            onChange={async (e) => {
              const court = Number(e.target.value);
              const r = await move.exec({ type: 'MoveMatch', matchId: m.id, court });
              if (r) showToast({ tone: 'info', message: r.outcome.swappedWith ? `Moved to court ${court}; the match there swapped to court ${m.court}` : `Moved to court ${court}` });
            }}
          >
            {m.court === null && <option value="">No court</option>}
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                Court {n}
              </option>
            ))}
          </select>
        </label>
        {m.status === 'scheduled' && state.stage === 'pool_play' && (
          <button
            className="btn primary"
            disabled={start.busy || !!blocker}
            onClick={async () => {
              const r = await start.exec({ type: 'StartMatch', matchId: m.id });
              if (r) showToast({ tone: 'success', message: `Started on court ${m.court}` });
            }}
          >
            Start now
          </button>
        )}
      </div>
      {m.status === 'scheduled' && blocker && <p className="hint">Can't start yet: {blocker.message}</p>}
    </li>
  );
}

function HistorySection() {
  const { data } = useStore();
  const state = data!.state;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const [open, setOpen] = useState<string | null>(null);
  const done = state.matches
    .filter((m) => m.status === 'completed')
    .sort((a, b) => order(b) - order(a) || b.round - a.round || (a.court ?? 0) - (b.court ?? 0));
  return (
    <>
      <p>Tap a result to correct it.</p>
      {done.length === 0 ? (
        <p className="empty">No results yet.</p>
      ) : (
        <ul className="list">
          {done.map((m) => (
            <li key={m.id}>
              <button className="history-item" onClick={() => setOpen(m.id)}>
                <small>
                  {where(m, state)}
                  {m.revision > 1 && m.resultType === 'played' && m.competition === 'pool' ? ' · corrected' : ''}
                </small>
                <span>{resultText(m, teams)}</span>
                <small>
                  v {players(teams.get((m.winnerTeamId === m.teamAId ? m.teamBId : m.teamAId)!))}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && <ScoreSheet matchId={open} onClose={() => setOpen(null)} onSaved={() => setOpen(null)} />}
    </>
  );
}

const order = (m: Match) => (m.competition === 'pool' ? 0 : m.competition === 'plate' ? 1 : 2);
const where = (m: Match, state: TournamentState) =>
  m.competition === 'pool' ? `Round ${m.round} · Court ${m.court} · Pool ${m.pool}` : `${matchLabel(m, state)}${m.court ? ` · Court ${m.court}` : ''}`;

const ACTION_LABEL: Record<string, string> = {
  entered: 'Entered',
  corrected: 'Corrected',
  forfeited: 'Forfeit / walkover',
  forfeit_reverted: 'Forfeit undone',
  voided: 'Voided',
};

function CorrectionsSection() {
  const { data } = useStore();
  const state = data!.state;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const matches = useMemo(() => new Map(state.matches.map((m) => [m.id, m])), [state.matches]);
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [onlyChanges, setOnlyChanges] = useState(true);

  useEffect(() => {
    let alive = true;
    api
      .audit(state.id)
      .then((a) => alive && setEntries(a))
      .catch((e) => alive && setErr(errorText(e)));
    return () => {
      alive = false;
    };
  }, [state.id, state.version]);

  const score = (a: number | null, b: number | null) => (a === null || b === null ? '—' : `${a}–${b}`);
  const shown = (entries ?? []).filter((e) => !onlyChanges || e.action !== 'entered').slice().reverse();

  return (
    <>
      <div className="segmented" role="group" aria-label="Show">
        <button aria-pressed={onlyChanges} onClick={() => setOnlyChanges(true)}>
          Corrections
        </button>
        <button aria-pressed={!onlyChanges} onClick={() => setOnlyChanges(false)}>
          Everything
        </button>
      </div>
      {err && <p className="field-error">{err}</p>}
      {!entries && !err && <p className="muted">Loading…</p>}
      {entries && shown.length === 0 && <p className="empty">{onlyChanges ? 'No corrections or forfeits yet.' : 'No scores entered yet.'}</p>}
      <ul className="list">
        {shown.map((e) => {
          const m = matches.get(e.matchId);
          return (
            <li key={e.id} className="panel audit-item">
              <p style={{ margin: 0 }}>
                <strong>{ACTION_LABEL[e.action] ?? e.action}</strong> · {m ? where(m, state) : 'Match'} ·{' '}
                <time dateTime={e.createdAt}>{new Date(e.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
              </p>
              {m && (
                <p className="names" style={{ margin: '4px 0' }}>
                  {players(teams.get(m.teamAId!))} <span className="muted">v</span> {players(teams.get(m.teamBId!))}
                </p>
              )}
              <p className="num" style={{ margin: 0 }}>
                {e.action === 'entered' ? score(e.newA, e.newB) : `${score(e.oldA, e.oldB)} → ${score(e.newA, e.newB)}`}
              </p>
              {e.reason && <p className="muted" style={{ margin: '4px 0 0' }}>Reason: {e.reason}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function SettingsSection() {
  const { data, showToast } = useStore();
  const state = data!.state;
  const [name, setName] = useState(state.name);
  const [date, setDate] = useState(state.eventDate ?? '');
  const save = useCommand();
  const toggle = useCommand();
  const scoringLocked = !['registration', 'pool_draw'].includes(state.stage);
  const scoring = useCommand();

  return (
    <>
      <form
        className="panel"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await save.exec({ type: 'UpdateSettings', name, eventDate: date || null });
          if (r) showToast({ tone: 'success', message: 'Details saved' });
        }}
      >
        <div className="field">
          <label htmlFor="s-name">Tournament name</label>
          <input id="s-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="s-date">Date</label>
          <input id="s-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        {save.error && <p className="field-error">{save.error.message}</p>}
        <button className="btn primary block" disabled={save.busy}>
          {save.busy ? 'Saving…' : 'Save details'}
        </button>
      </form>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Scoring</h2>
        <div className="segmented" role="group" aria-label="Scoring">
          {(['first_to_11', 'win_by_2'] as const).map((mode) => (
            <button key={mode} aria-pressed={state.scoringMode === mode} disabled={scoringLocked || scoring.busy} onClick={() => void scoring.exec({ type: 'UpdateSettings', scoringMode: mode })}>
              {scoringLabel(mode)}
            </button>
          ))}
        </div>
        <p className="hint">{scoringLocked ? 'Locked: pool play has started.' : 'Can change until the pools are confirmed.'}</p>
        {scoring.error && <p className="field-error">{scoring.error.message}</p>}
      </section>

      <section className="panel">
        <h2 style={{ marginTop: 0 }}>Public results page</h2>
        <label className="row toggle">
          <input
            type="checkbox"
            checked={state.publicVisible}
            disabled={toggle.busy}
            onChange={(e) => void toggle.exec({ type: 'UpdateSettings', publicVisible: e.target.checked })}
          />
          <span>Show results publicly</span>
        </label>
        <p className="hint">The public page itself is built in a later stage. It will show player names and results only.</p>
        {toggle.error && <p className="field-error">{toggle.error.message}</p>}
      </section>
    </>
  );
}

function DangerZone() {
  const { data } = useStore();
  const state = data!.state;
  const [open, setOpen] = useState(false);
  const archive = useCommand();
  return (
    <section className="danger-zone" aria-label="Danger zone">
      <h2>Danger zone</h2>
      <p>Archiving ends this tournament and hides it. Results are kept in the database but you start again from scratch.</p>
      <button className="btn danger block" onClick={() => setOpen(true)}>
        Archive tournament…
      </button>
      {open && (
        <ConfirmDialog
          title="Archive this tournament?"
          confirmLabel="Archive"
          danger
          typeToConfirm={state.name}
          busy={archive.busy}
          error={archive.error?.message}
          onCancel={() => setOpen(false)}
          onConfirm={(typed) => void archive.exec({ type: 'ArchiveTournament', confirmName: typed ?? state.name })}
        >
          <p>This cannot be undone from the app.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}
