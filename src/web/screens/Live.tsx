import { useMemo, useState } from 'react';
import { isFinalsStage, matchScoreRule, startBlocker, type Match, type Team, type TournamentState } from '../../engine';
import { LiveFinals } from './LiveFinals';
import { NetworkError } from '../lib/api';
import type { ScoreDraft } from '../lib/drafts';
import { players, scoringLabel, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { errorText, useCommand, useStore } from '../lib/store';
import { ScoreSheet } from '../components/ScoreSheet';
import { StatusBanners, TopBar } from '../components/Shell';
import { IconCheck, IconLeft, IconRight } from '../components/icons';

export function LiveScreen({ go }: { go: (r: Route) => void }) {
  const { data, drafts, saveScore, showToast } = useStore();
  const state = data!.state;
  const view = data!.view;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const current = state.currentRound;
  const [viewRound, setViewRound] = useState<number>(current ?? 1);
  const [followCurrent, setFollowCurrent] = useState(true);
  const [onlyOutstanding, setOnlyOutstanding] = useState(false);
  const [sheet, setSheet] = useState<string | null>(null);
  const start = useCommand();
  const startOne = useCommand();

  // Follow the live round unless the organiser has browsed elsewhere.
  const round = followCurrent ? (current ?? 1) : viewRound;
  const poolStarted = state.matches.some((m) => m.competition === 'pool');

  if (!poolStarted) {
    return (
      <>
        <TopBar title={state.name} chip={STAGE_LABEL[state.stage]} />
        <main className="main">
          <StatusBanners />
          <div className="empty">
            <p>
              <strong>Pool play hasn't started.</strong>
            </p>
            {state.stage === 'registration' ? (
              <>
                <p>{view.registration.registered} of 16 teams registered.</p>
                <button className="btn primary big" onClick={() => go('teams')}>
                  Go to teams
                </button>
              </>
            ) : (
              <>
                <p>The pools are drawn but not confirmed.</p>
                <button className="btn primary big" onClick={() => go('pools')}>
                  Review the pools
                </button>
              </>
            )}
          </div>
        </main>
      </>
    );
  }

  const roundMatches = state.matches.filter((m) => m.competition === 'pool' && m.round === round).sort((a, b) => (a.court ?? 0) - (b.court ?? 0));
  const isCurrent = round === current;
  const outstanding = roundMatches.filter((m) => m.status !== 'completed' || drafts[m.id]);
  const shown = isCurrent && onlyOutstanding ? outstanding : roundMatches;
  const nextRound = view.round.nextRound;
  const notStarted = current === null;

  const onSaved = (r: { outcome: Record<string, unknown>; state: TournamentState }, m: Match) => {
    setSheet(null);
    const saved = r.state.matches.find((x) => x.id === m.id)!;
    const winner = teams.get(saved.winnerTeamId!);
    const hi = Math.max(saved.scoreA!, saved.scoreB!);
    const lo = Math.min(saved.scoreA!, saved.scoreB!);
    const pending = r.state.matches
      .filter((x) => x.competition === 'pool' && x.round === r.state.currentRound && x.status === 'in_progress')
      .sort((a, b) => (a.court ?? 0) - (b.court ?? 0));
    const next = pending.find((x) => (x.court ?? 0) > (m.court ?? 0)) ?? pending[0];
    showToast({
      tone: 'success',
      message: `Saved: Court ${m.court}, ${players(winner)} ${hi}–${lo}`,
      action: next ? { label: `Court ${next.court}`, run: () => setSheet(next.id) } : undefined,
    });
  };

  const startRound = async () => {
    const r = await start.exec({ type: 'StartNextRound' });
    if (r) {
      setFollowCurrent(true);
      setOnlyOutstanding(false);
      const waiting = (r.outcome.waiting as unknown[] | undefined)?.length ?? 0;
      showToast({ tone: 'success', message: `Round ${r.outcome.round} started${waiting ? ` (${waiting} waiting for a court)` : ''}` });
    }
  };

  const retryAll = async () => {
    let ok = 0;
    let failed = 0;
    for (const d of Object.values(drafts)) {
      const m = state.matches.find((x) => x.id === d.matchId);
      if (!m) continue;
      try {
        await saveScore({ match: m, scoreA: d.scoreA, scoreB: d.scoreB, reason: d.reason });
        ok++;
      } catch (e) {
        failed++;
        if (!(e instanceof NetworkError)) showToast({ tone: 'error', message: `Court ${m.court}: ${errorText(e)}` });
      }
    }
    if (ok) showToast({ tone: failed ? 'info' : 'success', message: `${ok} saved${failed ? `, ${failed} still not saved` : ''}` });
    else if (failed) showToast({ tone: 'error', message: 'Still not saved. Check your connection.' });
  };

  if (isFinalsStage(state.stage)) return <LiveFinals go={go} onRetryAll={() => void retryAll()} />;

  const browse = (to: number) => {
    setFollowCurrent(to === current);
    setViewRound(to);
  };

  const roundComplete = view.round.canStartNextRound && !notStarted;

  return (
    <>
      <TopBar title={notStarted ? 'Ready to start' : `Round ${current} of 7`} chip={STAGE_LABEL[state.stage]}>
        {!notStarted && (
          <>
            <div className="progress-line num">
              <span>
                <strong>{view.round.recorded}/{view.round.matchesInRound}</strong> results this round
              </span>
              <span>
                Pool <strong>{view.progress.poolMatchesCompleted}/{view.progress.poolMatchesTotal}</strong>
              </span>
            </div>
            <div className="bar" aria-hidden="true">
              <span style={{ width: `${(view.round.recorded / Math.max(1, view.round.matchesInRound)) * 100}%` }} />
            </div>
          </>
        )}
        {isCurrent && !notStarted && state.stage === 'pool_play' && (
          <div className="live-controls">
            <div className="segmented" role="group" aria-label="Show">
              <button aria-pressed={!onlyOutstanding} onClick={() => setOnlyOutstanding(false)}>
                All courts
              </button>
              <button aria-pressed={onlyOutstanding} onClick={() => setOnlyOutstanding(true)}>
                To score ({outstanding.length})
              </button>
            </div>
          </div>
        )}
      </TopBar>
      <main className="main">
        <StatusBanners onRetryAll={() => void retryAll()} />

        {state.stage === 'standings_review' && (
          <div className="panel warn">
            <p>
              <strong>All 56 pool results are in.</strong> Review and confirm the final standings before the finals.
            </p>
            <button className="btn primary block" onClick={() => go('pools')}>
              Review final standings
            </button>
          </div>
        )}

        {(notStarted || roundComplete) && state.stage === 'pool_play' && nextRound && (
          <div className="next-round">
            <button className="btn go block big" onClick={() => void startRound()} disabled={start.busy}>
              {start.busy ? 'Starting…' : `Start Round ${nextRound}`}
            </button>
            <p>
              {notStarted
                ? 'Puts all 8 Round 1 matches on court.'
                : `All ${view.round.matchesInRound} results are in. Start when players are ready.`}
            </p>
            {start.error && (
              <p className="field-error" role="alert">
                {start.error.message}
              </p>
            )}
          </div>
        )}

        <div className="round-nav">
          <button className="icon-btn" aria-label="Previous round" disabled={round <= 1} onClick={() => browse(round - 1)}>
            <IconLeft />
          </button>
          <div className="center">
            Round {round}
            <small>{round === current ? 'Current round' : current !== null && round < current ? 'Finished' : notStarted && round === 1 ? 'First up' : 'Coming up'}</small>
          </div>
          <button className="icon-btn" aria-label="Next round" disabled={round >= 7} onClick={() => browse(round + 1)}>
            <IconRight />
          </button>
        </div>
        {!followCurrent && current !== null && (
          <button className="btn quiet block small" onClick={() => setFollowCurrent(true)}>
            Back to Round {current}
          </button>
        )}

        {startOne.error && (
          <p className="field-error" role="alert">
            {startOne.error.message}
          </p>
        )}

        {shown.length === 0 ? (
          <p className="empty">Every court in this round has a result.</p>
        ) : (
          <ul className="courts">
            {shown.map((m) => (
              <CourtCard
                key={m.id}
                match={m}
                teams={teams}
                draft={drafts[m.id]}
                state={state}
                onEnter={() => setSheet(m.id)}
                onStart={() => void startOne.exec({ type: 'StartMatch', matchId: m.id })}
                startBusy={startOne.busy}
              />
            ))}
          </ul>
        )}
        {notStarted && <p className="legend">Courts 1–4 are Pool A, courts 5–8 are Pool B.</p>}
      </main>
      {sheet && <ScoreSheet matchId={sheet} onClose={() => setSheet(null)} onSaved={onSaved} />}
    </>
  );
}

export function CourtCard({
  match: m,
  teams,
  draft,
  state,
  onEnter,
  onStart,
  startBusy,
}: {
  match: Match;
  teams: Map<string, Team>;
  draft?: ScoreDraft;
  state: TournamentState;
  onEnter: () => void;
  onStart: () => void;
  startBusy: boolean;
}) {
  const a = teams.get(m.teamAId!);
  const b = teams.get(m.teamBId!);
  const done = m.status === 'completed';
  const live = m.status === 'in_progress';
  const unsaved = !!draft;
  const blocker = m.status === 'scheduled' ? startBlocker(state, m) : null;
  const currentRound = state.currentRound ?? 0;
  const waiting = m.status === 'scheduled' && m.round <= currentRound;
  const canStartEarly = m.status === 'scheduled' && !blocker && state.stage === 'pool_play' && currentRound > 0;

  const cls = ['court', done && !unsaved && 'done', unsaved && 'unsaved', waiting && 'waiting', m.status === 'scheduled' && !waiting && (currentRound === 0 ? 'preview' : 'idle')]
    .filter(Boolean)
    .join(' ');

  let status: string;
  if (unsaved) status = 'Not saved';
  else if (done) status = m.resultType === 'forfeit' ? 'Forfeit' : 'Final';
  else if (live) status = 'To score';
  else if (waiting) status = `Waiting: ${blocker?.message ?? 'not started'}`;
  else status = 'Scheduled';

  const sa = unsaved ? draft.scoreA : m.scoreA;
  const sb = unsaved ? draft.scoreB : m.scoreB;
  const winA = done && !unsaved && m.winnerTeamId === m.teamAId;
  const winB = done && !unsaved && m.winnerTeamId === m.teamBId;

  const line = (t: Team | undefined, score: number | null, win: boolean, lose: boolean) => (
    <div className={`team-line ${win ? 'winner' : ''} ${lose ? 'loser' : ''}`}>
      <div className="who">
        {players(t)}
        {win && (
          <span className="win-mark">
            <IconCheck />
            Won
          </span>
        )}
        {t?.name && <small>{t.name}</small>}
        {t?.withdrawnAt && <small>Withdrawn</small>}
      </div>
      <div className="score num" aria-label={score === null ? undefined : `${score} points`}>
        {done || unsaved ? score : ''}
      </div>
    </div>
  );

  return (
    <li className={cls} data-testid={`court-${m.court}`} data-status={unsaved ? 'unsaved' : m.status}>
      <div className="court-num num" aria-label={`Court ${m.court}`}>
        <small>COURT</small>
        {m.court}
      </div>
      <div className="court-body">
        <div className="court-meta">
          {m.pool && <span className={`tag pool-${m.pool}`}>Pool {m.pool}</span>}
          <span className={unsaved ? 'tag warn' : undefined}>{status}</span>
          <span className="muted" data-testid="score-rule">{scoringLabel(matchScoreRule(state, m))}</span>
        </div>
        {line(a, sa, winA, winB)}
        <div className="vs" />
        {line(b, sb, winB, winA)}
        <div className="court-actions">
          {unsaved ? (
            <button className="btn primary" onClick={onEnter}>
              Retry save
            </button>
          ) : live ? (
            <button className="btn primary big" onClick={onEnter}>
              Enter score
            </button>
          ) : done ? (
            <button className="btn quiet small" onClick={onEnter}>
              Edit score
            </button>
          ) : canStartEarly ? (
            <button className="btn quiet small" onClick={onStart} disabled={startBusy}>
              Start this match now
            </button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

