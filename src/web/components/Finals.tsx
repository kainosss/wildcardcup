// Shared finals pieces: a knockout match card, the Grand Final start dialog,
// and a start helper that handles the Grand Final safeguards.

import { useState, type ReactNode } from 'react';
import { matchLabel, matchScoreRule, sourceLabel, startBlocker, type Match, type Team, type TournamentState } from '../../engine';
import { ApiError, type CommandResult } from '../lib/api';
import type { ScoreDraft } from '../lib/drafts';
import { players, scoringLabel } from '../lib/labels';
import { useCommand, useStore } from '../lib/store';
import { ConfirmDialog } from './Dialog';
import { IconCheck } from './icons';

export const competitionLabel = (m: Match) => (m.competition === 'championship' ? 'Championship' : m.competition === 'plate' ? 'Wildcard Plate' : `Pool ${m.pool}`);

/** Team name, or where the team will come from ("Winner of Semi-final 1"). */
export function sideName(m: Match, side: 'A' | 'B', teams: Map<string, Team>, state: TournamentState): { text: string; known: boolean; team?: Team } {
  const id = side === 'A' ? m.teamAId : m.teamBId;
  if (id) return { text: players(teams.get(id)), known: true, team: teams.get(id) };
  const src = side === 'A' ? m.sourceA : m.sourceB;
  return { text: sourceLabel(src, state), known: false };
}

export function matchStatusText(m: Match, state: TournamentState, draft?: ScoreDraft): string {
  if (draft) return 'Not saved';
  if (m.status === 'void') return 'Not played';
  if (m.status === 'completed') return m.resultType === 'forfeit' ? 'Walkover' : 'Final';
  if (m.status === 'in_progress') return 'To score';
  if (!m.teamAId || !m.teamBId) return 'Waiting for earlier results';
  if (m.court === null) return 'Waiting for a free court';
  const blocker = startBlocker(state, m);
  return blocker ? `Ready · ${blocker.message}` : 'Ready to start';
}

/** One knockout match: label, court, both sides, score, and the next action. */
export function MatchBox({
  match: m,
  state,
  teams,
  draft,
  onEnter,
  onStart,
  startBusy,
  extra,
  big,
}: {
  match: Match;
  state: TournamentState;
  teams: Map<string, Team>;
  draft?: ScoreDraft;
  onEnter: () => void;
  onStart?: () => void;
  startBusy?: boolean;
  extra?: ReactNode;
  big?: boolean;
}) {
  const done = m.status === 'completed' && !draft;
  const a = sideName(m, 'A', teams, state);
  const b = sideName(m, 'B', teams, state);
  const sa = draft ? draft.scoreA : m.scoreA;
  const sb = draft ? draft.scoreB : m.scoreB;
  const winA = done && m.winnerTeamId !== null && m.winnerTeamId === m.teamAId;
  const winB = done && m.winnerTeamId !== null && m.winnerTeamId === m.teamBId;
  const walkover = done && m.resultType === 'forfeit';
  const canStart = !!onStart && m.status === 'scheduled' && !!m.teamAId && !!m.teamBId && m.court !== null && !startBlocker(state, m);
  const line = (s: ReturnType<typeof sideName>, score: number | null, win: boolean, lose: boolean) => (
    <div className={`team-line ${win ? 'winner' : ''} ${lose ? 'loser' : ''}`}>
      <div className={`who ${s.known ? '' : 'tbd'}`}>
        {s.text}
        {win && (
          <span className="win-mark">
            <IconCheck />
            {walkover ? 'Walkover' : 'Won'}
          </span>
        )}
        {s.team?.withdrawnAt && <small>Withdrawn</small>}
      </div>
      <div className="score num">{(done || draft) && !walkover ? score : ''}</div>
    </div>
  );
  const cls = ['match-box', m.competition, m.status, draft && 'unsaved', big && 'big'].filter(Boolean).join(' ');
  return (
    <article className={cls} data-testid={`match-${m.slot}`} data-status={draft ? 'unsaved' : m.status}>
      <header className="match-head">
        <strong>{matchLabel(m, state)}</strong>
        <span className="muted">{m.court ? `Court ${m.court}` : m.status === 'scheduled' ? 'No court yet' : ''}</span>
      </header>
      <p className="score-rule" data-testid="score-rule">{scoringLabel(matchScoreRule(state, m))}</p>
      <p className={`match-status ${draft ? 'warn' : ''}`}>{matchStatusText(m, state, draft)}</p>
      {line(a, sa, winA, winB)}
      <div className="vs" />
      {line(b, sb, winB, winA)}
      <div className="court-actions">
        {draft ? (
          <button className="btn primary" onClick={onEnter}>
            Retry save
          </button>
        ) : m.status === 'in_progress' ? (
          <button className="btn primary big" onClick={onEnter}>
            Enter score
          </button>
        ) : done && !walkover ? (
          <button className="btn quiet small" onClick={onEnter}>
            Edit score
          </button>
        ) : canStart ? (
          <button className="btn go" onClick={onStart} disabled={startBusy} aria-label={`Start ${matchLabel(m, state)}`}>
            Start match
          </button>
        ) : null}
        {extra}
      </div>
    </article>
  );
}

/**
 * Starts a knockout match. The Grand Final goes through its checklist dialog;
 * other matches started during the Grand Final ask before overriding the hold.
 */
export function useMatchStarter() {
  const { data, showToast } = useStore();
  const state = data!.state;
  const cmd = useCommand();
  const [gf, setGf] = useState<Match | null>(null);
  const [held, setHeld] = useState<Match | null>(null);

  const announce = (r: CommandResult | null, m: Match) => {
    if (r) showToast({ tone: 'success', message: `${matchLabel(m, state)} started on court ${m.court}` });
    return r;
  };

  const start = async (m: Match) => {
    if (m.slot === 'C-GF') {
      setGf(m);
      return;
    }
    const r = await cmd.exec({ type: 'StartMatch', matchId: m.id });
    if (!r && cmd.lastError.current instanceof ApiError && cmd.lastError.current.code === 'GRAND_FINAL_IN_PROGRESS') {
      cmd.clearError();
      setHeld(m);
      return;
    }
    announce(r, m);
  };

  const dialogs = (
    <>
      {gf && <GrandFinalDialog match={gf} onClose={() => setGf(null)} />}
      {held && (
        <ConfirmDialog
          title="The Grand Final is on"
          confirmLabel="Start anyway"
          busy={cmd.busy}
          error={cmd.error?.message}
          onCancel={() => setHeld(null)}
          onConfirm={async () => {
            const r = await cmd.exec({ type: 'StartMatch', matchId: held.id, override: true });
            if (announce(r, held)) setHeld(null);
          }}
        >
          <p>New matches are held back while the Grand Final is played. Start {matchLabel(held, state)} on court {held.court} anyway?</p>
        </ConfirmDialog>
      )}
    </>
  );
  return { start, busy: cmd.busy, error: gf || held ? null : cmd.error, dialogs };
}

/** Grand Final checklist: Bronze finished, other matches, social play. Nothing is cancelled. */
export function GrandFinalDialog({ match, onClose }: { match: Match; onClose: () => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const ready = data!.view.finals!.grandFinal;
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const [pause, setPause] = useState(ready.socialCourts.length > 0);
  const cmd = useCommand();
  const others = ready.inProgress.map((id) => state.matches.find((m) => m.id === id)!).filter(Boolean);
  const problems = !ready.bronzeDone || others.length > 0;
  return (
    <ConfirmDialog
      title="Start the Grand Final?"
      confirmLabel={problems ? 'Start anyway' : 'Start Grand Final'}
      busy={cmd.busy}
      error={cmd.error?.message}
      onCancel={onClose}
      onConfirm={async () => {
        const r = await cmd.exec({ type: 'StartMatch', matchId: match.id, ...(problems ? { override: true } : {}), ...(pause && ready.socialCourts.length ? { pauseSocial: true } : {}) });
        if (r) {
          showToast({ tone: 'success', message: 'Grand Final started on court 1' });
          onClose();
        }
      }}
    >
      <p className="gf-finalists">
        <strong>{players(teams.get(match.teamAId!))}</strong>
        <span className="muted"> v </span>
        <strong>{players(teams.get(match.teamBId!))}</strong>
      </p>
      <ul className="checklist">
        <li className={ready.bronzeDone ? 'ok' : 'warn'}>{ready.bronzeDone ? 'Bronze playoff finished' : 'The Bronze playoff has not finished'}</li>
        <li className={others.length ? 'warn' : 'ok'}>
          {others.length === 0 ? (
            'No other matches being played'
          ) : (
            <>
              Still being played (they carry on; nothing is cancelled):
              <ul className="plain">
                {others.map((m) => (
                  <li key={m.id}>
                    {matchLabel(m, state)} · Court {m.court}
                  </li>
                ))}
              </ul>
            </>
          )}
        </li>
        <li className="ok">New Plate matches wait until the Grand Final is over.</li>
      </ul>
      {ready.socialCourts.length > 0 && (
        <label className="row check-row">
          <input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} />
          Pause social play on court{ready.socialCourts.length === 1 ? '' : 's'} {ready.socialCourts.join(', ')} during the final
        </label>
      )}
    </ConfirmDialog>
  );
}

export const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
