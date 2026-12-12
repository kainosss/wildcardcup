// Live during the finals: every court on one screen, championship and Plate together,
// with the one or two actions that move the event on shown at the top.

import { useMemo, useState } from 'react';
import { activeMatchOnCourt, matchLabel, type Match, type Team, type TournamentState } from '../../engine';
import type { CommandResult } from '../lib/api';
import { players, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { useCommand, useStore } from '../lib/store';
import { MatchBox, sideName, useMatchStarter } from '../components/Finals';
import { ScoreSheet } from '../components/ScoreSheet';
import { StatusBanners, TopBar } from '../components/Shell';
import { IconFinals } from '../components/icons';

type Filter = 'all' | 'score' | 'championship' | 'plate';

const knockout = (m: Match) => m.competition !== 'pool' && m.status !== 'void';

export function LiveFinals({ go, onRetryAll }: { go: (r: Route) => void; onRetryAll: () => void }) {
  const { data, drafts, showToast } = useStore();
  const state = data!.state;
  const finals = data!.view.finals!;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const [filter, setFilter] = useState<Filter>('all');
  const [sheet, setSheet] = useState<string | null>(null);
  const starter = useMatchStarter();
  const semis = useCommand();
  const plateStart = useCommand();
  const court = useCommand();

  const bySlot = (slot: string) => state.matches.find((m) => m.slot === slot && m.status !== 'void');
  const sf = [bySlot('C-SF1'), bySlot('C-SF2')].filter(Boolean) as Match[];
  const readySemis = sf.filter((m) => m.status === 'scheduled' && m.teamAId && m.teamBId);
  const bronze = bySlot('C-BR');
  const gf = bySlot('C-GF');
  const champ = state.matches.filter((m) => m.competition === 'championship');
  const plate = state.matches.filter((m) => m.competition === 'plate' && m.status !== 'void');
  const toScore = state.matches.filter((m) => m.status === 'in_progress' || (drafts[m.id] && m.status !== 'void'));
  const ready = finals.plate.readyMatchIds.length;
  const res = finals.results;
  const gfOn = state.stage === 'grand_final';

  const onSaved = (r: CommandResult, m: Match) => {
    setSheet(null);
    const saved = r.state.matches.find((x) => x.id === m.id)!;
    const hi = Math.max(saved.scoreA!, saved.scoreB!);
    const lo = Math.min(saved.scoreA!, saved.scoreB!);
    const pending = r.state.matches.filter((x) => x.status === 'in_progress').sort((a, b) => (a.court ?? 0) - (b.court ?? 0));
    const next = pending.find((x) => (x.court ?? 0) > (m.court ?? 0)) ?? pending[0];
    showToast({
      tone: 'success',
      message: `Saved: ${matchLabel(m, state)}, ${players(teams.get(saved.winnerTeamId!))} ${hi}–${lo}`,
      action: next ? { label: `Court ${next.court}`, run: () => setSheet(next.id) } : undefined,
    });
  };

  const startSemis = async () => {
    const r = await semis.exec({ type: 'StartSemiFinals' });
    if (r) {
      const waiting = (r.outcome.waiting as unknown[]).length;
      showToast({ tone: 'success', message: waiting ? 'One semi-final started; the other is waiting for its court' : 'Both semi-finals started on courts 1 and 2' });
    }
  };
  const startPlate = async (override = false) => {
    const r = await plateStart.exec({ type: 'StartReadyPlateMatches', ...(override ? { override: true } : {}) });
    if (r) showToast({ tone: 'success', message: `${(r.outcome.started as string[]).length} Plate match${(r.outcome.started as string[]).length === 1 ? '' : 'es'} started` });
  };

  // Courts shown under the current filter.
  const courts = data!.view.courts.filter((c) => {
    if (filter === 'all') return true;
    const active = activeMatchOnCourt(state.matches, c.number);
    const queued = state.matches.filter((m) => knockout(m) && m.status === 'scheduled' && m.court === c.number);
    if (filter === 'score') return !!active || toScore.some((m) => m.court === c.number);
    const comp = filter;
    return active?.competition === comp || queued.some((m) => m.competition === comp && m.teamAId && m.teamBId);
  });
  const noCourt = plate.filter((m) => m.status === 'scheduled' && m.teamAId && m.teamBId && m.court === null);

  const champLeft = champ.filter((m) => m.status !== 'completed' && m.status !== 'void').length;
  const plateDone = plate.filter((m) => m.status === 'completed').length;

  return (
    <>
      <TopBar title={state.stage === 'completed' ? 'Tournament complete' : gfOn ? 'Grand Final' : 'Finals'} chip={STAGE_LABEL[state.stage]}>
        <div className="progress-line num">
          <span>
            Championship <strong>{4 - champLeft}/4</strong>
          </span>
          {state.plateStatus === 'active' && (
            <span>
              Plate <strong>{plateDone}/{plate.length}</strong>
            </span>
          )}
        </div>
        <div className="live-controls">
          <div className="segmented four" role="group" aria-label="Show">
            {(
              [
                ['all', 'All courts'],
                ['score', `To score (${toScore.length})`],
                ['championship', 'Champ.'],
                ['plate', 'Plate'],
              ] as const
            ).map(([f, label]) => (
              <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} aria-label={f === 'championship' ? 'Championship' : undefined}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </TopBar>
      <main className="main">
        <StatusBanners onRetryAll={onRetryAll} />

        {finals.frozen.championship && (
          <div className="panel warn" role="alert">
            <p>
              <strong>A tie now decides a semi-final place.</strong> The championship waits until you settle it.
            </p>
            <button className="btn primary block" onClick={() => go('pools')}>
              Settle the tie
            </button>
          </div>
        )}

        {res.champion && (
          <section className="champion-banner" data-testid="champion-banner">
            <IconFinals />
            <div>
              <small>Champions</small>
              <strong>{players(teams.get(res.champion.teamId))}</strong>
            </div>
            <button className="btn small" onClick={() => go('finals')}>
              Results
            </button>
          </section>
        )}
        {state.stage === 'completed' && (
          <div className="banner ok" role="status">
            Every match is decided. The results stay here and on the Finals tab.
          </div>
        )}

        {readySemis.length > 0 && !finals.frozen.championship && (
          <div className="next-round">
            <button className="btn go block big" onClick={() => void startSemis()} disabled={semis.busy}>
              {semis.busy ? 'Starting…' : readySemis.length === 2 ? 'Start semi-finals' : `Start ${readySemis[0]!.slot === 'C-SF1' ? 'Semi-final 1' : 'Semi-final 2'}`}
            </button>
            <p>{readySemis.length === 2 ? 'Semi-final 1 on court 1, Semi-final 2 on court 2.' : `On court ${readySemis[0]!.court}.`}</p>
            {semis.error && <p className="field-error">{semis.error.message}</p>}
          </div>
        )}

        {state.plateStatus === 'pending' && (
          <div className="panel attention">
            <p>
              <strong>Wildcard Plate:</strong> choose which of the {finals.plate.candidates.length} eliminated teams are playing.
            </p>
            <button className="btn primary block" onClick={() => go('finals')}>
              Choose Plate teams
            </button>
          </div>
        )}

        {bronze && bronze.status === 'scheduled' && bronze.teamAId && bronze.teamBId && (
          <div className="next-round">
            <button className="btn go block big" onClick={() => void starter.start(bronze)} disabled={starter.busy || !!activeMatchOnCourt(state.matches, bronze.court!)}>
              Start Bronze playoff
            </button>
            <p>
              Court {bronze.court}: {players(teams.get(bronze.teamAId))} v {players(teams.get(bronze.teamBId))}
              {activeMatchOnCourt(state.matches, bronze.court!) ? '. Waiting for the court to be free.' : '.'}
            </p>
          </div>
        )}

        {gf && gf.teamAId && gf.teamBId && gf.status !== 'completed' && (
          <section className={`gf-hero ${gf.status}`} data-testid="gf-hero">
            <p className="gf-kicker">Grand Final · Court {gf.court}</p>
            <p className="gf-teams">
              <strong>{players(teams.get(gf.teamAId))}</strong>
              <span>v</span>
              <strong>{players(teams.get(gf.teamBId))}</strong>
            </p>
            <p className="gf-status">{gf.status === 'in_progress' ? 'Being played now' : finals.grandFinal.bronzeDone ? 'Ready when you are' : 'After the Bronze playoff'}</p>
            {gf.status === 'in_progress' ? (
              <button className="btn primary block big" onClick={() => setSheet(gf.id)}>
                Enter Grand Final score
              </button>
            ) : (
              <button className={`btn block ${finals.grandFinal.bronzeDone ? 'go big' : 'quiet'}`} onClick={() => void starter.start(gf)}>
                Start Grand Final
              </button>
            )}
          </section>
        )}

        {ready > 0 && !finals.frozen.plate && (
          <div className="next-round">
            <button className={`btn block ${gfOn ? 'quiet' : 'go big'}`} onClick={() => void startPlate(gfOn)} disabled={plateStart.busy}>
              {gfOn ? `Start ${ready} Plate match${ready === 1 ? '' : 'es'} during the final` : `Start ${ready} Plate match${ready === 1 ? '' : 'es'}`}
            </button>
            {plateStart.error && <p className="field-error">{plateStart.error.message}</p>}
          </div>
        )}

        {starter.error && (
          <p className="field-error" role="alert">
            {starter.error.message}
          </p>
        )}
        {court.error && (
          <p className="field-error" role="alert">
            {court.error.message}
          </p>
        )}

        {courts.length === 0 ? (
          <p className="empty">{filter === 'score' ? 'Nothing to score right now.' : 'No courts in use for this.'}</p>
        ) : (
          <ul className="courts">
            {courts.map((c) => (
              <CourtTile
                key={c.number}
                number={c.number}
                state={state}
                teams={teams}
                onEnter={(id) => setSheet(id)}
                onStart={(m) => void starter.start(m)}
                onCourtStatus={async (status) => {
                  const r = await court.exec({ type: 'SetCourtStatus', court: c.number, status });
                  if (r) showToast({ tone: 'info', message: `Court ${c.number}: ${status === 'social' ? 'social play' : 'available'}` });
                }}
                busy={starter.busy || court.busy}
              />
            ))}
          </ul>
        )}

        {noCourt.length > 0 && filter !== 'championship' && (
          <>
            <h2>Waiting for a free court</h2>
            <div className="match-list">
              {noCourt.map((m) => (
                <MatchBox key={m.id} match={m} state={state} teams={teams} onEnter={() => setSheet(m.id)} />
              ))}
            </div>
            <p className="legend">They go on the next court that frees up. To use another court, mark it available or move a match on the Finals tab.</p>
          </>
        )}
        <p className="legend">Courts 1–2 are kept for the championship. Plate matches use courts 3–8 and move to a court as soon as it is free.</p>
      </main>
      {sheet && <ScoreSheet matchId={sheet} onClose={() => setSheet(null)} onSaved={onSaved} />}
      {starter.dialogs}
    </>
  );
}

const STATUS_TEXT = {
  available: 'Available',
  championship: 'Championship match',
  plate: 'Plate match',
  pool: 'Pool match',
  social: 'Social play',
  unavailable: 'Unavailable',
} as const;

function CourtTile({
  number,
  state,
  teams,
  onEnter,
  onStart,
  onCourtStatus,
  busy,
}: {
  number: number;
  state: TournamentState;
  teams: Map<string, Team>;
  onEnter: (id: string) => void;
  onStart: (m: Match) => void;
  onCourtStatus: (s: 'available' | 'social') => void;
  busy: boolean;
}) {
  const { drafts } = useStore();
  const c = state.courts.find((x) => x.number === number)!;
  const active = activeMatchOnCourt(state.matches, number);
  const queued = state.matches
    .filter((m) => knockout(m) && m.status === 'scheduled' && m.court === number)
    .sort((a, b) => Number(!(a.teamAId && a.teamBId)) - Number(!(b.teamAId && b.teamBId)) || a.round - b.round);
  const next = queued[0];
  const last = state.matches
    .filter((m) => knockout(m) && m.status === 'completed' && m.court === number && m.resultType === 'played')
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))[0];
  const status = active ? active.competition : c.manualStatus === 'available' ? 'available' : c.manualStatus;
  // Championship matches waiting to start have their own button at the top, so the tile only names them.
  const shown = active ?? (next?.teamAId && next.teamBId && next.competition === 'plate' ? next : undefined);

  return (
    <li className={`court tile ${status}`} data-testid={`court-${number}`} data-status={status}>
      <div className="court-num num" aria-label={`Court ${number}`}>
        <small>COURT</small>
        {number}
      </div>
      <div className="court-body">
        <div className="court-meta">
          <span className={`tag ${status === 'championship' ? 'champ' : status === 'plate' ? 'plate' : ''}`}>{STATUS_TEXT[status]}</span>
          {c.note && <span className="muted">{c.note}</span>}
        </div>
        {shown ? (
          <MatchBox
            match={shown}
            state={state}
            teams={teams}
            draft={drafts[shown.id]}
            onEnter={() => onEnter(shown.id)}
            onStart={() => onStart(shown)}
            startBusy={busy}
          />
        ) : next ? (
          <p className="muted tile-next">
            Next here: {matchLabel(next, state)} ({sideName(next, 'A', teams, state).text} v {sideName(next, 'B', teams, state).text})
          </p>
        ) : (
          <div className="row tile-idle">
            <span className="muted grow">{c.manualStatus === 'available' ? 'Free' : c.manualStatus === 'social' ? 'Social games, no scores' : 'Not in use'}</span>
            {c.manualStatus === 'available' && (
              <button className="btn quiet small" disabled={busy} onClick={() => onCourtStatus('social')}>
                Mark social
              </button>
            )}
            {c.manualStatus === 'social' && (
              <button className="btn quiet small" disabled={busy} onClick={() => onCourtStatus('available')}>
                Make available
              </button>
            )}
          </div>
        )}
        {last && !active && <p className="muted tile-last">Last: {matchLabel(last, state)}, {players(teams.get(last.winnerTeamId!))} won {Math.max(last.scoreA!, last.scoreB!)}–{Math.min(last.scoreA!, last.scoreB!)}</p>}
      </div>
    </li>
  );
}
