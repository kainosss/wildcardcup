import { describe, expect, it } from 'vitest';
import { checkScore } from '../../src/engine';

const ok = (mode: 'first_to_11' | 'win_by_2', a: unknown, b: unknown) => checkScore(mode, a, b).ok;

describe('first to 11', () => {
  it('accepts every 11–x and x–11 with x in 0–10', () => {
    for (let x = 0; x <= 10; x++) {
      expect(checkScore('first_to_11', 11, x)).toEqual({ ok: true, winner: 'A' });
      expect(checkScore('first_to_11', x, 11)).toEqual({ ok: true, winner: 'B' });
    }
  });
  it.each([
    [11, 11], [12, 10], [10, 9], [13, 11], [0, 0], [10, 0],
  ])('rejects %i–%i', (a, b) => expect(ok('first_to_11', a, b)).toBe(false));
});

describe('win by two (cap 15)', () => {
  it.each([
    [11, 0], [11, 9], [12, 10], [13, 11], [14, 12], [15, 13], [15, 14], [14, 15], [9, 11],
  ])('accepts %i–%i', (a, b) => expect(ok('win_by_2', a, b)).toBe(true));
  it.each([
    [11, 10], [12, 11], [13, 10], [16, 14], [15, 12], [15, 15], [10, 8], [14, 11], [16, 15],
  ])('rejects %i–%i', (a, b) => expect(ok('win_by_2', a, b)).toBe(false));
  it('validates every combination 0–20 against the rule definition', () => {
    for (let a = 0; a <= 20; a++) {
      for (let b = 0; b <= 20; b++) {
        const hi = Math.max(a, b);
        const lo = Math.min(a, b);
        const expected = a !== b && ((hi === 11 && lo <= 9) || (hi >= 12 && hi <= 14 && hi - lo === 2) || (hi === 15 && (lo === 13 || lo === 14)));
        expect(ok('win_by_2', a, b), `${a}-${b}`).toBe(expected);
      }
    }
  });
});

describe('input hygiene', () => {
  it.each([
    [-1, 11], [11, -3], [11, 7.5], [10.5, 11], ['11', 5], [11, null], [NaN, 11], [Infinity, 11], [undefined, 11],
  ])('rejects %s–%s in both modes', (a, b) => {
    expect(ok('first_to_11', a, b)).toBe(false);
    expect(ok('win_by_2', a, b)).toBe(false);
  });
  it('explains ties', () => {
    expect(checkScore('first_to_11', 11, 11)).toEqual({ ok: false, reason: 'A game cannot end in a tie.' });
  });
});
