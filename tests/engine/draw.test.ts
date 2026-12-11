import { describe, expect, it } from 'vitest';
import { cryptoRandomInt, drawPools, shuffle, uniformInt } from '../../src/engine';
import { Harness, expectError } from './helpers';

const IDS = Array.from({ length: 16 }, (_, i) => `t${i + 1}`);

describe('pool draw', () => {
  it('always produces two pools of eight with no duplicate or missing teams', () => {
    for (let i = 0; i < 2000; i++) {
      const d = drawPools(IDS, cryptoRandomInt);
      expect(d.A).toHaveLength(8);
      expect(d.B).toHaveLength(8);
      expect(new Set([...d.A, ...d.B])).toEqual(new Set(IDS));
    }
  });

  it('is unbiased: each team lands in Pool A ~50% and each pair shares a pool ~7/15 of the time', () => {
    const N = 20000;
    const inA = new Map(IDS.map((id) => [id, 0]));
    let together01 = 0;
    let together0_15 = 0;
    for (let i = 0; i < N; i++) {
      const d = drawPools(IDS, cryptoRandomInt);
      for (const id of d.A) inA.set(id, inA.get(id)! + 1);
      const sameA = (x: string, y: string) => d.A.includes(x) === d.A.includes(y);
      if (sameA('t1', 't2')) together01++;
      if (sameA('t1', 't16')) together0_15++;
    }
    // Binomial sd for p = 0.5 is ~71 at N = 20000; allow 5 sd.
    for (const count of inA.values()) expect(Math.abs(count - N / 2)).toBeLessThan(360);
    // p = 7/15, sd ~71; allow 5 sd.
    for (const c of [together01, together0_15]) expect(Math.abs(c - (N * 7) / 15)).toBeLessThan(360);
  });

  it('Fisher–Yates gives every position equally (chi-square on 4 items, 24 permutations)', () => {
    const counts = new Map<string, number>();
    const N = 48000;
    for (let i = 0; i < N; i++) {
      const p = shuffle(['a', 'b', 'c', 'd'], cryptoRandomInt).join('');
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    expect(counts.size).toBe(24);
    const expected = N / 24;
    const chi = [...counts.values()].reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
    // 23 degrees of freedom; p = 0.001 critical value is 49.7.
    expect(chi).toBeLessThan(49.7);
  });

  it('rejection sampling removes modulo bias', () => {
    // For n = 3·2^30 the top quarter of 32-bit words would fold onto [0, 2^30) and
    // double its probability; those words must be rejected and redrawn.
    const n = 3 * 2 ** 30;
    const words = [0xffffffff, 0xd0000000, 5, n - 1];
    let i = 0;
    const next = () => words[i++]!;
    expect(uniformInt(n, next)).toBe(5); // two biased words rejected
    expect(uniformInt(n, next)).toBe(n - 1);
    expect(() => uniformInt(0, () => 0)).toThrow();
  });

  it('allows regeneration before confirmation but never after', () => {
    const h = new Harness().registerAll();
    expectError(() => new Harness().registerAll(15).run({ type: 'GeneratePools' }), 'TEAMS_INCOMPLETE');
    h.run({ type: 'GeneratePools' });
    const first = h.state.teams.map((t) => `${t.id}${t.pool}${t.poolSlot}`).join();
    let changed = false;
    for (let i = 0; i < 5 && !changed; i++) {
      h.run({ type: 'GeneratePools' });
      changed = h.state.teams.map((t) => `${t.id}${t.pool}${t.poolSlot}`).join() !== first;
    }
    expect(changed).toBe(true);
    expect(h.state.stage).toBe('pool_draw');
    h.run({ type: 'ConfirmPools' });
    expectError(() => h.run({ type: 'GeneratePools' }), 'INVALID_STAGE');
    expectError(() => h.run({ type: 'ReturnToRegistration' }), 'INVALID_STAGE');
    expectError(() => h.run({ type: 'ConfirmPools' }), 'INVALID_STAGE');
  });

  it('can discard an unconfirmed draw and return to registration', () => {
    const h = new Harness().registerAll();
    h.run({ type: 'GeneratePools' });
    h.run({ type: 'ReturnToRegistration' });
    expect(h.state.stage).toBe('registration');
    expect(h.state.teams.every((t) => t.pool === null && t.poolSlot === null)).toBe(true);
  });
});
