import { describe, expect, it } from 'vitest';
import { assertNoConflicts, cryptoRandomInt, drawPools, generatePoolFixtures, roundRobin } from '../../src/engine';
import { Harness } from './helpers';

const IDS = Array.from({ length: 16 }, (_, i) => `t${i + 1}`);
const pairKey = (a: string, b: string) => [a, b].sort().join('~');

function checkFixtures(fixtures: ReturnType<typeof generatePoolFixtures>, draw: { A: string[]; B: string[] }) {
  expect(fixtures).toHaveLength(56);
  // 7 rounds × 8 matches, every court used exactly once per round.
  for (let r = 1; r <= 7; r++) {
    const round = fixtures.filter((f) => f.round === r);
    expect(round).toHaveLength(8);
    expect(round.map((f) => f.court).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Every team plays exactly once per round.
    const teams = round.flatMap((f) => [f.teamAId, f.teamBId]);
    expect(new Set(teams).size).toBe(16);
  }
  // No team plays itself; no duplicate pairs; 28 per pool; same-pool opponents only.
  const pairs = new Set<string>();
  for (const f of fixtures) {
    expect(f.teamAId).not.toBe(f.teamBId);
    expect(draw[f.pool]).toContain(f.teamAId);
    expect(draw[f.pool]).toContain(f.teamBId);
    const k = pairKey(f.teamAId, f.teamBId);
    expect(pairs.has(k)).toBe(false);
    pairs.add(k);
  }
  expect(fixtures.filter((f) => f.pool === 'A')).toHaveLength(28);
  expect(fixtures.filter((f) => f.pool === 'B')).toHaveLength(28);
  // Every team plays 7 games, against each pool-mate exactly once.
  for (const pool of ['A', 'B'] as const) {
    for (const t of draw[pool]) {
      const games = fixtures.filter((f) => f.teamAId === t || f.teamBId === t);
      expect(games).toHaveLength(7);
      const opponents = games.map((f) => (f.teamAId === t ? f.teamBId : f.teamAId));
      expect(new Set(opponents)).toEqual(new Set(draw[pool].filter((x) => x !== t)));
    }
  }
  // Default courts: Pool A on 1–4, Pool B on 5–8.
  for (const f of fixtures) expect(f.pool === 'A' ? f.court <= 4 : f.court >= 5).toBe(true);
  // Balanced rotation: no team on the same court more than twice; each team visits all four of its courts.
  for (const t of IDS) {
    const courts = fixtures.filter((f) => f.teamAId === t || f.teamBId === t).map((f) => f.court);
    const counts = new Map<number, number>();
    for (const c of courts) counts.set(c, (counts.get(c) ?? 0) + 1);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(2);
    expect(counts.size).toBe(4);
  }
}

describe('round-robin fixtures', () => {
  it('circle method yields 7 rounds × 4 matches covering all 28 pairs', () => {
    const p = roundRobin(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    expect(p).toHaveLength(28);
    expect(new Set(p.map((x) => pairKey(x.a, x.b))).size).toBe(28);
    // Sides alternate: each team listed first 3 or 4 times.
    for (const t of 'abcdefgh') {
      const first = p.filter((x) => x.a === t).length;
      expect(first).toBeGreaterThanOrEqual(3);
      expect(first).toBeLessThanOrEqual(4);
    }
  });

  it('satisfies every structural invariant across 500 random draws', () => {
    for (let i = 0; i < 500; i++) {
      const draw = drawPools(IDS, cryptoRandomInt);
      checkFixtures(generatePoolFixtures(draw), draw);
    }
  });

  it('ConfirmPools creates the 56 matches, all scheduled, and no round has started', () => {
    const h = new Harness().toPoolPlay();
    const pool = h.state.matches.filter((m) => m.competition === 'pool');
    expect(pool).toHaveLength(56);
    expect(pool.every((m) => m.status === 'scheduled' && m.revision === 0)).toBe(true);
    expect(new Set(pool.map((m) => m.slot)).size).toBe(56);
    expect(h.state.currentRound).toBeNull();
    expect(h.state.stage).toBe('pool_play');
    assertNoConflicts(h.state.matches);
  });
});
