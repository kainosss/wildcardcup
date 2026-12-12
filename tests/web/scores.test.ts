import { describe, expect, it } from 'vitest';
import { checkScore } from '../../src/engine';
import { parseScore, quickScores, toSides } from '../../src/web/lib/scores';

describe('quick score options', () => {
  for (const mode of ['first_to_11', 'win_by_2', 'first_to_15'] as const) {
    it(`${mode}: every option is a valid result for either winner`, () => {
      for (const q of quickScores(mode)) {
        for (const side of ['A', 'B'] as const) {
          const s = toSides(side, q);
          expect(checkScore(mode, s.scoreA, s.scoreB)).toEqual({ ok: true, winner: side });
        }
      }
    });
  }

  it('first to 11 offers losers 0–10 against 11', () => {
    expect(quickScores('first_to_11').map((q) => `${q.winner}-${q.loser}`)).toEqual(Array.from({ length: 11 }, (_, i) => `11-${i}`));
  });

  it('first to 15 (championship) offers losers 0–14 against 15', () => {
    expect(quickScores('first_to_15').map((q) => `${q.winner}-${q.loser}`)).toEqual(Array.from({ length: 15 }, (_, i) => `15-${i}`));
  });

  it('win by two covers every valid result exactly once, capped at 15', () => {
    const valid: string[] = [];
    for (let w = 0; w <= 15; w++) for (let l = 0; l < w; l++) if (checkScore('win_by_2', w, l).ok) valid.push(`${w}-${l}`);
    expect(quickScores('win_by_2').map((q) => `${q.winner}-${q.loser}`).sort()).toEqual(valid.sort());
    expect(quickScores('win_by_2').at(-1)).toEqual({ winner: 15, loser: 14 });
  });
});

describe('parseScore', () => {
  it('accepts whole numbers only', () => {
    expect(parseScore('11')).toBe(11);
    expect(parseScore(' 7 ')).toBe(7);
    for (const bad of ['', '-1', '1.5', 'e', '100', '1e1', '٣']) expect(parseScore(bad)).toBeNull();
  });
});
