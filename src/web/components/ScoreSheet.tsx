import { useEffect, useMemo, useRef, useState } from 'react';
import { checkScore, type Match, type StandingsImpact, type Team } from '../../engine';
import { ApiError, NetworkError, type CommandResult } from '../lib/api';
import { players, resultText } from '../lib/labels';
import { parseScore, quickScores, toSides } from '../lib/scores';
import { useStore } from '../lib/store';
import { IconCheck, IconClose } from './icons';

type Phase = 'edit' | 'saving' | 'failed' | 'stale' | 'impact';

export function ScoreSheet({ matchId, onClose, onSaved }: { matchId: string; onClose: () => void; onSaved: (r: CommandResult, match: Match) => void }) {
  const { data, drafts, saveScore, discardDraft, dismissToast } = useStore();
  const state = data!.state;
  const match = state.matches.find((m) => m.id === matchId)!;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const teamA = teams.get(match.teamAId!)!;
  const teamB = teams.get(match.teamBId!)!;
  const draft = drafts[matchId];
  const correcting = match.status === 'completed';
  const mode = state.scoringMode;

  // Start from an unsaved draft if there is one, else from the saved result, else blank.
  const initial = draft ?? (correcting ? { scoreA: match.scoreA!, scoreB: match.scoreB! } : null);
  const [entry, setEntry] = useState<'quick' | 'typed'>('quick');
  const [winner, setWinner] = useState<'A' | 'B' | null>(initial ? (initial.scoreA > initial.scoreB ? 'A' : 'B') : null);
  const [loser, setLoser] = useState<number | null>(initial ? Math.min(initial.scoreA, initial.scoreB) : null);
  const [typedA, setTypedA] = useState(initial ? String(initial.scoreA) : '');
  const [typedB, setTypedB] = useState(initial ? String(initial.scoreB) : '');
  const [reason, setReason] = useState(draft?.reason ?? '');
  const [phase, setPhase] = useState<Phase>(draft?.status === 'failed' ? 'failed' : 'edit');
  const [message, setMessage] = useState<string | null>(draft?.error ?? null);
  const [impact, setImpact] = useState<StandingsImpact | null>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    // A leftover toast would cover the Save button.
    dismissToast();
    firstRef.current?.focus();
  }, [dismissToast]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !savingRef.current && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const options = quickScores(mode);
  const candidate = useMemo(() => {
    if (entry === 'quick') {
      if (!winner || loser === null) return null;
      const q = options.find((o) => o.loser === loser);
      return q ? toSides(winner, q) : null;
    }
    const a = parseScore(typedA);
    const b = parseScore(typedB);
    if (typedA.trim() === '' || typedB.trim() === '') return null;
    return { scoreA: a ?? NaN, scoreB: b ?? NaN };
  }, [entry, winner, loser, typedA, typedB, options]);

  const check = candidate ? checkScore(mode, candidate.scoreA, candidate.scoreB) : null;
  const unchanged = correcting && candidate && candidate.scoreA === match.scoreA && candidate.scoreB === match.scoreB && match.resultType === 'played';
  const canSave = !!check?.ok && !unchanged && phase !== 'saving';

  const switchEntry = (to: 'quick' | 'typed') => {
    if (to === 'typed' && candidate && check?.ok) {
      setTypedA(String(candidate.scoreA));
      setTypedB(String(candidate.scoreB));
    }
    if (to === 'quick' && candidate && check?.ok) {
      const q = options.find((o) => o.loser === Math.min(candidate.scoreA, candidate.scoreB));
      if (q && Math.max(candidate.scoreA, candidate.scoreB) === q.winner) {
        setWinner(candidate.scoreA > candidate.scoreB ? 'A' : 'B');
        setLoser(q.loser);
      }
    }
    setEntry(to);
  };

  const save = async (confirmImpact = false) => {
    if (!candidate || !check?.ok || savingRef.current) return;
    savingRef.current = true;
    setPhase('saving');
    setMessage(null);
    try {
      const r = await saveScore({ match, scoreA: candidate.scoreA, scoreB: candidate.scoreB, reason: correcting ? reason.trim() || null : null, confirmImpact });
      onSaved(r, match);
    } catch (e) {
      if (e instanceof NetworkError) {
        setPhase('failed');
        setMessage(e.message);
      } else if (e instanceof ApiError && e.code === 'STALE_MATCH') {
        setPhase('stale');
        setMessage(e.message);
      } else if (e instanceof ApiError && e.code === 'IMPACT_CONFIRMATION_REQUIRED') {
        setImpact((e.body.details?.impact as StandingsImpact) ?? null);
        setPhase('impact');
        setMessage(e.message);
      } else {
        setPhase('edit');
        setMessage(e instanceof Error ? e.message : 'Not saved.');
      }
    } finally {
      savingRef.current = false;
    }
  };

  const resultLine = () => {
    if (!candidate) return <span className="muted">{entry === 'quick' ? (winner ? "Now tap the losing team's score." : 'Tap the team that won.') : 'Type both scores.'}</span>;
    if (!check?.ok) return <span>{check?.reason}</span>;
    const w = check.winner === 'A' ? teamA : teamB;
    const hi = Math.max(candidate.scoreA, candidate.scoreB);
    const lo = Math.min(candidate.scoreA, candidate.scoreB);
    return (
      <span>
        {players(w)} win <span className="big num">{hi}–{lo}</span>
      </span>
    );
  };

  const teamButton = (side: 'A' | 'B', t: Team, ref?: React.Ref<HTMLButtonElement>) => (
    <button ref={ref} type="button" aria-pressed={winner === side} onClick={() => setWinner(side)} disabled={phase === 'saving'}>
      <span className="side">{side}</span>
      <span>
        {players(t)}
        {t.name && <small>{t.name}</small>}
      </span>
      {winner === side ? <IconCheck className="tick" /> : <span />}
    </button>
  );

  const typedRow = (side: 'A' | 'B', t: Team, value: string, set: (v: string) => void, autoFocus?: boolean) => (
    <>
      <label htmlFor={`score-${side}`}>
        {side}: {players(t)}
        {t.name && <small>{t.name}</small>}
      </label>
      <input
        id={`score-${side}`}
        className="input num"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={2}
        enterKeyHint={side === 'A' ? 'next' : 'done'}
        autoComplete="off"
        autoFocus={autoFocus}
        value={value}
        aria-invalid={value !== '' && parseScore(value) === null}
        onChange={(e) => set(e.target.value.replace(/[^\d]/g, '').slice(0, 2))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          if (side === 'A') document.getElementById('score-B')?.focus();
          else if (canSave) void save();
        }}
      />
    </>
  );

  const busy = phase === 'saving';

  return (
    <div className="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
        <div className="sheet-head">
          <h2 id="sheet-title">
            Court {match.court} {match.pool && <span className={`tag pool-${match.pool}`}>Pool {match.pool}</span>}
          </h2>
          <button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Close">
            <IconClose />
          </button>
        </div>

        {correcting && (
          <div className="correction-note">
            Correcting a saved result. Currently: {resultText(match, teams)}.
          </div>
        )}

        {entry === 'quick' ? (
          <>
            <p className="step">1. Who won?</p>
            <div className="pick-team">
              {teamButton('A', teamA, firstRef)}
              {teamButton('B', teamB)}
            </div>
            <p className="step">2. Losing team's score</p>
            <div className="score-grid" role="group" aria-label="Losing team's score">
              {options.map((o) => (
                <button
                  key={o.loser}
                  type="button"
                  className="num"
                  aria-pressed={loser === o.loser}
                  aria-label={`${o.winner}–${o.loser}`}
                  disabled={busy}
                  onClick={() => setLoser(o.loser)}
                >
                  {mode === 'first_to_11' ? o.loser : `${o.winner}–${o.loser}`}
                </button>
              ))}
            </div>
            <button type="button" className="link-btn" onClick={() => switchEntry('typed')}>
              Type both scores instead
            </button>
          </>
        ) : (
          <>
            <p className="step">Scores</p>
            <div className="typed">
              {typedRow('A', teamA, typedA, setTypedA, true)}
              {typedRow('B', teamB, typedB, setTypedB)}
            </div>
            <button type="button" className="link-btn" onClick={() => switchEntry('quick')}>
              Pick the winner instead
            </button>
          </>
        )}

        {correcting && (
          <div className="field" style={{ marginTop: 8 }}>
            <label htmlFor="reason">Reason (optional)</label>
            <input id="reason" className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. entered the wrong way round" />
          </div>
        )}

        <div className={`result-line ${check?.ok ? 'ready' : candidate ? 'bad' : ''}`} aria-live="polite">
          {unchanged ? <span className="muted">This is the score already saved.</span> : resultLine()}
        </div>

        {phase === 'failed' && (
          <div className="banner" role="alert">
            Not saved. {message} Tap Retry when you have signal.
          </div>
        )}
        {phase === 'edit' && message && (
          <p className="field-error" role="alert">
            {message}
          </p>
        )}
        {phase === 'stale' && (
          <div className="banner error" role="alert">
            <span>
              This result was changed on another device. It's now saved as: <strong>{resultText(match, teams)}</strong>. Save again to replace it with your score, or close to keep it.
            </span>
          </div>
        )}
        {phase === 'impact' && (
          <div className="panel warn" role="alert">
            <p>
              <strong>This changes the confirmed final standings.</strong> If you continue, the standings will need confirming again.
            </p>
            <ImpactSummary impact={impact} teams={teams} />
          </div>
        )}

        <div style={{ marginTop: 10 }}>
          {phase === 'impact' ? (
            <button className="btn primary block big" onClick={() => void save(true)}>
              Save correction and update standings
            </button>
          ) : (
            <button className="btn go block big" onClick={() => void save()} disabled={!canSave} aria-busy={busy}>
              {busy ? 'Saving…' : phase === 'failed' ? 'Retry save' : correcting ? 'Save correction' : 'Save result'}
            </button>
          )}
          {draft && phase !== 'saving' && (
            <button
              className="link-btn"
              onClick={() => {
                discardDraft(matchId);
                onClose();
              }}
            >
              Discard unsaved entry
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ImpactSummary({ impact, teams }: { impact: StandingsImpact | null; teams: Map<string, Team> }) {
  if (!impact) return null;
  const name = (entry: string) => {
    const [pos, id] = entry.split(':');
    return `${pos}. ${players(teams.get(id!))}`;
  };
  return (
    <>
      {impact.pools
        .filter((p) => p.before.join() !== p.after.join())
        .map((p) => (
          <div key={p.pool}>
            <h3>Pool {p.pool}</h3>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <div className="grow">
                <div className="label">Now</div>
                <ol className="muted" style={{ paddingLeft: 0, listStyle: 'none', margin: 0, fontSize: 15 }}>
                  {p.before.map((e) => (
                    <li key={e}>{name(e)}</li>
                  ))}
                </ol>
              </div>
              <div className="grow">
                <div className="label">After</div>
                <ol style={{ paddingLeft: 0, listStyle: 'none', margin: 0, fontSize: 15 }}>
                  {p.after.map((e) => (
                    <li key={e}>{name(e)}</li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        ))}
    </>
  );
}
