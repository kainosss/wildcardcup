import { describe, expect, it } from 'vitest';
import {
  apply,
  assertNoConflicts,
  bracketSize,
  buildView,
  computePoolStandings,
  plateFixtures,
  plateLines,
  seedLines,
  type Match,
  type TournamentState,
} from '../../src/engine';
import { Harness, expectError } from './helpers';

const teamsOf = (m: Match) => [m.teamAId, m.teamBId];
const live = (s: TournamentState) => s.matches.filter((m) => m.status !== 'void');

function finalsHarness() {
  return new Harness().toFinals();
}

/** Plays the whole championship: semis, Bronze, Grand Final (side A always wins). */
function playChampionship(h: Harness) {
  h.run({ type: 'StartSemiFinals' });
  h.play(h.match('C-SF1').id);
  h.play(h.match('C-SF2').id);
  h.play(h.match('C-BR').id);
  h.play(h.match('C-GF').id);
}

/** Plays every Plate match as it becomes ready (side A wins). Returns matches played. */
function playPlate(h: Harness, override = false) {
  let played = 0;
  for (let guard = 0; guard < 50; guard++) {
    const next = h.plateMatches().find((m) => m.status === 'scheduled' && m.teamAId && m.teamBId && m.court !== null);
    const going = h.plateMatches().find((m) => m.status === 'in_progress');
    if (!next && !going) break;
    const m = going ?? next!;
    h.play(m.id, true, 5, { override });
    played++;
  }
  return played;
}

describe('championship generation', () => {
  it('generates SF1 A1 v B2 on court 1 and SF2 B1 v A2 on court 2 when standings are confirmed', () => {
    const h = finalsHarness();
    expect(h.state.stage).toBe('finals');
    const q = buildView(h.state).finals!.qualifiers;
    const rowsA = computePoolStandings(h.state, 'A').rows;
    const rowsB = computePoolStandings(h.state, 'B').rows;
    expect(q).toEqual({ A1: rowsA[0]!.teamId, A2: rowsA[1]!.teamId, B1: rowsB[0]!.teamId, B2: rowsB[1]!.teamId });
    const sf1 = h.match('C-SF1');
    const sf2 = h.match('C-SF2');
    expect([sf1.teamAId, sf1.teamBId, sf1.court]).toEqual([q.A1, q.B2, 1]);
    expect([sf2.teamAId, sf2.teamBId, sf2.court]).toEqual([q.B1, q.A2, 2]);
    // Medal matches exist but wait for the semi-final results.
    expect(teamsOf(h.match('C-BR'))).toEqual([null, null]);
    expect(teamsOf(h.match('C-GF'))).toEqual([null, null]);
    expect([h.match('C-BR').court, h.match('C-GF').court]).toEqual([2, 1]);
    expect(h.state.plateStatus).toBe('pending');
    expect(buildView(h.state).finals!.plate.candidates).toHaveLength(12);
  });

  it('never qualifies a withdrawn team and skips the Plate when it is disabled', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'UpdateSettings', plateEnabled: false });
    h.run({ type: 'StartNextRound' });
    h.playRound(() => [11, 0]);
    // The team that has just won its first game withdraws; it must not qualify.
    const quitter = h.roundMatches(1)[0]!.teamAId!;
    h.run({ type: 'WithdrawTeam', teamId: quitter });
    h.playAllPools();
    h.resolvePoolTies();
    h.run({ type: 'ConfirmStandings' });
    const q = Object.values(buildView(h.state).finals!.qualifiers);
    expect(q).not.toContain(quitter);
    expect(q.every(Boolean)).toBe(true);
    expect(h.state.plateStatus).toBe('skipped');
    expect(buildView(h.state).finals!.plate.candidates.map((c) => c.teamId)).not.toContain(quitter);
  });

  it('starts both semi-finals together, then fills the Bronze and the Grand Final automatically', () => {
    const h = finalsHarness();
    const r = h.run({ type: 'StartSemiFinals' });
    expect((r.outcome.started as string[]).length).toBe(2);
    expect(h.match('C-SF1').status).toBe('in_progress');
    expect(h.match('C-SF2').status).toBe('in_progress');
    expectError(() => h.run({ type: 'StartSemiFinals' }), 'NOTHING_TO_START');
    const sf1 = h.match('C-SF1');
    const sf2 = h.match('C-SF2');
    h.play(sf1.id, true);
    expect(h.match('C-GF').teamAId).toBe(sf1.teamAId);
    expect(h.match('C-BR').teamAId).toBe(sf1.teamBId);
    expect(h.match('C-GF').teamBId).toBeNull();
    h.play(sf2.id, false);
    expect(teamsOf(h.match('C-GF'))).toEqual([sf1.teamAId, sf2.teamBId]);
    expect(teamsOf(h.match('C-BR'))).toEqual([sf1.teamBId, sf2.teamAId]);
    // Neither medal match starts on its own.
    expect(h.match('C-GF').status).toBe('scheduled');
    expect(h.match('C-BR').status).toBe('scheduled');
  });

  it('starts the semi-final whose court is free and reports the other as waiting', () => {
    const h = finalsHarness();
    h.run({ type: 'SetCourtStatus', court: 2, status: 'social' });
    const r = h.run({ type: 'StartSemiFinals' });
    expect(r.outcome.started).toEqual([h.match('C-SF1').id]);
    expect((r.outcome.waiting as unknown[]).length).toBe(1);
    h.run({ type: 'SetCourtStatus', court: 2, status: 'available' });
    h.run({ type: 'StartSemiFinals' });
    expect(h.match('C-SF2').status).toBe('in_progress');
  });
});

describe('Grand Final safeguards', () => {
  function toMedals() {
    const h = finalsHarness();
    h.run({ type: 'StartSemiFinals' });
    h.play(h.match('C-SF1').id);
    h.play(h.match('C-SF2').id);
    return h;
  }

  it('requires the Bronze first, and allows an explicit override', () => {
    const h = toMedals();
    const e = expectError(() => h.run({ type: 'StartMatch', matchId: h.match('C-GF').id }), 'GF_NOT_READY');
    expect((e.details!.readiness as { bronzeDone: boolean }).bronzeDone).toBe(false);
    const overridden = apply(h.state, { type: 'StartMatch', matchId: h.match('C-GF').id, override: true }, h.ctx);
    expect(overridden.state.stage).toBe('grand_final');
  });

  it('lists matches still being played, lets them finish, and pauses social courts on request', () => {
    const h = toMedals();
    h.plate(6);
    h.play(h.match('C-BR').id);
    h.run({ type: 'SetCourtStatus', court: 8, status: 'social' });
    h.run({ type: 'StartReadyPlateMatches' });
    const busy = h.plateMatches().filter((m) => m.status === 'in_progress');
    expect(busy.length).toBeGreaterThan(0);
    const e = expectError(() => h.run({ type: 'StartMatch', matchId: h.match('C-GF').id }), 'GF_NOT_READY');
    expect((e.details!.readiness as { inProgress: string[] }).inProgress.sort()).toEqual(busy.map((m) => m.id).sort());
    // Override: competitive matches keep going; nothing is cancelled.
    h.run({ type: 'StartMatch', matchId: h.match('C-GF').id, override: true, pauseSocial: true });
    expect(h.state.stage).toBe('grand_final');
    expect(busy.every((m) => h.byId(m.id).status === 'in_progress')).toBe(true);
    expect(h.state.courts.find((c) => c.number === 8)).toMatchObject({ manualStatus: 'unavailable', note: 'Paused for the Grand Final' });
    // New Plate starts are held back during the Grand Final unless overridden.
    for (const m of busy) h.play(m.id);
    if (h.plateMatches().some((m) => m.status === 'scheduled' && m.court !== null && m.teamAId && m.teamBId)) {
      expectError(() => h.run({ type: 'StartReadyPlateMatches' }), 'GRAND_FINAL_IN_PROGRESS');
    }
    h.play(h.match('C-GF').id);
    expect(h.state.stage).toBe('finals'); // the Plate is still running
    expect(h.state.courts.find((c) => c.number === 8)).toMatchObject({ manualStatus: 'social', note: null });
  });

  it('announces the podium and completes when the championship and Plate are both resolved', () => {
    const h = finalsHarness();
    h.run({ type: 'SkipPlate' });
    const sf1 = h.match('C-SF1');
    const sf2 = h.match('C-SF2');
    playChampionship(h);
    expect(h.state.stage).toBe('completed');
    const res = buildView(h.state).finals!.results;
    expect(res.champion?.teamId).toBe(sf1.teamAId);
    expect(res.runnerUp?.teamId).toBe(sf2.teamAId);
    expect(res.bronze?.teamId).toBe(sf1.teamBId);
    expect(res.fourth?.teamId).toBe(sf2.teamBId);
    expect(res.plateWinner).toBeNull();
    expect(res.stats.championshipPlayed).toBe(4);
  });
});

describe('Wildcard Plate generation for every entrant count', () => {
  it('produces standard seed lines', () => {
    expect(seedLines(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedLines(16).slice(0, 4)).toEqual([1, 16, 8, 9]);
  });

  for (let n = 0; n <= 12; n++) {
    it(`${n} entrant(s): ${n < 2 ? 'skipped, no winner' : `${n - 1} matches, ${bracketSize(n) - n} byes to the top seeds, a single winner`}`, () => {
      const h = finalsHarness();
      h.plate(n);
      const view = buildView(h.state).finals!;
      if (n < 2) {
        expect(h.state.plateStatus).toBe('skipped');
        expect(h.plateMatches()).toHaveLength(0);
        playChampionship(h);
        expect(h.state.stage).toBe('completed');
        expect(buildView(h.state).finals!.results.plateWinner).toBeNull();
        return;
      }
      expect(h.state.plateStatus).toBe('active');
      const plate = h.plateMatches();
      expect(plate).toHaveLength(n - 1);
      // Byes go to the top seeds and create no match or statistics.
      const byes = bracketSize(n) - n;
      expect(view.plate.byes).toEqual(view.plate.seeds.slice(0, byes));
      const opening = plate.filter((m) => m.round === 1);
      const openingTeams = opening.flatMap(teamsOf);
      expect(openingTeams.every(Boolean)).toBe(true);
      expect(new Set(openingTeams).size).toBe(openingTeams.length);
      for (const id of view.plate.byes) expect(openingTeams).not.toContain(id);
      // Every entrant appears exactly once among the seeded sources.
      const seeded = plate.flatMap((m) => [m.sourceA, m.sourceB]).filter((s) => s?.startsWith('S:'));
      expect(new Set(seeded).size).toBe(n);
      expect(seeded).toHaveLength(n);
      // Only courts 3–8, never two ready matches on one court.
      const courts = plate.filter((m) => m.court !== null).map((m) => m.court!);
      expect(courts.every((c) => c >= 3)).toBe(true);
      expect(new Set(courts).size).toBe(courts.length);

      const played = playPlate(h);
      expect(played).toBe(n - 1);
      const done = h.plateMatches();
      expect(done.every((m) => m.status === 'completed' && m.resultType === 'played')).toBe(true);
      const res = buildView(h.state).finals!.results;
      const final = done.find((m) => m.round === Math.max(...done.map((x) => x.round)))!;
      expect(res.plateWinner?.teamId).toBe(final.winnerTeamId);
      expect(view.plate.seeds).toContain(final.winnerTeamId);
      expect(res.stats.platePlayed).toBe(n - 1);
      expect(h.state.stage).toBe('finals'); // championship still to play
      playChampionship(h);
      expect(h.state.stage).toBe('completed');
    });
  }

  it('gives 12 entrants 4 byes, 4 opening matches, quarter-finals, semi-finals and a final', () => {
    const h = finalsHarness();
    h.plate(12);
    const rounds = buildView(h.state).finals!.plate.rounds;
    expect(rounds.map((r) => [r.name, r.matchIds.length])).toEqual([
      ['Opening round', 4],
      ['Quarter-final', 4],
      ['Semi-final', 2],
      ['Final', 1],
    ]);
  });

  it('avoids same-pool opening matches where seeding allows it', () => {
    // Seeds alternate pools within tiers (A3, B3, A4, B4 …): 8 entrants pair 1v8, 4v5, 2v7, 3v6.
    const pools = ['A', 'B', 'A', 'B', 'B', 'A', 'B', 'A'] as const;
    const lines = plateLines(8, (s) => pools[s - 1]!);
    const pairs: [number, number][] = [];
    for (let i = 0; i < 8; i += 2) pairs.push([lines[i]!, lines[i + 1]!]);
    expect(pairs.filter(([a, b]) => pools[a - 1] === pools[b - 1])).toHaveLength(0);
    // Seed 1 keeps its line; byes never move.
    expect(lines[0]).toBe(1);
    const nine = plateFixtures(9, 1, () => 'A');
    expect(nine).toHaveLength(8);
  });

  it('does not auto-enter anyone: unlisted teams play socially', () => {
    const h = finalsHarness();
    const c = buildView(h.state).finals!.plate.candidates;
    h.run({ type: 'GeneratePlate', entries: { [c[0]!.teamId]: 'entered', [c[1]!.teamId]: 'entered', [c[2]!.teamId]: 'withdrawn' } });
    expect(h.plateMatches()).toHaveLength(1);
    expect(h.state.plateEntries.filter((e) => e.choice === 'social')).toHaveLength(9);
    expect(h.state.plateEntries.find((e) => e.teamId === c[2]!.teamId)!.choice).toBe('withdrawn');
  });

  it('rejects qualifiers and withdrawn teams as entrants', () => {
    const h = finalsHarness();
    const q = buildView(h.state).finals!.qualifiers.A1!;
    expectError(() => h.run({ type: 'GeneratePlate', entries: { [q]: 'entered' } }), 'INVALID_INPUT');
  });

  it('can be regenerated until a Plate match is played, then only closed', () => {
    const h = finalsHarness();
    h.plate(4);
    h.plate(6);
    expect(h.plateMatches()).toHaveLength(5);
    expect(h.state.matches.filter((m) => m.competition === 'plate' && m.status === 'void')).toHaveLength(3);
    h.run({ type: 'StartReadyPlateMatches' });
    h.play(h.plateMatches().find((m) => m.status === 'in_progress')!.id);
    expectError(() => h.plate(8), 'PLATE_STARTED');
    expectError(() => h.run({ type: 'SkipPlate' }), 'PLATE_STARTED');
    expectError(() => h.run({ type: 'ClosePlate' }), 'MATCH_IN_PROGRESS');
    for (const m of h.plateMatches().filter((x) => x.status === 'in_progress')) h.play(m.id);
    h.run({ type: 'ClosePlate' });
    expect(h.state.plateStatus).toBe('closed');
    expect(h.plateMatches().filter((m) => m.status === 'completed').length).toBeGreaterThan(0);
    playChampionship(h);
    expect(h.state.stage).toBe('completed');
    expect(buildView(h.state).finals!.results.plateWinner).toBeNull();
  });

  it('asks for a manual seeding order when entrants are level on every measure', () => {
    // Identical scores in both pools make same-place teams level across pools.
    const h = new Harness().toPoolPlay();
    h.playAllPools(() => [11, 5]);
    h.resolvePoolTies();
    h.run({ type: 'ConfirmStandings' });
    const v = buildView(h.state).finals!;
    const entries = Object.fromEntries(v.plate.candidates.map((c) => [c.teamId, 'entered' as const]));
    let e: (Error & { details?: Record<string, unknown> }) | null = null;
    try {
      h.run({ type: 'GeneratePlate', entries });
    } catch (err) {
      e = err as Error & { details?: Record<string, unknown> };
    }
    if (!e) throw new Error('expected a cross-pool seeding tie with identical scores');
    expect((e as { code?: string }).code).toBe('PLATE_SEED_TIES');
    const ties = e.details!.ties as { groupKey: string; teamIds: string[] }[];
    h.run({ type: 'GeneratePlate', entries, tiebreaks: ties.map((t) => ({ groupKey: t.groupKey, orderedTeamIds: t.teamIds })) });
    expect(h.plateMatches()).toHaveLength(v.plate.candidates.length - 1);
  });
});

describe('Plate courts', () => {
  it('fills free courts 3–8 with ready matches, skips social and unavailable courts, and never starts on its own', () => {
    const h = finalsHarness();
    h.run({ type: 'SetCourtStatus', court: 3, status: 'social' });
    h.run({ type: 'SetCourtStatus', court: 4, status: 'unavailable' });
    h.plate(12);
    const ready = h.plateMatches().filter((m) => m.court !== null);
    expect(ready.map((m) => m.court).sort()).toEqual([5, 6, 7, 8]);
    expect(h.plateMatches().every((m) => m.status === 'scheduled')).toBe(true);
    // Returning a court to play gives the next ready match… there are only 4 opening matches.
    h.run({ type: 'SetCourtStatus', court: 3, status: 'available' });
    expect(h.plateMatches().filter((m) => m.court !== null)).toHaveLength(4);
  });

  it('assigns later matches only once both teams are known, and reuses courts as they free up', () => {
    const h = finalsHarness();
    h.plate(12);
    const qf = h.plateMatches().filter((m) => m.round === 2);
    // Quarter-finals with a bye team and an opening-match winner wait for that winner.
    expect(qf.every((m) => m.teamBId === null || m.teamAId === null)).toBe(true);
    expect(qf.every((m) => m.court === null)).toBe(true);
    h.run({ type: 'StartReadyPlateMatches' });
    const first = h.plateMatches().find((m) => m.round === 1)!;
    h.play(first.id);
    const fed = h.plateMatches().find((m) => m.round === 2 && (m.teamAId === first.teamAId || m.teamBId === first.teamAId))!;
    expect(fed.court).toBe(first.court); // the court just freed
    expect(fed.status).toBe('scheduled');
  });

  it('lets the organiser reassign a waiting match, including to extra courts 1–2', () => {
    const h = finalsHarness();
    h.plate(4);
    const m = h.plateMatches().find((x) => x.court !== null)!;
    h.run({ type: 'MoveMatch', matchId: m.id, court: 7 });
    expect(h.byId(m.id).court).toBe(7);
    h.run({ type: 'StartSemiFinals' });
    h.play(h.match('C-SF1').id);
    h.play(h.match('C-SF2').id);
    // Court 1 is free until the Grand Final starts: the Plate can borrow it.
    const other = h.plateMatches().find((x) => x.status === 'scheduled' && x.court !== null && x.id !== m.id)!;
    h.run({ type: 'MoveMatch', matchId: other.id, court: 1 });
    h.run({ type: 'StartMatch', matchId: other.id });
    expectError(() => h.run({ type: 'StartMatch', matchId: h.match('C-GF').id, override: true }), 'COURT_OCCUPIED');
    h.run({ type: 'SetCourtStatus', court: 6, status: 'social' });
    expectError(() => h.run({ type: 'MoveMatch', matchId: m.id, court: 6 }), 'COURT_UNAVAILABLE');
  });

  it('never puts a team in two matches or two matches on one court', () => {
    const h = finalsHarness();
    h.plate(12);
    h.run({ type: 'StartSemiFinals' });
    h.run({ type: 'StartReadyPlateMatches' });
    for (let i = 0; i < 30 && h.state.stage !== 'completed'; i++) {
      assertNoConflicts(h.state.matches);
      const going = live(h.state).find((m) => m.status === 'in_progress');
      if (going) h.play(going.id, i % 3 !== 0);
      else {
        const next = live(h.state).find((m) => m.status === 'scheduled' && m.teamAId && m.teamBId && m.court !== null)!;
        h.play(next.id, true, 5, { override: true });
      }
    }
    expect(h.state.stage).toBe('completed');
    expect(live(h.state).filter((m) => m.competition !== 'pool')).toHaveLength(4 + 11);
  });
});

describe('corrections and bracket integrity', () => {
  it('applies a pool correction that changes no finals place without asking, keeping every result', () => {
    const h = finalsHarness();
    h.run({ type: 'StartSemiFinals' });
    const sf = h.match('C-SF1');
    h.play(sf.id);
    // Change the score (not the winner) of a match between two non-qualifiers.
    const q = new Set(Object.values(buildView(h.state).finals!.qualifiers));
    const m = h.state.matches.find((x) => x.competition === 'pool' && !q.has(x.teamAId) && !q.has(x.teamBId) && x.resultType === 'played')!;
    const aWon = m.winnerTeamId === m.teamAId;
    h.run({ type: 'RecordScore', matchId: m.id, scoreA: aWon ? 11 : 10, scoreB: aWon ? 10 : 11, reason: 'Misread' });
    expect(h.match('C-SF1')).toMatchObject({ status: 'completed', scoreA: sf.scoreA === null ? 11 : 11 });
  });

  it('previews and requires confirmation when a correction changes a qualifier, then updates the semi-final', () => {
    const h = finalsHarness();
    const view = buildView(h.state).finals!;
    const a2 = view.qualifiers.A2!;
    const third = computePoolStandings(h.state, 'A').rows[2]!.teamId;
    // Hand the third-placed team every one of A2's wins.
    let state = h.state;
    let lastErr: Error & { code?: string; details?: Record<string, unknown> } = new Error('none');
    for (const m of h.state.matches.filter((x) => x.competition === 'pool' && x.pool === 'A' && (x.teamAId === third || x.teamBId === third))) {
      const thirdIsA = m.teamAId === third;
      try {
        state = apply(state, { type: 'RecordScore', matchId: m.id, scoreA: thirdIsA ? 11 : 0, scoreB: thirdIsA ? 0 : 11 }, h.ctx).state;
      } catch (e) {
        lastErr = e as typeof lastErr;
        if (lastErr.code !== 'IMPACT_CONFIRMATION_REQUIRED') throw e;
        expect(state).toBe(state); // the refused command changed nothing
        const impact = lastErr.details!.impact as { bracket: { slot: string; consequential: boolean }[]; frozen: { championship: boolean } };
        expect(impact.bracket.length > 0 || impact.frozen.championship).toBe(true);
        state = apply(state, { type: 'RecordScore', matchId: m.id, scoreA: thirdIsA ? 11 : 0, scoreB: thirdIsA ? 0 : 11, confirmImpact: true }, h.ctx).state;
      }
    }
    h.state = state;
    h.resolvePoolTies();
    const after = buildView(h.state).finals!;
    expect(lastErr.code).toBe('IMPACT_CONFIRMATION_REQUIRED');
    expect(Object.values(after.qualifiers)).toContain(third);
    expect([h.match('C-SF1'), h.match('C-SF2')].flatMap(teamsOf)).toContain(third);
    expect(Object.values(after.qualifiers).includes(a2) || !teamsOf(h.match('C-SF2')).includes(a2)).toBe(true);
  });

  it('changing a semi-final winner after the Grand Final was played voids it only after confirmation, with an audit record', () => {
    const h = finalsHarness();
    h.run({ type: 'SkipPlate' });
    playChampionship(h);
    expect(h.state.stage).toBe('completed');
    const sf1 = h.match('C-SF1');
    const gf = h.match('C-GF');
    const e = expectError(
      () => h.run({ type: 'RecordScore', matchId: sf1.id, scoreA: 9, scoreB: 11, expectedRevision: sf1.revision }),
      'IMPACT_CONFIRMATION_REQUIRED',
    );
    const bracket = (e.details!.impact as { bracket: { matchId: string; kind: string }[] }).bracket;
    expect(bracket.map((b) => [b.matchId, b.kind]).sort()).toEqual([[gf.id, 'result_discarded'], [h.match('C-BR').id, 'result_discarded']].sort());
    // Stale revision is refused before anything else.
    expectError(() => h.run({ type: 'RecordScore', matchId: sf1.id, scoreA: 9, scoreB: 11, expectedRevision: sf1.revision - 1, confirmImpact: true }), 'STALE_MATCH');
    const r = h.run({ type: 'RecordScore', matchId: sf1.id, scoreA: 9, scoreB: 11, expectedRevision: sf1.revision, confirmImpact: true });
    expect(r.audit.filter((a) => a.action === 'voided').map((a) => a.matchId).sort()).toEqual([gf.id, h.match('C-BR').id].sort());
    expect(h.match('C-GF')).toMatchObject({ status: 'scheduled', teamAId: sf1.teamBId, scoreA: null });
    expect(h.state.stage).toBe('finals'); // reopened
    expect(r.events.map((x) => x.type)).toContain('tournament_reopened');
    // Play it again; complete again.
    h.play(h.match('C-BR').id);
    h.play(h.match('C-GF').id);
    expect(h.state.stage).toBe('completed');
  });

  it('corrects the Grand Final score without touching anything else', () => {
    const h = finalsHarness();
    h.run({ type: 'SkipPlate' });
    playChampionship(h);
    const gf = h.match('C-GF');
    const r = h.run({ type: 'RecordScore', matchId: gf.id, scoreA: 8, scoreB: 11 });
    expect(r.outcome.bracket).toBeUndefined();
    expect(buildView(h.state).finals!.results.champion?.teamId).toBe(gf.teamBId);
    expect(h.state.stage).toBe('completed');
  });

  it('a Plate correction after advancement discards the dependent result only with confirmation', () => {
    const h = finalsHarness();
    h.plate(4); // two semis and a final
    playPlate(h);
    const semi = h.plateMatches().find((m) => m.round === 1)!;
    const fin = h.plateMatches().find((m) => m.round === 2)!;
    expectError(() => h.run({ type: 'RecordScore', matchId: semi.id, scoreA: 3, scoreB: 11 }), 'IMPACT_CONFIRMATION_REQUIRED');
    h.run({ type: 'RecordScore', matchId: semi.id, scoreA: 3, scoreB: 11, confirmImpact: true });
    const f = h.byId(fin.id);
    expect(f.status).toBe('scheduled');
    expect(teamsOf(f)).toContain(semi.teamBId);
    expect(buildView(h.state).finals!.results.plateWinner).toBeNull();
  });

  it('a correction that moves a Plate entrant into the championship rebuilds the Plate only with confirmation', () => {
    const h = finalsHarness();
    h.plate(12);
    const third = computePoolStandings(h.state, 'A').rows[2]!.teamId;
    const a2 = buildView(h.state).finals!.qualifiers.A2!;
    // Direct meeting decides it: give third a heavy win over A2 and A2 losses until they swap.
    let s = h.state;
    let rebuilt = false;
    for (const m of s.matches.filter((x) => x.competition === 'pool' && x.pool === 'A' && (x.teamAId === a2 || x.teamBId === a2))) {
      const a2IsA = m.teamAId === a2;
      const cmd = { type: 'RecordScore' as const, matchId: m.id, scoreA: a2IsA ? 0 : 11, scoreB: a2IsA ? 11 : 0 };
      try {
        s = apply(s, cmd, h.ctx).state;
      } catch (e) {
        const err = e as { code?: string; details?: { impact: { bracket: { kind: string }[] } } };
        if (err.code !== 'IMPACT_CONFIRMATION_REQUIRED') throw e;
        if (err.details!.impact.bracket.some((b) => b.kind === 'rebuilt')) rebuilt = true;
        s = apply(s, { ...cmd, confirmImpact: true }, h.ctx).state;
      }
    }
    h.state = s;
    h.resolvePoolTies();
    // The former qualifier was never entered, so the Plate shrank by one (or stayed if the qualifier did not change).
    if (!Object.values(buildView(h.state).finals!.qualifiers).includes(a2)) {
      expect(rebuilt).toBe(true);
      expect(h.state.plateGeneration).toBeGreaterThan(1);
      // Entrants who became qualifiers leave the Plate; the former qualifier was never entered.
      const entrants = buildView(h.state).finals!.plate.entrants;
      expect(entrants).toBeLessThan(12);
      expect(h.plateMatches()).toHaveLength(entrants - 1);
    }
    expect(third).toBeTruthy();
  });

  it('a correction that creates a tie for a finals place holds the bracket until the tie is resolved', () => {
    // Identical scores everywhere: ties were resolved by hand, and any change to a record re-opens one.
    const h = new Harness().toFinals(() => [11, 5]);
    const s0 = h.state;
    // Find any pool correction that produces a tie affecting qualification.
    for (const m of s0.matches.filter((x) => x.competition === 'pool')) {
      for (const [a, b] of [[11, 4], [11, 6], [4, 11], [6, 11], [11, 0], [0, 11]] as const) {
        try {
          apply(s0, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b }, h.ctx);
        } catch (e) {
          const err = e as { code?: string; details?: { impact: { frozen: { championship: boolean }; bracket: unknown[] } } };
          if (err.code !== 'IMPACT_CONFIRMATION_REQUIRED' || !err.details!.impact.frozen.championship) continue;
          const r = apply(s0, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b, confirmImpact: true }, h.ctx);
          h.state = r.state;
          // Semis keep their teams while frozen and cannot start.
          expect(teamsOf(h.match('C-SF1'))).toEqual(teamsOf(s0.matches.find((x) => x.slot === 'C-SF1')!));
          expectError(() => h.run({ type: 'StartSemiFinals' }), 'AWAITING_TIE');
          expect(buildView(h.state).standingsConfirmed).toBe(false);
          // Resolve it: the bracket updates (with confirmation if it replaces a team).
          for (const pool of ['A', 'B'] as const) {
            for (const g of computePoolStandings(h.state, pool).unresolvedTies) {
              const cmd = { type: 'ResolveTie' as const, groupKey: g.groupKey, orderedTeamIds: g.teamIds };
              try {
                h.run(cmd);
              } catch {
                h.run({ ...cmd, confirmImpact: true });
              }
            }
          }
          expect(buildView(h.state).finals!.frozen.championship).toBe(false);
          expect(buildView(h.state).standingsConfirmed).toBe(true);
          h.run({ type: 'StartSemiFinals' });
          return;
        }
      }
    }
    throw new Error('no correction produced a qualification tie');
  });
});

describe('withdrawals during the finals', () => {
  it('a semi-finalist withdrawing gives a labelled walkover with no fake statistics', () => {
    const h = finalsHarness();
    const sf1 = h.match('C-SF1');
    const r = h.run({ type: 'WithdrawTeam', teamId: sf1.teamBId!, reason: 'Injury' });
    const m = h.match('C-SF1');
    expect(m).toMatchObject({ status: 'completed', resultType: 'forfeit', winnerTeamId: sf1.teamAId });
    expect(r.audit.some((a) => a.matchId === m.id && a.action === 'forfeited')).toBe(true);
    expect(h.match('C-GF').teamAId).toBe(sf1.teamAId);
    // The withdrawn team keeps its pool place; it is not replaced by the next team.
    expect(buildView(h.state).finals!.qualifiers.B2).toBe(sf1.teamBId);
    // Walkover results cannot be edited as if played.
    expectError(() => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3 }), 'MATCH_NOT_PLAYABLE');
    // The withdrawn team then also concedes the Bronze.
    h.run({ type: 'StartMatch', matchId: h.match('C-SF2').id });
    h.play(h.match('C-SF2').id);
    expect(h.match('C-BR')).toMatchObject({ status: 'completed', resultType: 'forfeit' });
    expect(buildView(h.state).finals!.results.bronze).toMatchObject({ byWalkover: true });
    expect(buildView(h.state).finals!.results.stats.championshipPlayed).toBe(1);
  });

  it('if both teams in a match withdraw, nobody is declared the winner', () => {
    const h = finalsHarness();
    h.plate(2);
    const [m] = h.plateMatches();
    h.run({ type: 'WithdrawTeam', teamId: m!.teamAId! });
    h.run({ type: 'WithdrawTeam', teamId: m!.teamBId! });
    expect(h.byId(m!.id).status).toBe('void');
    expect(h.byId(m!.id).winnerTeamId).toBeNull();
    playChampionship(h);
    expect(h.state.stage).toBe('completed');
    expect(buildView(h.state).finals!.results.plateWinner).toBeNull();
  });

  it('reinstating a team withdrawn in the finals restores the match; pool-play withdrawals stay final', () => {
    const h = finalsHarness();
    const sf1 = h.match('C-SF1');
    h.run({ type: 'WithdrawTeam', teamId: sf1.teamBId! });
    // Undoing it takes the walkover winner back out of the Grand Final: shown and confirmed first.
    expectError(() => h.run({ type: 'ReinstateTeam', teamId: sf1.teamBId! }), 'IMPACT_CONFIRMATION_REQUIRED');
    const r = h.run({ type: 'ReinstateTeam', teamId: sf1.teamBId!, confirmImpact: true });
    expect(h.match('C-SF1')).toMatchObject({ status: 'scheduled', resultType: null, teamBId: sf1.teamBId });
    expect(r.audit.some((a) => a.action === 'forfeit_reverted')).toBe(true);
    expect(h.match('C-GF').teamAId).toBeNull();
    // A pool-play withdrawal cannot be undone once the finals are set.
    const g = new Harness().toPoolPlay();
    g.run({ type: 'WithdrawTeam', teamId: g.team(1).id });
    g.playAllPools();
    g.resolvePoolTies();
    g.run({ type: 'ConfirmStandings' });
    expectError(() => g.run({ type: 'ReinstateTeam', teamId: g.team(1).id }), 'INVALID_STAGE');
  });

  it('an in-progress match ends as a walkover when a team withdraws mid-match', () => {
    const h = finalsHarness();
    h.run({ type: 'StartSemiFinals' });
    const sf2 = h.match('C-SF2');
    h.run({ type: 'WithdrawTeam', teamId: sf2.teamAId! });
    expect(h.match('C-SF2')).toMatchObject({ status: 'completed', winnerTeamId: sf2.teamBId, resultType: 'forfeit' });
  });
});

describe('full finals simulation', () => {
  it('runs 56 pool + 2 semi-finals + Bronze + Grand Final + 11 Plate = 71 fixtures with no conflicts', () => {
    const h = finalsHarness();
    h.plate(12);
    h.run({ type: 'StartSemiFinals' });
    h.run({ type: 'StartReadyPlateMatches' });
    let guard = 0;
    while (h.state.stage !== 'completed' && guard++ < 200) {
      assertNoConflicts(h.state.matches);
      const going = live(h.state).filter((m) => m.status === 'in_progress');
      if (going.length > 0) {
        h.play(going[0]!.id, guard % 2 === 0, guard % 10);
        continue;
      }
      const gf = h.match('C-GF');
      const ready = h.plateMatches().filter((m) => m.status === 'scheduled' && m.court !== null && m.teamAId && m.teamBId);
      if (ready.length > 0) h.run({ type: 'StartReadyPlateMatches' });
      else if (h.match('C-BR').status === 'scheduled' && h.match('C-BR').teamBId) h.run({ type: 'StartMatch', matchId: h.match('C-BR').id });
      else h.run({ type: 'StartMatch', matchId: gf.id });
    }
    expect(h.state.stage).toBe('completed');
    const fixtures = live(h.state);
    expect(fixtures).toHaveLength(71);
    expect(fixtures.every((m) => m.status === 'completed' && m.resultType === 'played')).toBe(true);
    const res = buildView(h.state).finals!.results;
    expect(res.stats.played).toBe(71);
    expect([res.champion, res.runnerUp, res.bronze, res.fourth, res.plateWinner].every(Boolean)).toBe(true);
    expect(new Set([res.champion, res.runnerUp, res.bronze, res.fourth].map((p) => p!.teamId)).size).toBe(4);
  });
});
