import { describe, expect, it } from 'vitest';
import { apply, buildView, computePoolStandings, type TournamentState } from '../../src/engine';
import { Harness, expectError } from './helpers';

describe('lifecycle restrictions', () => {
  it('refuses commands that do not belong to the current stage', () => {
    const h = new Harness();
    expectError(() => h.run({ type: 'ConfirmPools' }), 'INVALID_STAGE');
    expectError(() => h.run({ type: 'StartNextRound' }), 'INVALID_STAGE');
    expectError(() => h.run({ type: 'ConfirmStandings' }), 'INVALID_STAGE');
    h.registerAll();
    expectError(() => h.run({ type: 'StartNextRound' }), 'INVALID_STAGE');
    h.run({ type: 'GeneratePools' });
    expectError(() => h.run({ type: 'StartNextRound' }), 'INVALID_STAGE');
    h.run({ type: 'ConfirmPools' });
    expectError(() => h.run({ type: 'ConfirmStandings' }), 'INVALID_STAGE');
  });

  it('locks the scoring format once pool play begins', () => {
    const h = new Harness().registerAll();
    h.run({ type: 'UpdateSettings', scoringMode: 'win_by_2' });
    expect(h.state.scoringMode).toBe('win_by_2');
    h.run({ type: 'GeneratePools' });
    h.run({ type: 'ConfirmPools' });
    expectError(() => h.run({ type: 'UpdateSettings', scoringMode: 'first_to_11' }), 'SCORING_LOCKED');
    // Other settings remain editable.
    h.run({ type: 'UpdateSettings', name: 'The Wildcard Cup 2027', publicVisible: false });
    expect(h.state.publicVisible).toBe(false);
  });

  it('archives only with the exact tournament name, and refuses everything afterwards', () => {
    const h = new Harness().registerAll(3);
    expectError(() => h.run({ type: 'ArchiveTournament', confirmName: 'the wildcard cup' }), 'CONFIRMATION_MISMATCH');
    h.run({ type: 'ArchiveTournament', confirmName: 'The Wildcard Cup' });
    expect(h.state.archivedAt).not.toBeNull();
    expect(h.state.teams).toHaveLength(3); // archived, not deleted
    expectError(() => h.run({ type: 'CreateTeam', player1: 'A', player2: 'B' }), 'ARCHIVED');
  });

  it('does not mutate the input state (pure)', () => {
    const h = new Harness().registerAll();
    const before = JSON.stringify(h.state);
    apply(h.state, { type: 'GeneratePools' }, h.ctx);
    expect(JSON.stringify(h.state)).toBe(before);
  });
});

describe('rounds', () => {
  it('starts all eight matches of a round with one command and gates the next round', () => {
    const h = new Harness().toPoolPlay();
    expect(buildView(h.state).round).toMatchObject({ currentRound: null, canStartNextRound: true, nextRound: 1 });
    const r = h.run({ type: 'StartNextRound' });
    expect(r.outcome.started).toHaveLength(8);
    expect(h.roundMatches(1).every((m) => m.status === 'in_progress')).toBe(true);
    expect(h.state.matches.filter((m) => m.status === 'in_progress')).toHaveLength(8);
    expectError(() => h.run({ type: 'StartNextRound' }), 'ROUND_INCOMPLETE');

    const ms = h.roundMatches(1);
    ms.slice(0, 5).forEach((m) => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3 }));
    expect(buildView(h.state).round).toMatchObject({ currentRound: 1, recorded: 5, matchesInRound: 8, canStartNextRound: false });
    ms.slice(5).forEach((m) => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 2, scoreB: 11 }));
    expect(buildView(h.state).round).toMatchObject({ recorded: 8, canStartNextRound: true, nextRound: 2 });
    h.run({ type: 'StartNextRound' });
    expect(h.state.currentRound).toBe(2);
  });

  it('runs all seven rounds then moves to standings review automatically', () => {
    const h = new Harness().toPoolPlay().playAllPools();
    expect(h.state.stage).toBe('standings_review');
    expect(h.state.currentRound).toBe(7);
    expect(buildView(h.state).progress).toEqual({ poolMatchesCompleted: 56, poolMatchesTotal: 56 });
    expectError(() => h.run({ type: 'StartNextRound' }), 'INVALID_STAGE');
  });

  it('allows starting a next-round match early only when its teams and court are free', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    const r1 = h.roundMatches(1);
    const r2 = h.roundMatches(2);
    // Every round-2 match involves teams still playing in round 1.
    expectError(() => h.run({ type: 'StartMatch', matchId: r2[0]!.id }), r2[0]!.court === r1.find((m) => m.court === r2[0]!.court)!.court ? 'COURT_OCCUPIED' : 'TEAM_BUSY');
    // Finish the round-1 matches that involve a round-2 match's teams and that occupy its court.
    const target = r2[0]!;
    const blockers = r1.filter((m) => m.court === target.court || [m.teamAId, m.teamBId].some((t) => t === target.teamAId || t === target.teamBId));
    blockers.forEach((m) => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 0 }));
    h.run({ type: 'StartMatch', matchId: target.id });
    expect(h.state.matches.find((m) => m.id === target.id)!.status).toBe('in_progress');
    // Finishing round 1 then starting round 2 skips the match already under way.
    r1.filter((m) => !blockers.includes(m)).forEach((m) => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 0 }));
    const r = h.run({ type: 'StartNextRound' });
    expect(r.outcome.started).toHaveLength(7);
  });
});

describe('courts', () => {
  it('rejects moving an active match onto an occupied court', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    const [m1, m2] = h.roundMatches(1);
    expectError(() => h.run({ type: 'MoveMatch', matchId: m1!.id, court: m2!.court! }), 'COURT_OCCUPIED');
    expectError(() => h.run({ type: 'MoveMatch', matchId: m1!.id, court: 9 }), 'INVALID_INPUT');
    expectError(() => h.run({ type: 'MoveMatch', matchId: m1!.id, court: 0 }), 'INVALID_INPUT');
  });

  it('swaps scheduled matches of the same round when moved onto each other', () => {
    const h = new Harness().toPoolPlay();
    const [a, b] = h.roundMatches(1);
    const [ca, cb] = [a!.court, b!.court];
    const r = h.run({ type: 'MoveMatch', matchId: a!.id, court: cb! });
    expect(r.outcome.swappedWith).toBe(b!.id);
    const after = h.roundMatches(1);
    expect(after.find((m) => m.id === a!.id)!.court).toBe(cb);
    expect(after.find((m) => m.id === b!.id)!.court).toBe(ca);
  });

  it('moves a match to a free court when one becomes unavailable mid-round', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    const ms = h.roundMatches(1);
    const done = ms[0]!;
    h.run({ type: 'RecordScore', matchId: done.id, scoreA: 11, scoreB: 5 });
    const moving = ms[1]!;
    const oldCourt = moving.court!;
    h.run({ type: 'MoveMatch', matchId: moving.id, court: done.court! });
    h.run({ type: 'SetCourtStatus', court: oldCourt, status: 'unavailable', note: 'Net broken' });
    expect(buildView(h.state).courts.find((c) => c.number === oldCourt)).toMatchObject({ status: 'unavailable', note: 'Net broken' });
    expectError(() => h.run({ type: 'SetCourtStatus', court: done.court!, status: 'social' }), 'COURT_OCCUPIED');
  });

  it('holds a round match back when its court is unavailable, then starts it once moved', () => {
    const h = new Harness().toPoolPlay();
    const m = h.roundMatches(1)[0]!;
    h.run({ type: 'SetCourtStatus', court: m.court!, status: 'unavailable' });
    const r = h.run({ type: 'StartNextRound' });
    expect(r.outcome.started).toHaveLength(7);
    expect((r.outcome.waiting as unknown[])).toHaveLength(1);
    expectError(() => h.run({ type: 'StartMatch', matchId: m.id }), 'COURT_UNAVAILABLE');
    const other = h.roundMatches(1).find((x) => x.id !== m.id)!;
    h.run({ type: 'RecordScore', matchId: other.id, scoreA: 11, scoreB: 1 });
    h.run({ type: 'MoveMatch', matchId: m.id, court: other.court! });
    h.run({ type: 'StartMatch', matchId: m.id });
    expect(h.state.matches.find((x) => x.id === m.id)!.status).toBe('in_progress');
  });

  it('shows social play and the active pool match on the court board', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    const board = buildView(h.state).courts;
    expect(board).toHaveLength(8);
    expect(board.every((c) => c.status === 'pool' && c.activeMatchId)).toBe(true);
  });
});

describe('score entry and corrections', () => {
  function started() {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    return { h, m: h.roundMatches(1)[0]! };
  }

  it('records a result, derives the winner and audits it', () => {
    const { h, m } = started();
    const r = h.run({ type: 'RecordScore', matchId: m.id, scoreA: 7, scoreB: 11 });
    const saved = h.state.matches.find((x) => x.id === m.id)!;
    expect(saved).toMatchObject({ status: 'completed', scoreA: 7, scoreB: 11, winnerTeamId: m.teamBId, resultType: 'played', revision: 1 });
    expect(r.audit).toEqual([{ matchId: m.id, action: 'entered', oldA: null, oldB: null, newA: 7, newB: 11, reason: null }]);
  });

  it('rejects invalid scores and scores for matches that have not started', () => {
    const { h, m } = started();
    for (const [a, b] of [[11, 11], [12, 10], [-1, 11], [11, 2.5]] as const) {
      expectError(() => h.run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b }), 'INVALID_SCORE');
    }
    const future = h.roundMatches(2)[0]!;
    expectError(() => h.run({ type: 'RecordScore', matchId: future.id, scoreA: 11, scoreB: 0 }), 'MATCH_NOT_PLAYABLE');
    expectError(() => h.run({ type: 'RecordScore', matchId: 'nope', scoreA: 11, scoreB: 0 }), 'NOT_FOUND');
  });

  it('treats re-submitting the identical score as a no-op', () => {
    const { h, m } = started();
    h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 6, expectedRevision: 0 });
    const r = h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 6, expectedRevision: 0 });
    expect(r.changed).toBe(false);
    expect(r.outcome.alreadyRecorded).toBe(true);
    expect(h.state.matches.find((x) => x.id === m.id)!.revision).toBe(1);
  });

  it('corrects a score with an audit trail, and refuses a stale correction', () => {
    const { h, m } = started();
    h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 6 });
    const r = h.run({ type: 'RecordScore', matchId: m.id, scoreA: 6, scoreB: 11, expectedRevision: 1, reason: 'Sides swapped' });
    expect(r.audit[0]).toMatchObject({ action: 'corrected', oldA: 11, oldB: 6, newA: 6, newB: 11, reason: 'Sides swapped' });
    expect(h.state.matches.find((x) => x.id === m.id)).toMatchObject({ winnerTeamId: m.teamBId, revision: 2 });
    // A phone that still shows revision 1 cannot overwrite the newer value blind.
    const e = expectError(() => h.run({ type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 9, expectedRevision: 1 }), 'STALE_MATCH');
    expect(e.details).toMatchObject({ revision: 2, scoreA: 6, scoreB: 11 });
  });

  it('validates against win-by-two when configured', () => {
    const h = new Harness().registerAll();
    h.run({ type: 'UpdateSettings', scoringMode: 'win_by_2' });
    h.run({ type: 'GeneratePools' });
    h.run({ type: 'ConfirmPools' });
    h.run({ type: 'StartNextRound' });
    const [m1, m2] = h.roundMatches(1);
    expectError(() => h.run({ type: 'RecordScore', matchId: m1!.id, scoreA: 11, scoreB: 10 }), 'INVALID_SCORE');
    h.run({ type: 'RecordScore', matchId: m1!.id, scoreA: 15, scoreB: 14 });
    h.run({ type: 'RecordScore', matchId: m2!.id, scoreA: 10, scoreB: 12 });
  });
});

describe('withdrawals and forfeits', () => {
  it('keeps played results, forfeits the rest 11–0, and removes the team from qualification', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    // Team plays and wins round 1, then withdraws.
    const team = h.roundMatches(1)[0]!.teamAId!;
    h.roundMatches(1).forEach((m) =>
      h.run({ type: 'RecordScore', matchId: m.id, scoreA: m.teamAId === team ? 11 : 4, scoreB: m.teamAId === team ? 2 : 11 }),
    );
    h.run({ type: 'StartNextRound' });
    const r = h.run({ type: 'WithdrawTeam', teamId: team, reason: 'Injury' });
    expect(r.outcome.forfeited).toHaveLength(6);
    const games = h.state.matches.filter((m) => m.teamAId === team || m.teamBId === team);
    expect(games.filter((m) => m.resultType === 'played')).toHaveLength(1);
    for (const m of games.filter((m) => m.resultType === 'forfeit')) {
      expect(m.status).toBe('completed');
      expect(m.winnerTeamId).not.toBe(team);
      expect(m.teamAId === team ? [m.scoreA, m.scoreB] : [m.scoreB, m.scoreA]).toEqual([0, 11]);
    }
    expect(r.audit.every((a) => a.action === 'forfeited')).toBe(true);
    // Rounds continue: the forfeited round-2 match already counts as recorded.
    expect(buildView(h.state).round.recorded).toBe(1);
    h.playRound();
    while (h.state.stage === 'pool_play') {
      h.run({ type: 'StartNextRound' });
      h.playRound();
    }
    const pool = h.state.teams.find((t) => t.id === team)!.pool!;
    const rows = computePoolStandings(h.state, pool).rows;
    const wRow = rows.find((x) => x.teamId === team)!;
    expect(wRow).toMatchObject({ withdrawn: true, position: 8, qualifies: false, played: 7, wins: 1, forfeitLosses: 6 });
    expect(rows.filter((x) => x.qualifies)).toHaveLength(2);
  });

  it('can reinstate a team withdrawn by mistake, restoring its unplayed games', () => {
    const h = new Harness().toPoolPlay();
    h.run({ type: 'StartNextRound' });
    const team = h.roundMatches(1)[0]!.teamAId!;
    h.run({ type: 'WithdrawTeam', teamId: team });
    const r = h.run({ type: 'ReinstateTeam', teamId: team });
    expect(r.outcome.restored).toHaveLength(7);
    const games = h.state.matches.filter((m) => m.teamAId === team || m.teamBId === team);
    expect(games.find((m) => m.round === 1)!.status).toBe('in_progress');
    expect(games.filter((m) => m.round > 1).every((m) => m.status === 'scheduled' && m.scoreA === null)).toBe(true);
    expect(h.state.teams.find((t) => t.id === team)!.withdrawnAt).toBeNull();
  });
});

describe('final standings confirmation and correction safeguards', () => {
  function reviewWithTiesResolved(seedScore?: (i: number) => [number, number]) {
    const h = new Harness().toPoolPlay().playAllPools(seedScore);
    for (const pool of ['A', 'B'] as const) {
      for (const g of computePoolStandings(h.state, pool).unresolvedTies) {
        h.run({ type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds.slice().reverse() });
      }
    }
    return h;
  }

  it('requires every tie among active teams to be resolved before confirming', () => {
    // Identical scores everywhere produce plenty of ties.
    const h = new Harness().toPoolPlay().playAllPools(() => [11, 5]);
    const ties = ['A', 'B'].flatMap((p) => computePoolStandings(h.state, p as 'A').unresolvedTies);
    if (ties.length > 0) expectError(() => h.run({ type: 'ConfirmStandings' }), 'UNRESOLVED_TIES');
    for (const g of ties) h.run({ type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds });
    const r = h.run({ type: 'ConfirmStandings' });
    expect((r.outcome.qualifiers as Record<string, string[]>).A).toHaveLength(2);
    expect(buildView(h.state).standingsConfirmed).toBe(true);
  });

  it('rejects a tie resolution that does not list each tied team once', () => {
    const h = new Harness().toPoolPlay().playAllPools(() => [11, 5]);
    const g = computePoolStandings(h.state, 'A').unresolvedTies[0];
    if (!g) return;
    expectError(() => h.run({ type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds.slice(1) }), 'INVALID_INPUT');
    expectError(() => h.run({ type: 'ResolveTie', groupKey: 'pool:A|bogus', orderedTeamIds: [] }), 'NOT_FOUND');
  });

  it('keeps confirmation when a correction does not change the order', () => {
    const h = reviewWithTiesResolved();
    h.run({ type: 'ConfirmStandings' });
    const before = computePoolStandings(h.state, 'A').rows.map((r) => r.teamId).join();
    // Find a correction that keeps the winner and leaves order unchanged: try trimming a loser's score by one.
    for (const m of h.state.matches.filter((x) => x.competition === 'pool')) {
      const loserIsA = m.winnerTeamId === m.teamBId;
      const loserScore = loserIsA ? m.scoreA! : m.scoreB!;
      if (loserScore === 0) continue;
      const next: TournamentState = (() => {
        try {
          return h.run({ type: 'RecordScore', matchId: m.id, scoreA: loserIsA ? loserScore - 1 : m.scoreA!, scoreB: loserIsA ? m.scoreB! : loserScore - 1 }).state;
        } catch (e) {
          if ((e as { code?: string }).code === 'IMPACT_CONFIRMATION_REQUIRED') return h.state;
          throw e;
        }
      })();
      if (next !== h.state) continue;
      if (computePoolStandings(h.state, 'A').rows.map((r) => r.teamId).join() === before && buildView(h.state).standingsConfirmed) return;
    }
    throw new Error('expected at least one order-preserving correction');
  });

  it('requires explicit confirmation when a correction changes confirmed standings, then clears it', () => {
    const h = reviewWithTiesResolved();
    h.run({ type: 'ConfirmStandings' });
    const leader = computePoolStandings(h.state, 'A').rows[0]!.teamId;
    // Flip one of the leader's wins into a heavy defeat.
    const m = h.state.matches.find((x) => x.competition === 'pool' && x.winnerTeamId === leader)!;
    const [a, b] = m.teamAId === leader ? [0, 11] : [11, 0];
    const e = expectError(() => h.run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b }), 'IMPACT_CONFIRMATION_REQUIRED');
    expect((e.details!.impact as { orderChanged: boolean }).orderChanged).toBe(true);
    expect(h.state.matches.find((x) => x.id === m.id)!.scoreA).toBe(m.scoreA); // nothing changed
    h.run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b, confirmImpact: true });
    // In the finals the confirmed standings follow the corrected results; the bracket follows the new qualifiers.
    const view = buildView(h.state);
    const sf1 = h.state.matches.find((x) => x.slot === 'C-SF1')!;
    if (view.finals!.frozen.championship) expect(h.state.standingsConfirmedHash).toBeNull();
    else {
      expect(view.standingsConfirmed).toBe(true);
      expect(sf1.teamAId).toBe(view.finals!.qualifiers.A1);
    }
  });
});
