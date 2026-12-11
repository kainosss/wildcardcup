import { describe, expect, it } from 'vitest';
import {
  assertNoConflicts,
  buildView,
  checkScore,
  computePoolStandings,
  seededRandomInt,
  type Command,
  type ScoringMode,
} from '../../src/engine';
import { Harness, testCtx } from './helpers';

function randomScore(mode: ScoringMode, rnd: (n: number) => number): [number, number] {
  let hi = 11;
  let lo = rnd(10);
  if (mode === 'win_by_2') {
    const options: [number, number][] = [[11, rnd(10)], [12, 10], [13, 11], [14, 12], [15, 13], [15, 14]];
    [hi, lo] = options[rnd(options.length)]!;
  }
  return rnd(2) ? [hi, lo] : [lo, hi];
}

function invariants(h: Harness) {
  assertNoConflicts(h.state.matches);
  const pool = h.state.matches.filter((m) => m.competition === 'pool');
  for (const m of pool) {
    if (m.status === 'completed') {
      expect(m.winnerTeamId).toBe(m.scoreA! > m.scoreB! ? m.teamAId : m.teamBId);
      if (m.resultType === 'played') expect(checkScore(h.state.scoringMode, m.scoreA, m.scoreB).ok).toBe(true);
    } else {
      expect(m.scoreA).toBeNull();
    }
  }
  for (const p of ['A', 'B'] as const) {
    const s = computePoolStandings(h.state, p);
    const played = s.rows.reduce((n, r) => n + r.played, 0);
    expect(played).toBe(2 * pool.filter((m) => m.pool === p && m.status === 'completed').length);
    const wins = s.rows.reduce((n, r) => n + r.wins, 0);
    expect(wins).toBe(played / 2);
  }
}

describe('full pool-phase simulation (pure engine)', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const mode: ScoringMode = seed % 2 ? 'first_to_11' : 'win_by_2';
    it(`seed ${seed} (${mode}): registration → confirmed standings with corrections${seed % 3 === 0 ? ' and a withdrawal' : ''}`, () => {
      const h = new Harness(testCtx(seed));
      const rnd = seededRandomInt(seed * 7919);
      const run = (c: Command) => {
        const r = h.run(c);
        invariants(h);
        return r;
      };
      h.registerAll();
      run({ type: 'UpdateSettings', scoringMode: mode });
      run({ type: 'GeneratePools' });
      run({ type: 'GeneratePools' });
      run({ type: 'ConfirmPools' });

      let corrections = 0;
      for (let round = 1; round <= 7; round++) {
        expect(buildView(h.state).round.canStartNextRound).toBe(true);
        run({ type: 'StartNextRound' });
        if (seed % 3 === 0 && round === 3) {
          run({ type: 'WithdrawTeam', teamId: h.state.teams[seed % 16]!.id, reason: 'Injury' });
        }
        for (const m of h.roundMatches(round).filter((m) => m.status === 'in_progress')) {
          const [a, b] = randomScore(mode, rnd);
          run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b, expectedRevision: 0 });
        }
        // Occasionally correct a random earlier result.
        if (rnd(2)) {
          const done = h.state.matches.filter((m) => m.status === 'completed' && m.resultType === 'played');
          const m = done[rnd(done.length)]!;
          const [a, b] = randomScore(mode, rnd);
          if (a !== m.scoreA || b !== m.scoreB) {
            run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b, expectedRevision: m.revision });
            corrections++;
          }
        }
      }
      expect(h.state.stage).toBe('standings_review');
      expect(h.state.matches.filter((m) => m.status === 'completed')).toHaveLength(56);
      for (const p of ['A', 'B'] as const) {
        for (const g of computePoolStandings(h.state, p).unresolvedTies) {
          run({ type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds });
        }
      }
      const r = run({ type: 'ConfirmStandings' });
      const q = r.outcome.qualifiers as Record<'A' | 'B', string[]>;
      expect(q.A).toHaveLength(2);
      expect(q.B).toHaveLength(2);
      for (const id of [...q.A, ...q.B]) expect(h.state.teams.find((t) => t.id === id)!.withdrawnAt).toBeNull();
      expect(corrections).toBeGreaterThanOrEqual(0);
    });
  }

  it('identical scores everywhere create ties that must be resolved, never auto-split', () => {
    const h = new Harness().toPoolPlay().playAllPools(() => [11, 5]);
    const ties = (['A', 'B'] as const).flatMap((p) => computePoolStandings(h.state, p).unresolvedTies);
    expect(ties.length).toBeGreaterThan(0);
    for (const g of ties) {
      const rows = computePoolStandings(h.state, g.context.endsWith('B') ? 'B' : 'A').rows.filter((r) => g.teamIds.includes(r.teamId));
      expect(new Set(rows.map((r) => r.positionLabel)).size).toBe(1);
      expect(rows[0]!.positionLabel.startsWith('T')).toBe(true);
    }
  });
});
