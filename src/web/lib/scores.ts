import type { ScoreRule } from '../../engine';

export interface QuickScore {
  winner: number;
  loser: number;
}

/**
 * Every valid result is fully determined by the loser's score:
 *  first to 11 → loser 0–10, winner 11.
 *  first to 15 (championship) → loser 0–14, winner 15.
 *  win by two  → loser 0–9 → 11; 10 → 12; 11 → 13; 12 → 14; 13 or 14 → 15 (cap).
 */
export function quickScores(mode: ScoreRule): QuickScore[] {
  if (mode === 'first_to_15') return Array.from({ length: 15 }, (_, i) => ({ winner: 15, loser: i }));
  if (mode === 'first_to_11') return Array.from({ length: 11 }, (_, i) => ({ winner: 11, loser: i }));
  const out: QuickScore[] = Array.from({ length: 10 }, (_, i) => ({ winner: 11, loser: i }));
  out.push({ winner: 12, loser: 10 }, { winner: 13, loser: 11 }, { winner: 14, loser: 12 }, { winner: 15, loser: 13 }, { winner: 15, loser: 14 });
  return out;
}

/** Converts "winner side + loser score" into team A/B scores. */
export function toSides(winnerSide: 'A' | 'B', q: QuickScore): { scoreA: number; scoreB: number } {
  return winnerSide === 'A' ? { scoreA: q.winner, scoreB: q.loser } : { scoreA: q.loser, scoreB: q.winner };
}

/** Parses a typed score: whole numbers 0–99 only; anything else is null. */
export function parseScore(raw: string): number | null {
  if (!/^\d{1,2}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}
