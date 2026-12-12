import { useMemo, useRef, useState, type FormEvent } from 'react';
import { isFinalsStage, matchLabel, nameKey, type Team, type TournamentState } from '../../engine';
import { ApiError } from '../lib/api';
import { players, scoringLabel, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { useCommand, useStore } from '../lib/store';
import { ConfirmDialog } from '../components/Dialog';
import { StatusBanners, TopBar } from '../components/Shell';
import { ImpactPreview, type Impact } from '../components/Impact';

/** Live duplicate check, mirroring the server rule (case/accent/space-insensitive). */
function duplicateWarning(state: TournamentState, names: string[], excludeTeamId?: string): string | null {
  const keys = names.map((n) => (n.trim() ? nameKey(n) : ''));
  if (keys[0] && keys[0] === keys[1]) return 'Player 1 and Player 2 are the same name.';
  for (const t of state.teams) {
    if (t.id === excludeTeamId) continue;
    for (const p of t.players) {
      const i = keys.indexOf(p.nameKey);
      if (i !== -1 && keys[i]) return `${names[i]!.trim()} is already in team ${t.number} (${players(t)}).`;
    }
  }
  return null;
}

export function TeamsScreen({ go }: { go: (r: Route) => void }) {
  const { data } = useStore();
  const state = data!.state;
  const registering = state.stage === 'registration';
  const count = state.teams.length;
  const sorted = [...state.teams].sort((a, b) => a.number - b.number);
  const generate = useCommand();

  return (
    <>
      <TopBar title="Teams" chip={STAGE_LABEL[state.stage]}>
        <div className="progress-line num">
          <span>
            <strong>{count}/16</strong> teams registered
          </span>
        </div>
        <div className="bar" aria-hidden="true">
          <span style={{ width: `${(count / 16) * 100}%` }} />
        </div>
      </TopBar>
      <main className="main">
        <StatusBanners />
        {registering && <SetupPanel />}
        {registering && count < 16 && <AddTeamForm />}
        {registering && count === 16 && (
          <div className="next-round">
            <button
              className="btn go block big"
              disabled={generate.busy}
              onClick={async () => {
                if (await generate.exec({ type: 'GeneratePools' })) go('pools');
              }}
            >
              {generate.busy ? 'Drawing…' : 'Generate pools'}
            </button>
            <p>All 16 teams are in. The draw is random and you can redo it before confirming.</p>
            {generate.error && <p className="field-error">{generate.error.message}</p>}
          </div>
        )}
        {state.stage === 'pool_draw' && (
          <div className="panel">
            <p>The pools are drawn but not confirmed. You can still edit or delete teams.</p>
            <button className="btn primary block" onClick={() => go('pools')}>
              Review the pools
            </button>
          </div>
        )}
        {!registering && state.stage !== 'pool_draw' && (
          <p className="muted" style={{ marginTop: 12 }}>
            Teams are locked now that the pools are confirmed. You can still fix a spelling or withdraw a team.
          </p>
        )}

        <h2>Registered teams</h2>
        {sorted.length === 0 ? (
          <p className="empty">No teams yet. Add the first team above.</p>
        ) : (
          <ul className="list">
            {sorted.map((t) => (
              <TeamRow key={t.id} team={t} />
            ))}
          </ul>
        )}
      </main>
    </>
  );
}

function SetupPanel() {
  const { data } = useStore();
  const state = data!.state;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(state.name);
  const [date, setDate] = useState(state.eventDate ?? '');
  const [mode, setMode] = useState(state.scoringMode);
  const save = useCommand();

  if (!editing) {
    return (
      <section className="panel" aria-label="Tournament setup">
        <dl className="kv">
          <dt>Name</dt>
          <dd>{state.name}</dd>
          <dt>Date</dt>
          <dd>{state.eventDate ?? 'Not set'}</dd>
          <dt>Scoring</dt>
          <dd>{scoringLabel(state.scoringMode)}</dd>
          <dt>Courts</dt>
          <dd>8 (1–4 Pool A, 5–8 Pool B)</dd>
        </dl>
        <button className="link-btn" onClick={() => setEditing(true)}>
          Change details
        </button>
      </section>
    );
  }
  return (
    <form
      className="panel"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await save.exec({ type: 'UpdateSettings', name, eventDate: date || null, scoringMode: mode });
        if (r) setEditing(false);
      }}
    >
      <div className="field">
        <label htmlFor="t-name">Tournament name</label>
        <input id="t-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="t-date">Date</label>
        <input id="t-date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="field">
        <span className="label">Scoring</span>
        <div className="segmented" role="group" aria-label="Scoring">
          <button type="button" aria-pressed={mode === 'first_to_11'} onClick={() => setMode('first_to_11')}>
            First to 11
          </button>
          <button type="button" aria-pressed={mode === 'win_by_2'} onClick={() => setMode('win_by_2')}>
            Win by two
          </button>
        </div>
        <span className="hint">Win by two is capped at 15 (15–14 is a valid result). Locked once pools are confirmed.</span>
      </div>
      {save.error && <p className="field-error">{save.error.message}</p>}
      <div className="row">
        <button type="button" className="btn quiet grow" onClick={() => setEditing(false)}>
          Cancel
        </button>
        <button className="btn primary grow" disabled={save.busy}>
          {save.busy ? 'Saving…' : 'Save details'}
        </button>
      </div>
    </form>
  );
}

function AddTeamForm() {
  const { data, showToast } = useStore();
  const state = data!.state;
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [teamName, setTeamName] = useState('');
  const add = useCommand();
  const p1Ref = useRef<HTMLInputElement>(null);
  const p2Ref = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const dup = useMemo(() => duplicateWarning(state, [p1, p2]), [state, p1, p2]);
  const nextNumber = useMemo(() => {
    const used = new Set(state.teams.map((t) => t.number));
    for (let n = 1; n <= 16; n++) if (!used.has(n)) return n;
    return 16;
  }, [state.teams]);
  const ready = p1.trim() !== '' && p2.trim() !== '' && !dup;

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!ready) return;
    const r = await add.exec({ type: 'CreateTeam', player1: p1, player2: p2, teamName: teamName.trim() || null });
    if (r) {
      showToast({ tone: 'success', message: `Team ${r.outcome.number} added: ${p1.trim()} & ${p2.trim()}` });
      setP1('');
      setP2('');
      setTeamName('');
      p1Ref.current?.focus();
    }
  };

  return (
    <form className="panel" onSubmit={submit} aria-label="Add a team" noValidate>
      <h2 style={{ marginTop: 0 }}>Team {nextNumber}</h2>
      <div className="field">
        <label htmlFor="p1">Player 1</label>
        <input
          id="p1"
          ref={p1Ref}
          className="input"
          value={p1}
          maxLength={40}
          autoCapitalize="words"
          autoComplete="off"
          enterKeyHint="next"
          aria-invalid={!!dup}
          onChange={(e) => setP1(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              p2Ref.current?.focus();
            }
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="p2">Player 2</label>
        <input
          id="p2"
          ref={p2Ref}
          className="input"
          value={p2}
          maxLength={40}
          autoCapitalize="words"
          autoComplete="off"
          enterKeyHint="next"
          aria-invalid={!!dup}
          onChange={(e) => setP2(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (ready) void submit();
              else nameRef.current?.focus();
            }
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="tn">Team name (optional)</label>
        <input id="tn" ref={nameRef} className="input" value={teamName} maxLength={40} autoComplete="off" enterKeyHint="done" onChange={(e) => setTeamName(e.target.value)} />
      </div>
      {dup && (
        <p className="field-error" role="alert">
          {dup}
        </p>
      )}
      {add.error && (
        <p className="field-error" role="alert">
          {add.error.message}
        </p>
      )}
      <button className="btn primary block big" disabled={!ready || add.busy}>
        {add.busy ? 'Saving…' : 'Save and add next'}
      </button>
    </form>
  );
}

function TeamRow({ team }: { team: Team }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const preStart = state.stage === 'registration' || state.stage === 'pool_draw';
  const finals = isFinalsStage(state.stage);
  const canWithdraw = ['pool_play', 'standings_review', 'finals', 'grand_final'].includes(state.stage);
  // In the finals only a finals withdrawal can be undone (pool forfeits already decided the standings).
  const canReinstate = finals ? !!team.withdrawnInFinals && state.stage !== 'completed' : canWithdraw;
  const [reinstating, setReinstating] = useState(false);
  const del = useCommand();
  const reinstate = useCommand();

  return (
    <li data-testid={`team-${team.number}`}>
      <div className="team-row">
        <span className="no num">{team.number}</span>
        <span className="names">
          {players(team)}
          {team.name && <small>{team.name}</small>}
          {team.pool && <small>Pool {team.pool}</small>}
          {team.withdrawnAt && <small className="tag danger">Withdrawn</small>}
        </span>
        <button className="btn quiet small" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
          {editing ? 'Close' : 'Edit'}
        </button>
      </div>
      {editing && (
        <div style={{ marginTop: 8 }}>
          <EditTeamForm team={team} locked={!preStart} onDone={() => setEditing(false)} />
          <div className="row" style={{ marginTop: 8 }}>
            {preStart && (
              <button className="btn danger grow" onClick={() => setConfirmDelete(true)}>
                Delete team
              </button>
            )}
            {canWithdraw && !team.withdrawnAt && (
              <button className="btn danger grow" onClick={() => setWithdrawing(true)}>
                Withdraw team
              </button>
            )}
            {canReinstate && team.withdrawnAt && (
              <button
                className="btn quiet grow"
                disabled={reinstate.busy}
                onClick={async () => {
                  if (finals) {
                    setReinstating(true);
                    return;
                  }
                  const r = await reinstate.exec({ type: 'ReinstateTeam', teamId: team.id, confirmImpact: true });
                  if (r) showToast({ tone: 'success', message: `${players(team)} reinstated; their unplayed games are back on the schedule.` });
                }}
              >
                Undo withdrawal
              </button>
            )}
          </div>
          {reinstate.error && <p className="field-error">{reinstate.error.message}</p>}
        </div>
      )}
      {confirmDelete && (
        <ConfirmDialog
          title={`Delete team ${team.number}?`}
          confirmLabel="Delete team"
          danger
          busy={del.busy}
          error={del.error?.message}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            const r = await del.exec({ type: 'DeleteTeam', teamId: team.id });
            if (r) {
              setConfirmDelete(false);
              showToast({ tone: 'info', message: `Team ${team.number} deleted` });
            }
          }}
        >
          <p>
            {players(team)} will be removed.{state.stage === 'pool_draw' ? ' The pool draw will be discarded.' : ''}
          </p>
        </ConfirmDialog>
      )}
      {withdrawing && <WithdrawDialog team={team} onClose={() => setWithdrawing(false)} />}
      {reinstating && <ReinstateDialog team={team} onClose={() => setReinstating(false)} />}
    </li>
  );
}

function EditTeamForm({ team, locked, onDone }: { team: Team; locked: boolean; onDone: () => void }) {
  const { data } = useStore();
  const state = data!.state;
  const [p1, setP1] = useState(team.players[0].displayName);
  const [p2, setP2] = useState(team.players[1].displayName);
  const [teamName, setTeamName] = useState(team.name ?? '');
  const [spellingFix, setSpellingFix] = useState(false);
  const save = useCommand();
  const dup = duplicateWarning(state, [p1, p2], team.id);
  const playersChanged = p1.trim() !== team.players[0].displayName || p2.trim() !== team.players[1].displayName;
  const needsConfirm = locked && playersChanged;

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await save.exec({
          type: 'UpdateTeam',
          teamId: team.id,
          player1: p1,
          player2: p2,
          teamName: teamName.trim() || null,
          ...(needsConfirm ? { confirmLockedEdit: true } : {}),
        });
        if (r) onDone();
      }}
    >
      <div className="field">
        <label htmlFor={`e1-${team.id}`}>Player 1</label>
        <input id={`e1-${team.id}`} className="input" value={p1} maxLength={40} autoCapitalize="words" onChange={(e) => setP1(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`e2-${team.id}`}>Player 2</label>
        <input id={`e2-${team.id}`} className="input" value={p2} maxLength={40} autoCapitalize="words" onChange={(e) => setP2(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`en-${team.id}`}>Team name (optional)</label>
        <input id={`en-${team.id}`} className="input" value={teamName} maxLength={40} onChange={(e) => setTeamName(e.target.value)} />
      </div>
      {needsConfirm && (
        <label className="row" style={{ marginBottom: 10, fontWeight: 600 }}>
          <input type="checkbox" checked={spellingFix} onChange={(e) => setSpellingFix(e.target.checked)} style={{ width: 24, height: 24 }} />
          This fixes a spelling. It is the same player.
        </label>
      )}
      {dup && <p className="field-error">{dup}</p>}
      {save.error && <p className="field-error">{save.error.message}</p>}
      <button className="btn primary block" disabled={save.busy || !!dup || (needsConfirm && !spellingFix)}>
        {save.busy ? 'Saving…' : 'Save changes'}
      </button>
    </form>
  );
}

function WithdrawDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const { data } = useStore();
  if (isFinalsStage(data!.state.stage)) return <FinalsWithdrawDialog team={team} onClose={onClose} />;
  return <PoolWithdrawDialog team={team} onClose={onClose} />;
}

/** In the finals: opponents get walkovers, played results stay, the pool standing is kept. */
function FinalsWithdrawDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const [reason, setReason] = useState('');
  const [impact, setImpact] = useState<Impact | null>(null);
  const w = useCommand();
  const upcoming = state.matches.filter((m) => m.competition !== 'pool' && (m.status === 'scheduled' || m.status === 'in_progress') && (m.teamAId === team.id || m.teamBId === team.id));
  const entered = state.plateEntries.some((e) => e.teamId === team.id && e.choice === 'entered');
  return (
    <ConfirmDialog
      title={`Withdraw ${players(team)}?`}
      confirmLabel={impact ? 'Withdraw and update the bracket' : 'Withdraw team'}
      danger
      busy={w.busy}
      error={w.error && !(w.error instanceof ApiError && w.error.code === 'IMPACT_CONFIRMATION_REQUIRED') ? w.error.message : null}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await w.exec({ type: 'WithdrawTeam', teamId: team.id, reason: reason.trim() || null, ...(impact ? { confirmImpact: true } : {}) });
        if (r) {
          showToast({ tone: 'info', message: `${players(team)} withdrawn. Their opponents go through on a walkover.` });
          onClose();
        } else if (w.lastError.current instanceof ApiError && w.lastError.current.code === 'IMPACT_CONFIRMATION_REQUIRED') {
          setImpact((w.lastError.current.body.details?.impact as Impact) ?? null);
        }
      }}
    >
      <p>
        {upcoming.length > 0
          ? `Their next match (${upcoming.map((m) => matchLabel(m, state)).join(', ')}) goes to the opponent as a walkover, with no score. `
          : entered
            ? 'Any Plate match they reach will be a walkover for the opponent. '
            : 'They have no finals matches left. '}
        Results already played stay, and they keep their pool place. If both teams in a match withdraw, nobody is given the win.
      </p>
      {impact && <ImpactPreview impact={impact} state={state} teams={teams} />}
      <div className="field">
        <label htmlFor="wreason">Reason (optional)</label>
        <input id="wreason" className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. injury" />
      </div>
    </ConfirmDialog>
  );
}

function ReinstateDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const [impact, setImpact] = useState<Impact | null>(null);
  const r = useCommand();
  return (
    <ConfirmDialog
      title={`Undo ${players(team)}'s withdrawal?`}
      confirmLabel={impact ? 'Undo and update the bracket' : 'Undo withdrawal'}
      busy={r.busy}
      error={r.error && !(r.error instanceof ApiError && r.error.code === 'IMPACT_CONFIRMATION_REQUIRED') ? r.error.message : null}
      onCancel={onClose}
      onConfirm={async () => {
        const res = await r.exec({ type: 'ReinstateTeam', teamId: team.id, ...(impact ? { confirmImpact: true } : {}) });
        if (res) {
          showToast({ tone: 'success', message: `${players(team)} reinstated. Their walkovers are back to be played.` });
          onClose();
        } else if (r.lastError.current instanceof ApiError && r.lastError.current.code === 'IMPACT_CONFIRMATION_REQUIRED') {
          setImpact((r.lastError.current.body.details?.impact as Impact) ?? null);
        }
      }}
    >
      <p>Walkovers given because they withdrew go back to being matches to play.</p>
      {impact && <ImpactPreview impact={impact} state={state} teams={teams} />}
    </ConfirmDialog>
  );
}

function PoolWithdrawDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const { data, showToast } = useStore();
  const [reason, setReason] = useState('');
  const [needsImpact, setNeedsImpact] = useState(false);
  const w = useCommand();
  const remaining = data!.state.matches.filter((m) => m.competition === 'pool' && m.status !== 'completed' && (m.teamAId === team.id || m.teamBId === team.id)).length;
  return (
    <ConfirmDialog
      title={`Withdraw ${players(team)}?`}
      confirmLabel={needsImpact ? 'Withdraw and update standings' : 'Withdraw team'}
      danger
      busy={w.busy}
      error={w.error && !(w.error instanceof ApiError && w.error.code === 'IMPACT_CONFIRMATION_REQUIRED') ? w.error.message : null}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await w.exec({ type: 'WithdrawTeam', teamId: team.id, reason: reason.trim() || null, ...(needsImpact ? { confirmImpact: true } : {}) });
        if (r) {
          showToast({ tone: 'info', message: `${players(team)} withdrawn. ${remaining} game${remaining === 1 ? '' : 's'} recorded as 11–0 forfeits.` });
          onClose();
        } else if (w.lastError.current instanceof ApiError && w.lastError.current.code === 'IMPACT_CONFIRMATION_REQUIRED') setNeedsImpact(true);
      }}
    >
      <p>
        Their {remaining} remaining pool game{remaining === 1 ? '' : 's'} will be recorded as 11–0 forfeits to the opponents. Results already played stay. They can't qualify for the finals or the Plate.
      </p>
      {needsImpact && <p className="field-error">This changes the confirmed standings. They will need confirming again.</p>}
      <div className="field">
        <label htmlFor="wreason">Reason (optional)</label>
        <input id="wreason" className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. injury" />
      </div>
    </ConfirmDialog>
  );
}
