// Pool draw, round-robin fixtures and pool-play court allocation.

import { shuffle } from './random';
import { POOL_COURTS, POOL_ROUNDS, POOL_SIZE, TEAM_COUNT, type PoolId } from './types';

export interface PoolDraw {
  A: string[]; // team ids in pool-slot order (slot 1 first)
  B: string[];
}

/** Completely random, unweighted draw: shuffle all 16, first 8 → Pool A. */
export function drawPools(teamIds: readonly string[], randomInt: (n: number) => number): PoolDraw {
  if (teamIds.length !== TEAM_COUNT) throw new RangeError(`Expected ${TEAM_COUNT} teams, got ${teamIds.length}`);
  const order = shuffle(teamIds, randomInt);
  return { A: order.slice(0, POOL_SIZE), B: order.slice(POOL_SIZE) };
}

export interface Pairing {
  round: number; // 1-based
  index: number; // 1-based position within the round
  a: string;
  b: string;
}

/**
 * Single round robin by the circle (Berger) method: slot 1 is fixed and the
 * other slots rotate one place each round. For n = 8 this yields 7 rounds of
 * 4 matches in which every team plays every other team exactly once.
 */
export function roundRobin(teams: readonly string[]): Pairing[] {
  const n = teams.length;
  if (n % 2 !== 0 || n < 2) throw new RangeError('Round robin needs an even number of teams');
  let ring = teams.slice();
  const out: Pairing[] = [];
  const listedFirst = new Map<string, number>(teams.map((t) => [t, 0]));
  for (let r = 0; r < n - 1; r++) {
    for (let i = 0; i < n / 2; i++) {
      let a = ring[i]!;
      let b = ring[n - 1 - i]!;
      // Balance sides: the team listed first less often so far goes first.
      if (listedFirst.get(b)! < listedFirst.get(a)!) [a, b] = [b, a];
      listedFirst.set(a, listedFirst.get(a)! + 1);
      out.push({ round: r + 1, index: i + 1, a, b });
    }
    ring = [ring[0]!, ring[n - 1]!, ...ring.slice(1, n - 1)];
  }
  return out;
}

/**
 * Allocates each round's matches to the pool's four courts so that no team
 * plays on the same court more than `maxPerCourt` times (7 games over 4
 * courts → 2/2/2/1). Deterministic depth-first search over the 24
 * permutations per round; the search space is tiny.
 */
export function allocatePoolCourts(
  pairings: readonly Pairing[],
  courts: readonly number[],
  maxPerCourt = 2,
): Map<string, number> {
  const rounds = new Map<number, Pairing[]>();
  for (const p of pairings) {
    const list = rounds.get(p.round) ?? [];
    list.push(p);
    rounds.set(p.round, list);
  }
  const roundNumbers = [...rounds.keys()].sort((x, y) => x - y);
  const perms = permutations(courts.slice());
  const usage = new Map<string, number>(); // `${team}|${court}` → count
  const assignment = new Map<string, number>(); // `${round}-${index}` → court

  const key = (team: string, court: number) => `${team}|${court}`;
  const fits = (round: Pairing[], perm: number[]) =>
    round.every((p, i) => (usage.get(key(p.a, perm[i]!)) ?? 0) < maxPerCourt && (usage.get(key(p.b, perm[i]!)) ?? 0) < maxPerCourt);
  const apply = (round: Pairing[], perm: number[], delta: 1 | -1) =>
    round.forEach((p, i) => {
      for (const t of [p.a, p.b]) usage.set(key(t, perm[i]!), (usage.get(key(t, perm[i]!)) ?? 0) + delta);
    });

  const search = (ri: number): boolean => {
    if (ri === roundNumbers.length) return true;
    const round = rounds.get(roundNumbers[ri]!)!;
    for (const perm of perms) {
      if (!fits(round, perm)) continue;
      apply(round, perm, 1);
      if (search(ri + 1)) {
        round.forEach((p, i) => assignment.set(`${p.round}-${p.index}`, perm[i]!));
        return true;
      }
      apply(round, perm, -1);
    }
    return false;
  };

  if (!search(0)) throw new Error('No balanced court allocation exists');
  return assignment;
}

function permutations(items: number[]): number[][] {
  if (items.length <= 1) return [items];
  const out: number[][] = [];
  items.forEach((item, i) => {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) out.push([item, ...rest]);
  });
  return out;
}

export interface PoolFixture {
  pool: PoolId;
  round: number;
  slot: string;
  teamAId: string;
  teamBId: string;
  court: number;
}

/** All 56 pool fixtures with default courts (A → 1–4, B → 5–8). */
export function generatePoolFixtures(draw: PoolDraw): PoolFixture[] {
  const out: PoolFixture[] = [];
  for (const pool of ['A', 'B'] as const) {
    const pairings = roundRobin(draw[pool]);
    const courts = allocatePoolCourts(pairings, POOL_COURTS[pool]);
    for (const p of pairings) {
      out.push({
        pool,
        round: p.round,
        slot: `${pool}-R${p.round}-M${p.index}`,
        teamAId: p.a,
        teamBId: p.b,
        court: courts.get(`${p.round}-${p.index}`)!,
      });
    }
  }
  if (out.length !== POOL_ROUNDS * TEAM_COUNT / 2) throw new Error('Unexpected fixture count');
  return out.sort((x, y) => x.round - y.round || x.court - y.court);
}
