import { useMemo } from 'react';
import { players, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { useStore } from '../lib/store';
import { StatusBanners, TopBar } from '../components/Shell';

/**
 * Stage 3 shows who qualifies and how the semi-finals will be paired. The bracket
 * itself (scoring semis, Bronze, Grand Final) is built in Stage 4 and is not faked here.
 */
export function FinalsScreen({ go }: { go: (r: Route) => void }) {
  const { data } = useStore();
  const state = data!.state;
  const view = data!.view;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const q = (pool: 'A' | 'B', pos: number) => {
    const row = view.standings.find((s) => s.pool === pool)?.rows.filter((r) => r.qualifies)[pos - 1];
    return row ? players(teams.get(row.teamId)) : `Pool ${pool} ${pos === 1 ? 'winner' : 'runner-up'}`;
  };
  const final = view.standingsConfirmed;

  return (
    <>
      <TopBar title="Finals" chip={STAGE_LABEL[state.stage]} />
      <main className="main">
        <StatusBanners />
        <div className="banner" role="note">
          The finals bracket is not available yet. It arrives in the next build stage.
        </div>
        <p>{final ? 'Standings are confirmed. The semi-finals will be:' : 'Once the pool standings are confirmed, the semi-finals will be:'}</p>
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
        <p className="muted">After the semis: Bronze match on court 2, then the Grand Final on court 1.</p>
        {!final && (
          <button className="btn quiet block" onClick={() => go('pools')}>
            See standings
          </button>
        )}
      </main>
    </>
  );
}
