import type { ScoringMode } from './types';

export const WIN_BY_2_CAP = 15;
export const TARGET = 11;

export type ScoreCheck = { ok: true; winner: 'A' | 'B' } | { ok: false; reason: string };

/**
 * Validates a completed game score.
 *  first_to_11: winner has exactly 11, loser 0–10.
 *  win_by_2:    winner has 11 and loser ≤ 9; or winner 12–14 with a 2-point margin;
 *               or winner 15 (hard cap) with loser 13 or 14.
 */
export function checkScore(mode: ScoringMode, a: unknown, b: unknown): ScoreCheck {
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) {
    return { ok: false, reason: 'Scores must be numbers.' };
  }
  if (!Number.isInteger(a) || !Number.isInteger(b)) return { ok: false, reason: 'Scores must be whole numbers.' };
  if (a < 0 || b < 0) return { ok: false, reason: 'Scores cannot be negative.' };
  if (a === b) return { ok: false, reason: 'A game cannot end in a tie.' };

  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  const winner = a > b ? 'A' : 'B';

  if (mode === 'first_to_11') {
    if (hi !== TARGET) return { ok: false, reason: 'In first-to-11 scoring the winner must have exactly 11.' };
    return { ok: true, winner };
  }

  if (hi < TARGET) return { ok: false, reason: 'The winner must reach at least 11.' };
  if (hi > WIN_BY_2_CAP) return { ok: false, reason: `Scores are capped at ${WIN_BY_2_CAP}.` };
  if (hi === TARGET) {
    if (lo > TARGET - 2) return { ok: false, reason: 'Win by two: at 10–10 or later the game continues past 11.' };
    return { ok: true, winner };
  }
  if (hi === WIN_BY_2_CAP) {
    if (lo === 13 || lo === 14) return { ok: true, winner };
    return { ok: false, reason: `A ${WIN_BY_2_CAP}-point win is only possible from 13 or 14.` };
  }
  if (hi - lo !== 2) return { ok: false, reason: 'Win by two: past 11 the winning margin must be exactly 2.' };
  return { ok: true, winner };
}
