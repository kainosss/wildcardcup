import type { BracketChange, StandingsImpact, Team, TournamentState } from '../../engine';
import { matchLabel } from '../../engine';
import { players } from '../lib/labels';

/** What the server reports before applying a consequential change. */
export type Impact = StandingsImpact & {
  bracket?: BracketChange[];
  frozen?: { championship: boolean; plate: boolean };
};

/** Plain-language preview of a change to the standings and finals brackets. */
export function ImpactPreview({ impact, state, teams }: { impact: Impact | null; state: TournamentState; teams: Map<string, Team> }) {
  if (!impact) return null;
  return (
    <div data-testid="impact-preview">
      <BracketImpact impact={impact} state={state} teams={teams} />
      <ImpactSummary impact={impact} teams={teams} />
    </div>
  );
}

function BracketImpact({ impact, state, teams }: { impact: Impact; state: TournamentState; teams: Map<string, Team> }) {
  const changes = impact.bracket ?? [];
  const lines: string[] = [];
  const rebuilt = changes.filter((c) => c.kind === 'rebuilt');
  const name = (id: string | null) => (id ? players(teams.get(id)) : 'to be decided');
  for (const c of changes) {
    if (c.kind === 'rebuilt' || c.kind === 'plate_skipped') continue;
    const m = state.matches.find((x) => x.id === c.matchId);
    const label = m ? matchLabel(m, state) : c.slot;
    const who = `${name(c.after.teamA)} v ${name(c.after.teamB)}`;
    if (c.kind === 'result_discarded') {
      lines.push(`${label}: the result ${c.before.scoreA}–${c.before.scoreB} (${name(c.before.teamA)} v ${name(c.before.teamB)}) is removed. It stays in the history. Now: ${who}.`);
    } else if (c.kind === 'restarted') {
      lines.push(`${label}: the match being played is stopped and reset. Now: ${who}.`);
    } else {
      lines.push(`${label}: ${name(c.before.teamA)} v ${name(c.before.teamB)} becomes ${who}.`);
    }
  }
  if (rebuilt.length > 0) {
    const played = rebuilt.filter((c) => c.before.status === 'completed').length;
    lines.push(
      changes.some((c) => c.kind === 'plate_skipped')
        ? 'The Wildcard Plate no longer has two entrants and is cancelled.'
        : `The Wildcard Plate is redrawn for the new entrants${played ? `; ${played} result${played === 1 ? '' : 's'} already entered will be removed (kept in the history)` : ''}.`,
    );
  }
  if (impact.frozen?.championship) lines.push('A new tie decides a semi-final place. The championship waits until you settle it in Pools.');
  if (impact.frozen?.plate) lines.push('A new tie decides a Plate seed. The Plate waits until you settle it in Finals.');
  if (lines.length === 0) return null;
  return (
    <>
      <h3>Finals changes</h3>
      <ul className="plain impact-list">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </>
  );
}

/** Before / after pool tables for the pools whose order changes. */
export function ImpactSummary({ impact, teams }: { impact: StandingsImpact | null; teams: Map<string, Team> }) {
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
                <ol className="muted impact-col">
                  {p.before.map((e) => (
                    <li key={e}>{name(e)}</li>
                  ))}
                </ol>
              </div>
              <div className="grow">
                <div className="label">After</div>
                <ol className="impact-col">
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

/** True when the finals are under way, so a standings change is about the bracket rather than re-confirmation. */
export const inFinals = (s: TournamentState) => s.stage === 'finals' || s.stage === 'grand_final' || s.stage === 'completed';
