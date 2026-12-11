import { describe, expect, it } from 'vitest';
import { computePoolStandings, newTournament, type Match, type TournamentState } from '../../src/engine';
import { Harness, testCtx } from './helpers';

/** Pool A with teams t1..t8 and the given completed results [a, b, scoreA, scoreB]. */
function synth(results: [number, number, number, number][], tiebreaks: TournamentState['tiebreaks'] = []): TournamentState {
  const s = newTournament(testCtx(), 'live');
  s.stage = 'pool_play';
  s.teams = Array.from({ length: 8 }, (_, i) => ({
    id: `t${i + 1}`,
    number: i + 1,
    name: null,
    pool: 'A' as const,
    poolSlot: i + 1,
    withdrawnAt: null,
    withdrawalReason: null,
    players: [
      { id: `p${i}a`, slot: 1 as const, displayName: `P${i}a`, nameKey: `p${i}a` },
      { id: `p${i}b`, slot: 2 as const, displayName: `P${i}b`, nameKey: `p${i}b` },
    ],
  }));
  s.matches = results.map(([a, b, sa, sb], i): Match => ({
    id: `m${i}`,
    competition: 'pool',
    slot: `A-X-${i}`,
    pool: 'A',
    round: 1,
    teamAId: `t${a}`,
    teamBId: `t${b}`,
    court: 1,
    status: 'completed',
    scoreA: sa,
    scoreB: sb,
    winnerTeamId: sa > sb ? `t${a}` : `t${b}`,
    resultType: 'played',
    revision: 1,
    updatedAt: '',
  }));
  s.tiebreaks = tiebreaks;
  return s;
}

const order = (s: TournamentState) => computePoolStandings(s, 'A').rows.map((r) => `${r.positionLabel}:${r.teamId}`);
const row = (s: TournamentState, id: string) => computePoolStandings(s, 'A').rows.find((r) => r.teamId === id)!;

describe('standings calculations', () => {
  it('computes played, wins, losses, points for/against and differential', () => {
    const s = synth([[1, 2, 11, 4], [3, 1, 11, 9], [2, 3, 11, 7]]);
    expect(row(s, 't1')).toMatchObject({ played: 2, wins: 1, losses: 1, pointsFor: 20, pointsAgainst: 15, diff: 5 });
    expect(row(s, 't2')).toMatchObject({ played: 2, wins: 1, losses: 1, pointsFor: 15, pointsAgainst: 18, diff: -3 });
    expect(row(s, 't3')).toMatchObject({ played: 2, wins: 1, losses: 1, pointsFor: 18, pointsAgainst: 20, diff: -2 });
    expect(row(s, 't4')).toMatchObject({ played: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0, diff: 0 });
  });

  it('ranks by wins first', () => {
    const s = synth([[2, 1, 11, 10], [2, 3, 11, 10], [4, 5, 11, 0]]);
    expect(order(s)[0]).toBe('1:t2');
  });

  it('then by point differential', () => {
    const s = synth([[1, 3, 11, 5], [2, 4, 11, 2]]);
    expect(order(s).slice(0, 2)).toEqual(['1:t2', '2:t1']);
  });

  it('then by points for', () => {
    const s = synth([[1, 3, 13, 11], [2, 4, 11, 9]]);
    expect(order(s).slice(0, 2)).toEqual(['1:t1', '2:t2']);
  });

  it('then head-to-head when exactly two teams remain tied', () => {
    // t1 and t2: 1–1, diff 0, 16 for — t2 beat t1.
    const s = synth([[2, 1, 11, 5], [1, 3, 11, 5], [4, 2, 11, 5]]);
    expect(order(s).slice(0, 2)).toEqual(['1:t4', '2:t2']);
    expect(row(s, 't2')).toMatchObject({ position: 2, resolvedBy: 'head_to_head', tied: false });
    expect(row(s, 't1')).toMatchObject({ position: 3, resolvedBy: 'head_to_head' });
  });

  it('never splits a two-way tie when head-to-head has not been played', () => {
    const s = synth([[1, 3, 11, 5], [2, 4, 11, 5]]);
    const st = computePoolStandings(s, 'A');
    expect(order(s).slice(0, 2)).toEqual(['T1:t1', 'T1:t2']);
    expect(st.unresolvedTies[0]).toMatchObject({ teamIds: ['t1', 't2'], position: 1, requiresResolution: true });
    // Both are in the top two either way, so both qualify; seeding still needs a decision.
    expect(row(s, 't1').qualifies).toBe(true);
  });

  it('leaves a three-way tie for the organiser (head-to-head does not apply)', () => {
    const s = synth([[1, 2, 11, 5], [2, 3, 11, 5], [3, 1, 11, 5]]);
    const st = computePoolStandings(s, 'A');
    expect(st.unresolvedTies).toHaveLength(2); // t1–t3 and the five teams yet to play
    expect(order(s).slice(0, 3)).toEqual(['T1:t1', 'T1:t2', 'T1:t3']);
    // A tie straddling 2nd/3rd means nobody in it qualifies yet.
    for (const id of ['t1', 't2', 't3']) expect(row(s, id).qualifies).toBe(false);
  });

  it('applies a manual resolution, and drops it automatically if the tie changes', () => {
    const results: [number, number, number, number][] = [[1, 2, 11, 5], [2, 3, 11, 5], [3, 1, 11, 5]];
    const key = computePoolStandings(synth(results), 'A').unresolvedTies.find((g) => g.teamIds.includes('t1'))!.groupKey;
    const resolution = { context: 'pool:A', groupKey: key, orderedTeamIds: ['t3', 't1', 't2'], createdAt: '' };
    const s = synth(results, [resolution]);
    expect(order(s).slice(0, 3)).toEqual(['1:t3', '2:t1', '3:t2']);
    expect(row(s, 't3').resolvedBy).toBe('manual');
    expect(row(s, 't3').qualifies).toBe(true);
    expect(row(s, 't2').qualifies).toBe(false);

    // A correction changes everyone's points: the stale resolution no longer matches.
    const corrected = synth([[1, 2, 11, 6], [2, 3, 11, 6], [3, 1, 11, 6]], [resolution]);
    expect(order(corrected).slice(0, 3)).toEqual(['T1:t1', 'T1:t2', 'T1:t3']);
  });

  it('flags an unresolved tie with a shared position and never orders it by name or id', () => {
    const s = synth([[1, 2, 11, 0]]);
    const labels = order(s);
    expect(labels[0]).toBe('1:t1');
    expect(labels.slice(1, 7).every((l) => l.startsWith('T2:'))).toBe(true);
    expect(labels[7]).toBe('8:t2');
  });
});

describe('standings through the command processor', () => {
  it('matches an independent recomputation after a full pool phase and after corrections', () => {
    const h = new Harness().toPoolPlay().playAllPools();
    const check = () => {
      for (const pool of ['A', 'B'] as const) {
        for (const r of computePoolStandings(h.state, pool).rows) {
          const games = h.state.matches.filter((m) => m.status === 'completed' && (m.teamAId === r.teamId || m.teamBId === r.teamId));
          const pf = games.reduce((s, m) => s + (m.teamAId === r.teamId ? m.scoreA! : m.scoreB!), 0);
          const pa = games.reduce((s, m) => s + (m.teamAId === r.teamId ? m.scoreB! : m.scoreA!), 0);
          expect(r).toMatchObject({ played: 7, wins: games.filter((m) => m.winnerTeamId === r.teamId).length, pointsFor: pf, pointsAgainst: pa, diff: pf - pa });
          expect(r.wins + r.losses).toBe(7);
        }
      }
    };
    check();
    const m = h.state.matches.find((x) => x.competition === 'pool')!;
    const flipped = m.scoreA! > m.scoreB! ? [3, 11] : [11, 3];
    h.run({ type: 'RecordScore', matchId: m.id, scoreA: flipped[0]!, scoreB: flipped[1]! });
    check();
  });
});
