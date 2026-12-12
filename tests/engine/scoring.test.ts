import { describe, expect, it } from 'vitest';
import { checkScore, matchScoreRule, ruleTarget } from '../../src/engine';
import { Harness } from './helpers';

const ok = (mode: 'first_to_11' | 'win_by_2' | 'first_to_15', a: unknown, b: unknown) => checkScore(mode, a, b).ok;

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

describe('first to 15 (championship), no win by two', () => {
  it('accepts every 15–x and x–15 with x in 0–14', () => {
    for (let x = 0; x <= 14; x++) {
      expect(checkScore('first_to_15', 15, x)).toEqual({ ok: true, winner: 'A' });
      expect(checkScore('first_to_15', x, 15)).toEqual({ ok: true, winner: 'B' });
    }
  });
  it.each([
    [11, 0], [11, 9], [0, 11], [15, 15], [16, 14], [17, 15], [14, 12], [12, 10], [13, 11], [0, 0],
  ])('rejects %i–%i', (a, b) => expect(ok('first_to_15', a, b)).toBe(false));
  it('validates every combination 0–20 against the rule definition', () => {
    for (let a = 0; a <= 20; a++) {
      for (let b = 0; b <= 20; b++) {
        expect(ok('first_to_15', a, b), `${a}-${b}`).toBe(Math.max(a, b) === 15 && a !== b);
      }
    }
  });
});

describe('scoring target by competition stage', () => {
  it('pool and Plate matches are first to 11; both semi-finals, the Bronze and the Grand Final are first to 15', () => {
    const h = new Harness().toFinals();
    h.plate(12);
    const rule = (slot: string) => matchScoreRule(h.state, h.match(slot));
    for (const slot of ['C-SF1', 'C-SF2', 'C-BR', 'C-GF']) {
      expect(rule(slot)).toBe('first_to_15');
      expect(ruleTarget(rule(slot))).toBe(15);
    }
    for (const m of h.state.matches.filter((x) => x.competition !== 'championship')) {
      expect(matchScoreRule(h.state, m)).toBe('first_to_11');
    }
    expect(h.state.matches.some((m) => m.competition === 'plate')).toBe(true);
  });

  it('the engine refuses 11-point championship scores and 15-point pool and Plate scores', () => {
    const h = new Harness().toFinals();
    h.plate(12);
    h.run({ type: 'StartSemiFinals' });
    const sf = h.match('C-SF1');
    for (const [a, b] of [[11, 5], [5, 11], [16, 14]]) {
      expect(() => h.run({ type: 'RecordScore', matchId: sf.id, scoreA: a!, scoreB: b! }), `${a}-${b}`).toThrow(/first to 15/);
    }
    expect(() => h.run({ type: 'RecordScore', matchId: sf.id, scoreA: 15, scoreB: 15 })).toThrow(/tie/);
    h.run({ type: 'RecordScore', matchId: sf.id, scoreA: 14, scoreB: 15 });
    expect(h.match('C-SF1')).toMatchObject({ status: 'completed', scoreA: 14, scoreB: 15, winnerTeamId: sf.teamBId });
    const pool = h.state.matches.find((m) => m.competition === 'pool' && m.resultType === 'played')!;
    expect(() => h.run({ type: 'RecordScore', matchId: pool.id, scoreA: 15, scoreB: 5, confirmImpact: true })).toThrow();
    h.run({ type: 'StartReadyPlateMatches' });
    const plate = h.plateMatches().find((m) => m.status === 'in_progress')!;
    expect(() => h.run({ type: 'RecordScore', matchId: plate.id, scoreA: 15, scoreB: 5 })).toThrow();
    h.run({ type: 'RecordScore', matchId: plate.id, scoreA: 11, scoreB: 5 });
    expect(h.byId(plate.id).status).toBe('completed');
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
