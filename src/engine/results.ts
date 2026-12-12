// Final placings and tournament statistics, derived from results only.
// Walkovers, forfeits and byes never contribute to points or "best" statistics.

import { championshipComplete, currentPlateMatches, plateComplete, SLOT } from './knockout';
import { computePoolStandings } from './standings';
import { POOLS, POOL_ROUNDS, type Match, type PoolId, type TournamentState } from './types';

export interface Placing {
  teamId: string;
  /** True when the place came through a walkover rather than a played match. */
  byWalkover: boolean;
}

export interface Leader {
  teamId: string;
  pool: PoolId;
  value: number;
}

export interface ClosestMatch {
  matchId: string;
  margin: number;
  total: number;
}

export interface TournamentResults {
  champion: Placing | null;
  runnerUp: Placing | null;
  bronze: Placing | null;
  fourth: Placing | null;
  plateWinner: Placing | null;
  plateRunnerUp: Placing | null;
  championshipComplete: boolean;
  plateComplete: boolean;
  complete: boolean;
  stats: {
    /** Matches actually played (forfeits, walkovers and byes excluded). */
    played: number;
    poolPlayed: number;
    championshipPlayed: number;
    platePlayed: number;
    /** Results decided without play: pool forfeits and knockout walkovers. */
    forfeits: number;
    /** Points scored in played matches only. */
    totalPoints: number;
    /** Leaders among teams that played all their pool games (so forfeits cannot flatter or punish anyone). */
    mostPoolPoints: Leader[];
    bestPoolDifference: Leader[];
    fewestPoolConceded: Leader[];
    closestMatches: ClosestMatch[];
  };
}

const done = (m: Match | undefined) => !!m && m.status === 'completed';
const loserOf = (m: Match) => (m.winnerTeamId === m.teamAId ? m.teamBId : m.teamAId);

function placing(m: Match | undefined, winner: boolean): Placing | null {
  if (!m || !done(m)) return null;
  const id = winner ? m.winnerTeamId : loserOf(m);
  return id ? { teamId: id, byWalkover: m.resultType === 'forfeit' } : null;
}

export function tournamentResults(state: TournamentState): TournamentResults {
  const bySlot = (slot: string) => state.matches.find((m) => m.slot === slot && m.competition === 'championship');
  const gf = bySlot(SLOT.FINAL);
  const br = bySlot(SLOT.BRONZE);

  const plate = state.plateStatus === 'active' ? currentPlateMatches(state) : [];
  const lastRound = plate.length ? Math.max(...plate.map((m) => m.round)) : 0;
  const plateFinal = plate.find((m) => m.round === lastRound);
  const plateDone = plateComplete(state);

  const live = state.matches.filter((m) => m.status === 'completed');
  const played = live.filter((m) => m.resultType === 'played');
  const count = (c: Match['competition']) => played.filter((m) => m.competition === c).length;

  // Pool leaders over played games only, among teams that played all their games.
  const leaders = { pf: [] as Leader[], diff: [] as Leader[], pa: [] as Leader[] };
  for (const pool of POOLS) {
    for (const row of computePoolStandings(state, pool).rows) {
      if (row.forfeitWins + row.forfeitLosses > 0 || row.played < POOL_ROUNDS) continue;
      leaders.pf.push({ teamId: row.teamId, pool, value: row.pointsFor });
      leaders.diff.push({ teamId: row.teamId, pool, value: row.diff });
      leaders.pa.push({ teamId: row.teamId, pool, value: row.pointsAgainst });
    }
  }
  const top = (rows: Leader[], dir: 1 | -1) => {
    if (rows.length === 0) return [];
    const best = dir === 1 ? Math.max(...rows.map((r) => r.value)) : Math.min(...rows.map((r) => r.value));
    return rows.filter((r) => r.value === best);
  };

  const closest = played
    .map((m) => ({ matchId: m.id, margin: Math.abs(m.scoreA! - m.scoreB!), total: m.scoreA! + m.scoreB! }))
    .sort((a, b) => a.margin - b.margin || b.total - a.total)
    .slice(0, 3);

  const champDone = championshipComplete(state);
  return {
    champion: placing(gf, true),
    runnerUp: placing(gf, false),
    bronze: placing(br, true),
    fourth: placing(br, false),
    plateWinner: plateDone ? placing(plateFinal, true) : null,
    plateRunnerUp: plateDone ? placing(plateFinal, false) : null,
    championshipComplete: champDone,
    plateComplete: plateDone,
    complete: state.stage === 'completed',
    stats: {
      played: played.length,
      poolPlayed: count('pool'),
      championshipPlayed: count('championship'),
      platePlayed: count('plate'),
      forfeits: live.length - played.length,
      totalPoints: played.reduce((n, m) => n + m.scoreA! + m.scoreB!, 0),
      mostPoolPoints: top(leaders.pf, 1),
      bestPoolDifference: top(leaders.diff, 1),
      fewestPoolConceded: top(leaders.pa, -1),
      closestMatches: closest,
    },
  };
}
