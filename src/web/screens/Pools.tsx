import { useMemo, useState } from 'react';
import { isFinalsStage, type PoolId, type PoolStandings, type Team, type TieGroup } from '../../engine';
import { ApiError } from '../lib/api';
import { players, STAGE_LABEL } from '../lib/labels';
import type { Route } from '../lib/router';
import { useCommand, useStore } from '../lib/store';
import { ConfirmDialog } from '../components/Dialog';
import { StatusBanners, TopBar } from '../components/Shell';
import { IconDown, IconUp } from '../components/icons';
import { ImpactPreview, type Impact } from '../components/Impact';

export function PoolsScreen({ go }: { go: (r: Route) => void }) {
  const { data } = useStore();
  const state = data!.state;

  if (state.stage === 'registration') {
    return (
      <>
        <TopBar title="Pools" chip={STAGE_LABEL[state.stage]} />
        <main className="main">
          <StatusBanners />
          <div className="empty">
            <p>
              <strong>The pools are drawn once all 16 teams are registered.</strong>
            </p>
            <p>{state.teams.length} of 16 teams so far.</p>
            <button className="btn primary big" onClick={() => go('teams')}>
              Go to teams
            </button>
          </div>
        </main>
      </>
    );
  }
  if (state.stage === 'pool_draw') return <DrawReview go={go} />;
  return <Standings go={go} />;
}

function poolTeams(teams: Team[], pool: PoolId) {
  return teams.filter((t) => t.pool === pool).sort((a, b) => (a.poolSlot ?? 0) - (b.poolSlot ?? 0));
}

function DrawReview({ go }: { go: (r: Route) => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const regen = useCommand();
  const back = useCommand();
  const confirm = useCommand();
  const [confirming, setConfirming] = useState(false);

  return (
    <>
      <TopBar title="Pool draw" chip="Not confirmed" />
      <main className="main">
        <StatusBanners />
        <p>Check the two pools. You can redraw as many times as you like until you confirm.</p>
        <div className="pools">
          {(['A', 'B'] as const).map((p) => (
            <section key={p} className="panel" aria-label={`Pool ${p}`} data-testid={`draw-${p}`}>
              <div className={`pool-head ${p}`}>
                <h2>Pool {p}</h2>
                <span className={`tag pool-${p}`}>Courts {p === 'A' ? '1–4' : '5–8'}</span>
              </div>
              <ol className="draw-list">
                {poolTeams(state.teams, p).map((t) => (
                  <li key={t.id}>
                    <span className="names">{players(t)}</span>
                    {t.name && <small> · {t.name}</small>}
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
        {(regen.error || back.error) && <p className="field-error">{(regen.error ?? back.error)!.message}</p>}
        <button className="btn go block big" onClick={() => setConfirming(true)}>
          Confirm pools
        </button>
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn quiet grow" disabled={regen.busy} onClick={() => void regen.exec({ type: 'GeneratePools' }).then((r) => r && showToast({ tone: 'info', message: 'Pools redrawn' }))}>
            {regen.busy ? 'Drawing…' : 'Redraw'}
          </button>
          <button
            className="btn quiet grow"
            disabled={back.busy}
            onClick={async () => {
              if (await back.exec({ type: 'ReturnToRegistration' })) go('teams');
            }}
          >
            Back to teams
          </button>
        </div>
      </main>
      {confirming && (
        <ConfirmDialog
          title="Confirm the pools?"
          confirmLabel="Confirm and create fixtures"
          busy={confirm.busy}
          error={confirm.error?.message}
          onCancel={() => setConfirming(false)}
          onConfirm={async () => {
            const r = await confirm.exec({ type: 'ConfirmPools' });
            if (r) {
              setConfirming(false);
              showToast({ tone: 'success', message: 'Pools confirmed. 56 matches created.' });
              go('live');
            }
          }}
        >
          <ul className="plain">
            <li>Teams are locked: no adding or deleting (spelling fixes are still allowed).</li>
            <li>All 56 pool matches are created: 7 rounds of 8, courts 1–4 for Pool A and 5–8 for Pool B.</li>
            <li>The scoring format can no longer change.</li>
            <li>Nothing starts until you press Start Round 1.</li>
          </ul>
        </ConfirmDialog>
      )}
    </>
  );
}

function Standings({ go }: { go: (r: Route) => void }) {
  const { data, showToast } = useStore();
  const state = data!.state;
  const view = data!.view;
  const teams = useMemo(() => new Map(state.teams.map((t) => [t.id, t])), [state.teams]);
  const [pool, setPool] = useState<PoolId>('A');
  const [confirming, setConfirming] = useState(false);
  const confirm = useCommand();
  const table = view.standings.find((s) => s.pool === pool);
  const review = state.stage === 'standings_review';
  const final = view.standingsConfirmed;
  const unresolved = view.standings.flatMap((s) => s.unresolvedTies.filter((g) => g.requiresResolution));
  const { poolMatchesCompleted: done, poolMatchesTotal: total } = view.progress;

  return (
    <>
      <TopBar title="Standings" chip={final ? 'Final' : 'Provisional'}>
        <div className="segmented" role="tablist" aria-label="Pool">
          {(['A', 'B'] as const).map((p) => (
            <button key={p} role="tab" aria-selected={pool === p} aria-pressed={pool === p} onClick={() => setPool(p)}>
              Pool {p}
            </button>
          ))}
        </div>
      </TopBar>
      <main className="main">
        <StatusBanners />
        {!final && isFinalsStage(state.stage) && (
          <div className="panel attention" role="alert">
            <p>
              <strong>A correction has left teams level.</strong> Settle the tie below. Finals places it decides wait until then.
            </p>
          </div>
        )}
        {!final && !review && !isFinalsStage(state.stage) && (
          <p className="muted">
            Provisional: {done} of {total} pool results entered.
          </p>
        )}
        {review && !final && (
          <div className="panel attention">
            <h2 style={{ marginTop: 0 }}>All 56 results are in</h2>
            {unresolved.length > 0 ? (
              <p>
                Settle {unresolved.length === 1 ? 'the tie' : `the ${unresolved.length} ties`} below, then confirm the final standings.
              </p>
            ) : (
              <p>Check both pools, then confirm. The top two in each pool go to the semi-finals.</p>
            )}
            <button className="btn go block big" disabled={unresolved.length > 0} onClick={() => setConfirming(true)}>
              Confirm final standings
            </button>
          </div>
        )}
        {final && (
          <div className="banner ok" role="status">
            <span>Final standings confirmed.</span>
            <button className="btn small" onClick={() => go('finals')}>
              See qualifiers
            </button>
          </div>
        )}
        {table && <StandingsTable table={table} teams={teams} />}
        {table && table.tieGroups.map((g) => <TiePanel key={g.groupKey} group={g} table={table} teams={teams} standingsFinal={final} />)}
        <div className="legend">
          <p>
            <strong>Q</strong> qualifies for the semi-finals. <strong>T</strong> before a position means tied. Order: wins, then points difference, then points won, then head-to-head.
          </p>
          <p>Forfeits count as 11–0. Withdrawn teams are listed last and can't qualify.</p>
        </div>
      </main>
      {confirming && (
        <ConfirmDialog
          title="Confirm final standings?"
          confirmLabel="Confirm standings"
          busy={confirm.busy}
          error={confirm.error?.message}
          onCancel={() => setConfirming(false)}
          onConfirm={async () => {
            const r = await confirm.exec({ type: 'ConfirmStandings' });
            if (r) {
              setConfirming(false);
              showToast({ tone: 'success', message: 'Standings confirmed' });
            }
          }}
        >
          <p>These qualify:</p>
          <ul className="plain">
            {view.standings.map((s) =>
              s.rows
                .filter((row) => row.qualifies)
                .map((row) => (
                  <li key={row.teamId}>
                    <strong>
                      {s.pool}
                      {row.position}
                    </strong>{' '}
                    {players(teams.get(row.teamId))}
                  </li>
                )),
            )}
          </ul>
          <p className="muted">You can still correct a result later; you'll be shown what changes.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

export function StandingsTable({ table, teams }: { table: PoolStandings; teams: Map<string, Team> }) {
  return (
    <div className="table-wrap">
      <table className="standings" data-testid={`standings-${table.pool}`}>
        <caption className="sr-only">Pool {table.pool} standings</caption>
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col" className="team">
              Team
            </th>
            <th scope="col" title="Played">
              P
            </th>
            <th scope="col" title="Won">
              W
            </th>
            <th scope="col" title="Lost">
              L
            </th>
            <th scope="col" className="hide-xs" title="Points for">
              PF
            </th>
            <th scope="col" className="hide-xs" title="Points against">
              PA
            </th>
            <th scope="col" title="Points difference">
              +/−
            </th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => {
            const t = teams.get(row.teamId);
            const forfeits = row.forfeitWins + row.forfeitLosses;
            return (
              <tr key={row.teamId} className={[row.qualifies ? 'q' : '', row.withdrawn ? 'withdrawn' : '', row.tied ? 'tied' : ''].join(' ').trim() || undefined}>
                <td className="num pos">{row.withdrawn ? '–' : row.positionLabel}</td>
                <td className="team">
                  <span className="names">{players(t)}</span>
                  <small>
                                        {row.withdrawn && 'Withdrawn '}
                    {row.resolvedBy === 'manual' && 'Tie settled by you '}
                    {row.resolvedBy === 'head_to_head' && 'Head-to-head '}
                    {forfeits > 0 && `${forfeits} forfeit${forfeits === 1 ? '' : 's'}`}
                  </small>
                </td>
                <td className="num">{row.played}</td>
                <td className="num w">{row.wins}</td>
                <td className="num">{row.losses}</td>
                <td className="num hide-xs">{row.pointsFor}</td>
                <td className="num hide-xs">{row.pointsAgainst}</td>
                <td className="num">{row.diff > 0 ? `+${row.diff}` : row.diff}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A tie the rules can't split (same wins, difference and points, no head-to-head answer).
 * Shown only when it matters (a qualifying place) or once it has been settled.
 */
function TiePanel({ group, table, teams, standingsFinal }: { group: TieGroup; table: PoolStandings; teams: Map<string, Team>; standingsFinal: boolean }) {
  const { showToast, data } = useStore();
  const state = data!.state;
  const finals = isFinalsStage(state.stage);
  const current = table.rows.filter((r) => group.teamIds.includes(r.teamId)).map((r) => r.teamId);
  const [order, setOrder] = useState<string[] | null>(null);
  const [needsImpact, setNeedsImpact] = useState(false);
  const [impact, setImpact] = useState<Impact | null>(null);
  const save = useCommand();
  if (!group.requiresResolution && !group.resolved) return null;
  const editing = order !== null;
  const list = order ?? current;
  const move = (i: number, d: -1 | 1) => {
    const next = list.slice();
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    setOrder(next);
  };
  const last = group.position + group.teamIds.length - 1;

  return (
    <section className={`panel ${group.requiresResolution && !group.resolved ? 'attention' : ''}`} aria-label="Tie">
      <h2 style={{ marginTop: 0 }}>
        {group.resolved ? 'Tie settled' : 'Tie to settle'}: places {group.position}–{last}
      </h2>
      {!editing ? (
        <>
          <p>{group.resolved ? 'You set this order.' : 'These teams are level on wins, points difference and points won, and head-to-head does not separate them. Decide the order (for example by a tie-break game or coin toss).'}</p>
          <button className="btn primary block" onClick={() => setOrder(current)}>
            {group.resolved ? 'Change order' : 'Set the order'}
          </button>
        </>
      ) : (
        <>
          <ol className="order-list">
            {list.map((id, i) => (
              <li key={id}>
                <span className="num pos">{group.position + i}</span>
                <span className="names">{players(teams.get(id))}</span>
                <button className="icon-btn" aria-label={`Move ${players(teams.get(id))} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <IconUp />
                </button>
                <button className="icon-btn" aria-label={`Move ${players(teams.get(id))} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                  <IconDown />
                </button>
              </li>
            ))}
          </ol>
          {finals && impact && (
            <div className="panel warn">
              <p>
                <strong>This order changes the finals.</strong>
              </p>
              <ImpactPreview impact={impact} state={state} teams={teams} />
            </div>
          )}
          {!finals && (needsImpact || standingsFinal) && <p className="field-error">Changing this order changes the confirmed standings. They will need confirming again.</p>}
          {save.error && !(save.error instanceof ApiError && save.error.code === 'IMPACT_CONFIRMATION_REQUIRED') && <p className="field-error">{save.error.message}</p>}
          <div className="row">
            <button className="btn quiet grow" onClick={() => setOrder(null)}>
              Cancel
            </button>
            <button
              className="btn primary grow"
              disabled={save.busy}
              onClick={async () => {
                const r = await save.exec({ type: 'ResolveTie', groupKey: group.groupKey, orderedTeamIds: list, ...(needsImpact || (standingsFinal && !finals) ? { confirmImpact: true } : {}) });
                if (r) {
                  setOrder(null);
                  setNeedsImpact(false);
                  showToast({ tone: 'success', message: 'Tie order saved' });
                } else if (save.lastError.current instanceof ApiError && save.lastError.current.code === 'IMPACT_CONFIRMATION_REQUIRED') {
                  setNeedsImpact(true);
                  setImpact((save.lastError.current.body.details?.impact as Impact) ?? null);
                }
              }}
            >
              {save.busy ? 'Saving…' : 'Save order'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
