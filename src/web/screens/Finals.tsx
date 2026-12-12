import { useMemo, useState } from 'react';
import {
  matchLabel,
  plateEntrants,
  plateSeeding,
  bracketSize,
  PLATE_MIN_ENTRANTS,
  type Match,
  type PlateChoice,
  type Team,
  type TieGroup,
  type TournamentState,
} from '../../engine';
import type { CommandResult } from '../lib/api';
import { players, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { useCommand, useStore } from '../lib/store';
import { ConfirmDialog } from '../components/Dialog';
import { MatchBox, ordinal, useMatchStarter } from '../components/Finals';
import { ScoreSheet } from '../components/ScoreSheet';
import { StatusBanners, TopBar } from '../components/Shell';
import { IconDown, IconFinals, IconUp } from '../components/icons';
import { StandingsTable } from './Pools';

type Section = 'championship' | 'plate' | 'results';

export function FinalsScreen({ go }: { go: (r: Route) => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const view = data!.view;
  const finals = view.finals;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const [section, setSection] = useState<Section>(() =>
    state.stage === 'completed' ? 'results' : state.plateStatus === 'pending' ? 'plate' : 'championship',
  );
  const [sheet, setSheet] = useState<string | null>(null);
  const starter = useMatchStarter();

  if (!finals) return <BeforeFinals go={go} />;

  const onSaved = (r: CommandResult, m: Match) => {
    setSheet(null);
    const saved = r.state.matches.find((x) => x.id === m.id)!;
    showToast({
      tone: 'success',
      message: `Saved: ${matchLabel(m, state)}, ${players(teams.get(saved.winnerTeamId!))} ${Math.max(saved.scoreA!, saved.scoreB!)}–${Math.min(saved.scoreA!, saved.scoreB!)}`,
    });
  };
  const box = (m: Match, extra?: React.ReactNode) => (
    <MatchBox key={m.id} match={m} state={state} teams={teams} onEnter={() => setSheet(m.id)} onStart={() => void starter.start(m)} startBusy={starter.busy} extra={extra} />
  );

  return (
    <>
      <TopBar title="Finals" chip={STAGE_LABEL[state.stage]}>
        <div className="segmented" role="tablist" aria-label="Finals section">
          {(
            [
              ['championship', 'Championship'],
              ['plate', 'Plate'],
              ['results', 'Results'],
            ] as const
          ).map(([s, label]) => (
            <button key={s} role="tab" aria-selected={section === s} aria-pressed={section === s} onClick={() => setSection(s)}>
              {label}
            </button>
          ))}
        </div>
      </TopBar>
      <main className="main">
        <StatusBanners />
        {starter.error && (
          <p className="field-error" role="alert">
            {starter.error.message}
          </p>
        )}
        {section === 'championship' && <Championship state={state} teams={teams} box={box} go={go} />}
        {section === 'plate' && <Plate state={state} teams={teams} box={box} />}
        {section === 'results' && <Results state={state} teams={teams} />}
      </main>
      {sheet && <ScoreSheet matchId={sheet} onClose={() => setSheet(null)} onSaved={onSaved} />}
      {starter.dialogs}
    </>
  );
}

function BeforeFinals({ go }: { go: (r: Route) => void }) {
  const { data } = useStore();
  const state = data!.state;
  const view = data!.view;
  const teams = new Map(state.teams.map((t) => [t.id, t]));
  const q = (pool: 'A' | 'B', pos: number) => {
    const row = view.standings.find((s) => s.pool === pool)?.rows.filter((r) => r.qualifies)[pos - 1];
    return row ? players(teams.get(row.teamId)) : `Pool ${pool} ${pos === 1 ? 'winner' : 'runner-up'}`;
  };
  return (
    <>
      <TopBar title="Finals" chip={STAGE_LABEL[state.stage]} />
      <main className="main">
        <StatusBanners />
        <p>The finals are set up as soon as you confirm the pool standings. As things stand, the semi-finals would be:</p>
        <section className="panel" data-testid="semi-preview">
          <h2 style={{ marginTop: 0 }}>Semi-final 1 · Court 1</h2>
          <p className="matchup">
            <span>A1 {q('A', 1)}</span>
            <span className="vs">v</span>
            <span>B2 {q('B', 2)}</span>
          </p>
        </section>
        <section className="panel">
          <h2 style={{ marginTop: 0 }}>Semi-final 2 · Court 2</h2>
          <p className="matchup">
            <span>B1 {q('B', 1)}</span>
            <span className="vs">v</span>
            <span>A2 {q('A', 2)}</span>
          </p>
        </section>
        <p className="muted">
          Then the Bronze playoff on court 2 and the Grand Final on court 1. {state.plateEnabled ? 'The other 12 teams can enter the Wildcard Plate.' : 'The Wildcard Plate is switched off.'}
        </p>
        <button className="btn quiet block" onClick={() => go('pools')}>
          See standings
        </button>
      </main>
    </>
  );
}

// ---------------------------------------------------------------- championship

function Championship({ state, teams, box, go }: { state: TournamentState; teams: Map<string, Team>; box: (m: Match) => React.ReactNode; go: (r: Route) => void }) {
  const { data } = useStore();
  const finals = data!.view.finals!;
  const champ = state.matches.filter((m) => m.competition === 'championship');
  const order = ['C-SF1', 'C-SF2', 'C-BR', 'C-GF'];
  const res = finals.results;
  const q = finals.qualifiers;
  return (
    <>
      {finals.frozen.championship && (
        <div className="panel warn" role="alert">
          <p>
            <strong>A tie now decides a semi-final place.</strong> Nothing changes until you settle it.
          </p>
          <button className="btn primary block" onClick={() => go('pools')}>
            Settle the tie in Pools
          </button>
        </div>
      )}
      <h2>Qualifiers</h2>
      <ul className="plain qualifiers" data-testid="qualifiers">
        {(['A1', 'A2', 'B1', 'B2'] as const).map((k) => (
          <li key={k}>
            <strong className="num">{k}</strong> {q[k] ? players(teams.get(q[k]!)) : 'To be decided'}
          </li>
        ))}
      </ul>
      <h2>Semi-finals</h2>
      <div className="match-list">{order.slice(0, 2).map((s) => champ.find((m) => m.slot === s)).filter(Boolean).map((m) => box(m!))}</div>
      <h2>Medal matches</h2>
      <p className="legend">The Bronze playoff is played before the Grand Final. Neither starts on its own.</p>
      <div className="match-list">{order.slice(2).map((s) => champ.find((m) => m.slot === s)).filter(Boolean).map((m) => box(m!))}</div>
      {(res.champion || res.bronze) && (
        <>
          <h2>Placings</h2>
          <ol className="placings">
            {[res.champion, res.runnerUp, res.bronze, res.fourth].map((p, i) =>
              p ? (
                <li key={i}>
                  <span className="place num">{ordinal(i + 1)}</span> {players(teams.get(p.teamId))}
                  {p.byWalkover && <small className="muted"> (walkover)</small>}
                </li>
              ) : null,
            )}
          </ol>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Plate

function Plate({ state, teams, box }: { state: TournamentState; teams: Map<string, Team>; box: (m: Match, extra?: React.ReactNode) => React.ReactNode }) {
  const { data, showToast } = useStore();
  const finals = data!.view.finals!;
  const plate = finals.plate;
  const [choosing, setChoosing] = useState(false);
  const [closing, setClosing] = useState(false);
  const start = useCommand();
  const close = useCommand();
  const move = useCommand();
  const matches = new Map(state.matches.map((m) => [m.id, m]));
  const finished = finals.results.plateWinner;
  const canPlay = state.stage === 'finals' || state.stage === 'grand_final';

  if (plate.status === 'pending' || choosing) {
    return <PlateSelection state={state} teams={teams} onDone={() => setChoosing(false)} canCancel={choosing} />;
  }
  if (plate.status === 'skipped' || plate.status === 'closed') {
    return (
      <div className="panel">
        <p>
          <strong>{plate.status === 'skipped' ? 'No Wildcard Plate this time.' : 'The Wildcard Plate was closed early.'}</strong>{' '}
          {plate.status === 'closed' ? 'Results already played are kept. No Plate winner is awarded.' : 'No Plate winner is awarded.'}
        </p>
        {plate.status === 'skipped' && plate.enabled && canPlay && plate.candidates.length >= PLATE_MIN_ENTRANTS && (
          <button className="btn quiet block" onClick={() => setChoosing(true)}>
            Set up the Plate after all
          </button>
        )}
      </div>
    );
  }

  const ready = plate.readyMatchIds.length;
  const courtPicker = (m: Match) =>
    m.status === 'scheduled' && m.teamAId && m.teamBId ? (
      <label className="court-pick">
        <span>Court</span>
        <select
          className="input"
          value={m.court ?? ''}
          disabled={move.busy}
          onChange={async (e) => {
            const court = Number(e.target.value);
            const r = await move.exec({ type: 'MoveMatch', matchId: m.id, court });
            if (r) showToast({ tone: 'info', message: `${matchLabel(m, state)} moved to court ${court}` });
          }}
        >
          {m.court === null && <option value="">None</option>}
          {state.courts.map((c) => (
            <option key={c.number} value={c.number} disabled={c.manualStatus !== 'available'}>
              {c.number}
              {c.manualStatus !== 'available' ? ` (${c.manualStatus})` : c.number <= 2 ? ' (championship)' : ''}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  return (
    <>
      {finished && (
        <section className="champion-banner plate" data-testid="plate-winner">
          <IconFinals />
          <div>
            <small>Wildcard Plate winners</small>
            <strong>{players(teams.get(finished.teamId))}</strong>
          </div>
        </section>
      )}
      <p>
        <strong>{plate.entrants} teams</strong> · {plate.entrants - 1} matches{plate.byes.length ? ` · ${plate.byes.length} byes for the top seeds` : ''}. Winners go through automatically.
      </p>
      {plate.seedTies.some((t) => t.requiresResolution) && <SeedTies ties={plate.seedTies.filter((t) => t.requiresResolution)} teams={teams} live />}
      {ready > 0 && !finals.frozen.plate && (
        <button
          className="btn go block big"
          disabled={start.busy}
          onClick={async () => {
            const r = await start.exec({ type: 'StartReadyPlateMatches', ...(state.stage === 'grand_final' ? { override: true } : {}) });
            if (r) showToast({ tone: 'success', message: `${(r.outcome.started as string[]).length} Plate match(es) started` });
          }}
        >
          {state.stage === 'grand_final' ? `Start ${ready} during the Grand Final` : `Start ${ready} ready match${ready === 1 ? '' : 'es'}`}
        </button>
      )}
      {(start.error || move.error) && <p className="field-error">{(start.error ?? move.error)!.message}</p>}
      {plate.rounds.map((round, i) => (
        <section key={round.round} data-testid={`plate-round-${round.round}`}>
          <h2>
            {round.name === 'Final' ? 'Plate Final' : round.name === 'Opening round' ? 'Opening round' : `${round.name}s`}
          </h2>
          {i === 0 && plate.byes.length > 0 && (
            <p className="legend" data-testid="plate-byes">
              Byes (straight to the next round): {plate.byes.map((id) => `${players(teams.get(id))} (seed ${plate.seeds.indexOf(id) + 1})`).join(', ')}
            </p>
          )}
          <div className="match-list">{round.matchIds.map((id) => matches.get(id)).filter(Boolean).map((m) => box(m!, courtPicker(m!)))}</div>
        </section>
      ))}
      <div className="row" style={{ marginTop: 16 }}>
        {!plate.started && canPlay && (
          <button className="btn quiet grow" onClick={() => setChoosing(true)}>
            Change teams
          </button>
        )}
        {!finished && canPlay && (
          <button className="btn danger grow" onClick={() => setClosing(true)}>
            {plate.started ? 'End the Plate early' : 'Cancel the Plate'}
          </button>
        )}
      </div>
      {closing && (
        <ConfirmDialog
          title={plate.started ? 'End the Plate early?' : 'Cancel the Plate?'}
          confirmLabel={plate.started ? 'End the Plate' : 'Cancel the Plate'}
          danger
          busy={close.busy}
          error={close.error?.message}
          onCancel={() => setClosing(false)}
          onConfirm={async () => {
            const r = await close.exec(plate.started ? { type: 'ClosePlate' } : { type: 'SkipPlate' });
            if (r) {
              setClosing(false);
              showToast({ tone: 'info', message: plate.started ? 'Plate ended. Results played are kept.' : 'Plate cancelled' });
            }
          }}
        >
          <p>{plate.started ? 'Matches not yet played are cancelled. Results already played are kept. There will be no Plate winner.' : 'The Plate draw is removed. You can set it up again later.'}</p>
        </ConfirmDialog>
      )}
    </>
  );
}

const CHOICES: { value: PlateChoice; label: string }[] = [
  { value: 'entered', label: 'Plate' },
  { value: 'social', label: 'Social' },
  { value: 'withdrawn', label: 'Left' },
];

function PlateSelection({ state, teams, onDone, canCancel }: { state: TournamentState; teams: Map<string, Team>; onDone: () => void; canCancel: boolean }) {
  const { data, showToast } = useStore();
  const plate = data!.view.finals!.plate;
  const candidates = plate.candidates.filter((c) => !teams.get(c.teamId)?.withdrawnAt);
  const [choices, setChoices] = useState<Record<string, PlateChoice>>(() =>
    Object.fromEntries(candidates.map((c) => [c.teamId, c.choice ?? 'social'])),
  );
  const [tieOrders, setTieOrders] = useState<Record<string, string[]>>({});
  const gen = useCommand();
  const skip = useCommand();

  const set = (id: string, v: PlateChoice) => setChoices((c) => ({ ...c, [id]: v }));
  const all = (v: PlateChoice) => setChoices(Object.fromEntries(candidates.map((c) => [c.teamId, v])));

  // Preview the seeding exactly as the server will, using the shared engine.
  const preview = useMemo(() => {
    const trial: TournamentState = {
      ...state,
      plateEntries: candidates.map((c) => ({ teamId: c.teamId, choice: choices[c.teamId] ?? 'social' })),
      tiebreaks: [
        ...state.tiebreaks,
        ...Object.entries(tieOrders).map(([groupKey, ids]) => ({ context: 'plate', groupKey, orderedTeamIds: ids, createdAt: '' })),
      ],
    };
    const entrants = plateEntrants(trial);
    const seeding = plateSeeding(trial, entrants);
    return { n: entrants.length, ties: plateSeeding({ ...trial, tiebreaks: state.tiebreaks }, entrants).ties.filter((t) => t.requiresResolution), seeding };
  }, [state, candidates, choices, tieOrders]);

  const n = preview.n;
  const byes = n >= PLATE_MIN_ENTRANTS ? bracketSize(n) - n : 0;
  const tiesOpen = preview.ties.filter((t) => !tieOrders[t.groupKey]);

  const generate = async () => {
    const r = await gen.exec({
      type: 'GeneratePlate',
      entries: choices,
      ...(preview.ties.length ? { tiebreaks: preview.ties.map((t) => ({ groupKey: t.groupKey, orderedTeamIds: tieOrders[t.groupKey] ?? t.teamIds })) } : {}),
    });
    if (r) {
      showToast({ tone: 'success', message: r.outcome.skipped ? 'Not enough teams: no Plate this time' : `Plate drawn: ${r.outcome.entrants} teams, ${r.outcome.matches} matches` });
      onDone();
    }
  };

  return (
    <>
      <h2 style={{ marginTop: 4 }}>Wildcard Plate: who's playing?</h2>
      <p>Nobody is entered automatically. Tap Plate for each team that wants to play on. The rest can play socially.</p>
      <div className="row">
        <button className="btn quiet grow" onClick={() => all('entered')}>
          Select all
        </button>
        <button className="btn quiet grow" onClick={() => all('social')}>
          Clear selection
        </button>
      </div>
      <ul className="list plate-pick" data-testid="plate-candidates">
        {candidates.map((c) => (
          <li key={c.teamId} data-testid={`plate-cand-${teams.get(c.teamId)?.number}`}>
            <div className="names">
              {players(teams.get(c.teamId))}
              <small>
                Pool {c.pool} · {ordinal(c.position)} · {c.wins} W · {c.diff > 0 ? `+${c.diff}` : c.diff}
              </small>
            </div>
            <div className="segmented" role="group" aria-label={`${players(teams.get(c.teamId))}: Plate choice`}>
              {CHOICES.map((o) => (
                <button key={o.value} aria-pressed={choices[c.teamId] === o.value} onClick={() => set(c.teamId, o.value)}>
                  {o.label}
                </button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      {preview.ties.length > 0 && (
        <SeedTies
          ties={preview.ties}
          teams={teams}
          orders={tieOrders}
          onOrder={(key, ids) => setTieOrders((o) => ({ ...o, [key]: ids }))}
        />
      )}
      <div className="panel sticky-summary" data-testid="plate-summary">
        <p style={{ margin: '0 0 8px' }}>
          {n < PLATE_MIN_ENTRANTS ? (
            <>
              <strong>{n} entering.</strong> The Plate needs at least {PLATE_MIN_ENTRANTS} teams.
            </>
          ) : (
            <>
              <strong>{n} entering</strong> · {n - 1} matches{byes ? ` · ${byes} bye${byes === 1 ? '' : 's'} for the top seeds` : ''}
            </>
          )}
        </p>
        {(gen.error || skip.error) && <p className="field-error">{(gen.error ?? skip.error)!.message}</p>}
        <div className="row">
          {canCancel ? (
            <button className="btn quiet grow" onClick={onDone}>
              Cancel
            </button>
          ) : (
            <button
              className="btn quiet grow"
              disabled={skip.busy}
              onClick={async () => {
                const r = await skip.exec({ type: 'SkipPlate' });
                if (r) showToast({ tone: 'info', message: 'No Plate this time' });
              }}
            >
              Skip Plate
            </button>
          )}
          <button className="btn go grow" disabled={n < PLATE_MIN_ENTRANTS || gen.busy || tiesOpen.length > 0} onClick={() => void generate()}>
            {gen.busy ? 'Drawing…' : 'Generate Plate'}
          </button>
        </div>
        {tiesOpen.length > 0 && <p className="hint">Put the level teams in order first (above).</p>}
      </div>
    </>
  );
}

/** Entrants level on position, wins, difference and points: the organiser sets their seeding order. */
function SeedTies({
  ties,
  teams,
  orders,
  onOrder,
  live,
}: {
  ties: TieGroup[];
  teams: Map<string, Team>;
  orders?: Record<string, string[]>;
  onOrder?: (key: string, ids: string[]) => void;
  live?: boolean;
}) {
  const { showToast } = useStore();
  const save = useCommand();
  const [local, setLocal] = useState<Record<string, string[]>>({});
  return (
    <>
      {ties.map((t) => {
        const list = orders?.[t.groupKey] ?? local[t.groupKey] ?? t.teamIds;
        const setList = (ids: string[]) => (onOrder ? onOrder(t.groupKey, ids) : setLocal((l) => ({ ...l, [t.groupKey]: ids })));
        const mv = (i: number, d: -1 | 1) => {
          const next = list.slice();
          [next[i], next[i + d]] = [next[i + d]!, next[i]!];
          setList(next);
        };
        return (
          <section key={t.groupKey} className="panel attention">
            <h3 style={{ marginTop: 0 }}>Level on everything: set the seeding order</h3>
            <p className="hint">Same pool position, wins, points difference and points won. Decide by coin toss or any method you like.</p>
            <ol className="order-list">
              {list.map((id, i) => (
                <li key={id}>
                  <span className="num pos">{i + 1}</span>
                  <span className="names">{players(teams.get(id))}</span>
                  <button className="icon-btn" aria-label={`Move ${players(teams.get(id))} up`} disabled={i === 0} onClick={() => mv(i, -1)}>
                    <IconUp />
                  </button>
                  <button className="icon-btn" aria-label={`Move ${players(teams.get(id))} down`} disabled={i === list.length - 1} onClick={() => mv(i, 1)}>
                    <IconDown />
                  </button>
                </li>
              ))}
            </ol>
            {!live && onOrder && !orders?.[t.groupKey] && (
              <button className="btn primary block" onClick={() => onOrder(t.groupKey, list)}>
                Use this order
              </button>
            )}
            {live && (
              <button
                className="btn primary block"
                disabled={save.busy}
                onClick={async () => {
                  const r = await save.exec({ type: 'ResolveTie', groupKey: t.groupKey, orderedTeamIds: list, confirmImpact: true });
                  if (r) showToast({ tone: 'success', message: 'Seeding order saved' });
                }}
              >
                Save order
              </button>
            )}
            {save.error && <p className="field-error">{save.error.message}</p>}
          </section>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- results

function Results({ state, teams }: { state: TournamentState; teams: Map<string, Team> }) {
  const { data } = useStore();
  const view = data!.view;
  const res = view.finals!.results;
  const name = (id: string | undefined) => (id ? players(teams.get(id)) : '');
  const gf = state.matches.find((m) => m.slot === 'C-GF' && m.status === 'completed');
  const s = res.stats;
  const leader = (rows: typeof s.mostPoolPoints, unit: string) =>
    rows.length ? `${rows.map((r) => name(r.teamId)).join(', ')} (${rows[0]!.value > 0 && unit === 'diff' ? '+' : ''}${rows[0]!.value}${unit === 'diff' ? '' : ` ${unit}`})` : '—';
  const knockouts = state.matches
    .filter((m) => m.competition !== 'pool' && m.status === 'completed')
    .sort((a, b) => (a.competition === b.competition ? a.round - b.round : a.competition === 'championship' ? -1 : 1));

  return (
    <>
      {!res.complete && (
        <p className="banner" role="status">
          {res.championshipComplete ? 'The championship is decided. The Plate is still going.' : 'The finals are still being played. Placings fill in as results come in.'}
        </p>
      )}
      <section className="podium" data-testid="podium">
        <div className="podium-champion">
          <IconFinals />
          <small>Champions</small>
          <strong>{res.champion ? name(res.champion.teamId) : 'To be decided'}</strong>
          {gf && <span>Won the Grand Final {Math.max(gf.scoreA!, gf.scoreB!)}–{Math.min(gf.scoreA!, gf.scoreB!)}{gf.resultType === 'forfeit' ? ' (walkover)' : ''}</span>}
        </div>
        <ol className="podium-places">
          <li>
            <span className="place">2nd</span>
            {res.runnerUp ? name(res.runnerUp.teamId) : '—'}
          </li>
          <li>
            <span className="place">3rd</span>
            {res.bronze ? name(res.bronze.teamId) : '—'}
          </li>
          <li>
            <span className="place">4th</span>
            {res.fourth ? name(res.fourth.teamId) : '—'}
          </li>
        </ol>
        {state.plateStatus !== 'skipped' && (
          <div className="podium-plate">
            <small>Wildcard Plate</small>
            <strong>{res.plateWinner ? name(res.plateWinner.teamId) : state.plateStatus === 'closed' ? 'Not awarded' : 'To be decided'}</strong>
          </div>
        )}
      </section>

      <h2>The day in numbers</h2>
      <dl className="kv panel stats" data-testid="stats">
        <dt>Matches played</dt>
        <dd className="num">{s.played}</dd>
        <dt>Forfeits and walkovers</dt>
        <dd className="num">{s.forfeits}</dd>
        <dt>Points scored</dt>
        <dd className="num">{s.totalPoints}</dd>
        <dt>Most pool points</dt>
        <dd>{leader(s.mostPoolPoints, 'pts')}</dd>
        <dt>Best pool difference</dt>
        <dd>{leader(s.bestPoolDifference, 'diff')}</dd>
        <dt>Fewest conceded in the pools</dt>
        <dd>{leader(s.fewestPoolConceded, 'pts')}</dd>
      </dl>
      <p className="legend">Points and leaders count played games only, so forfeits, walkovers and byes don't distort them. Leaders are among teams that played all 7 pool games.</p>
      {s.closestMatches.length > 0 && (
        <>
          <h3>Closest matches</h3>
          <ul className="plain">
            {s.closestMatches.map((c) => {
              const m = state.matches.find((x) => x.id === c.matchId)!;
              return (
                <li key={c.matchId}>
                  {matchLabel(m, state)}: {name(m.teamAId!)} {m.scoreA}–{m.scoreB} {name(m.teamBId!)}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {knockouts.length > 0 && (
        <>
          <h2>Finals results</h2>
          <ul className="plain results-list">
            {knockouts.map((m) => (
              <li key={m.id}>
                <strong>{matchLabel(m, state)}:</strong> {name(m.winnerTeamId!)} beat {name((m.winnerTeamId === m.teamAId ? m.teamBId : m.teamAId)!)}{' '}
                {m.resultType === 'forfeit' ? '(walkover)' : `${Math.max(m.scoreA!, m.scoreB!)}–${Math.min(m.scoreA!, m.scoreB!)}`}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Final pool standings</h2>
      {view.standings.map((t) => (
        <div key={t.pool}>
          <h3>Pool {t.pool}</h3>
          <StandingsTable table={t} teams={teams} />
        </div>
      ))}
    </>
  );
}
