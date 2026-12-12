import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { computePoolStandings, type TournamentState } from '../../src/engine';
import { loadState } from '../../src/server/repo';
import { command, count, createTournament, getState, newKey, ok, toPoolPlay } from './helpers';

const db = () => (env as unknown as { DB: D1Database }).DB;

async function toFinals(id: string) {
  await toPoolPlay(id);
  let i = 0;
  for (let round = 1; round <= 7; round++) {
    await ok(id, { type: 'StartNextRound' });
    const { state } = await getState(id);
    for (const m of state.matches.filter((x) => x.status === 'in_progress')) {
      i++;
      await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: i % 2 ? 11 : 3 + (i % 8), scoreB: i % 2 ? 2 + (i % 9) : 11 });
    }
  }
  const { state } = await getState(id);
  for (const pool of ['A', 'B'] as const) {
    for (const g of computePoolStandings(state, pool).unresolvedTies) {
      await ok(id, { type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds });
    }
  }
  return ok(id, { type: 'ConfirmStandings' });
}

const slot = (s: TournamentState, name: string) => s.matches.find((m) => m.slot === name && m.status !== 'void')!;

/** Plays a match; by default side A wins at the match's target (15 in the championship, else 11) to 6. */
async function play(id: string, matchId: string, a?: number, b = 6, extra: Record<string, unknown> = {}) {
  const { state } = await getState(id);
  const m = state.matches.find((x) => x.id === matchId)!;
  a ??= m.competition === 'championship' ? 15 : 11;
  if (m.status === 'scheduled') await ok(id, { type: 'StartMatch', matchId, ...('override' in extra ? { override: extra.override } : {}) });
  const fresh = (await getState(id)).state.matches.find((x) => x.id === matchId)!;
  const { override: _o, ...rest } = extra;
  return ok(id, { type: 'RecordScore', matchId, scoreA: a, scoreB: b, expectedRevision: fresh.revision, ...rest });
}

describe('finals through the API and database', () => {
  it('runs the complete event: 56 pool + 4 championship + 11 Plate = 71 fixtures, reloadable from D1', async () => {
    const id = await createTournament();
    const confirmed = await toFinals(id);
    expect(confirmed.state.stage).toBe('finals');
    expect(confirmed.outcome.plateEligible).toBe(12);

    const cands = confirmed.view.finals.plate.candidates as { teamId: string }[];
    const plate = await ok(id, { type: 'GeneratePlate', entries: Object.fromEntries(cands.map((c) => [c.teamId, 'entered'])) });
    expect(plate.outcome).toMatchObject({ entrants: 12, matches: 11, byes: 4 });
    expect(await count("SELECT count(*) n FROM plate_entries WHERE tournament_id = ? AND choice = 'entered'", id)).toBe(12);

    await ok(id, { type: 'StartSemiFinals' });
    await ok(id, { type: 'StartReadyPlateMatches' });
    let guard = 0;
    for (;;) {
      if (guard++ > 100) throw new Error('did not finish');
      const { state } = await getState(id);
      if (state.stage === 'completed') break;
      const going = state.matches.find((m) => m.status === 'in_progress');
      if (going) {
        const w = going.competition === 'championship' ? 15 : 11;
        await play(id, going.id, guard % 2 ? w : 8, guard % 2 ? 9 : w);
        continue;
      }
      const ready = state.matches.filter((m) => m.competition === 'plate' && m.status === 'scheduled' && m.court !== null && m.teamAId && m.teamBId);
      if (ready.length) await ok(id, { type: 'StartReadyPlateMatches' });
      else if (slot(state, 'C-BR').status === 'scheduled') await ok(id, { type: 'StartMatch', matchId: slot(state, 'C-BR').id });
      else await ok(id, { type: 'StartMatch', matchId: slot(state, 'C-GF').id });
    }

    const { state, view } = await getState(id);
    const live = state.matches.filter((m) => m.status !== 'void');
    expect(live).toHaveLength(71);
    expect(await count("SELECT count(*) n FROM matches WHERE tournament_id = ? AND status = 'completed'", id)).toBe(71);
    expect(view.finals!.results.stats.played).toBe(71);
    expect(view.finals!.results.champion).not.toBeNull();
    expect(view.finals!.results.plateWinner).not.toBeNull();
    expect(await count("SELECT count(*) n FROM event_log WHERE tournament_id = ? AND type = 'tournament_completed'", id)).toBe(1);
    expect(await loadState(db(), id)).toEqual(state);
  });

  it('a refused consequential correction changes nothing; the confirmed one is applied atomically with its audit', async () => {
    const id = await createTournament();
    await toFinals(id);
    await ok(id, { type: 'SkipPlate' });
    await ok(id, { type: 'StartSemiFinals' });
    let { state } = await getState(id);
    await play(id, slot(state, 'C-SF1').id);
    await play(id, slot(state, 'C-SF2').id);
    state = (await getState(id)).state;
    await play(id, slot(state, 'C-BR').id);
    await play(id, slot(state, 'C-GF').id);
    state = (await getState(id)).state;
    expect(state.stage).toBe('completed');
    const version = state.version;
    const audits = await count('SELECT count(*) n FROM result_audit WHERE tournament_id = ?', id);

    const sf1 = slot(state, 'C-SF1');
    const refused = await command(id, { type: 'RecordScore', matchId: sf1.id, scoreA: 6, scoreB: 15, expectedRevision: sf1.revision });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('IMPACT_CONFIRMATION_REQUIRED');
    expect(refused.body.error.details.impact.bracket.length).toBe(2);
    expect((await getState(id)).state.version).toBe(version);
    expect(await count('SELECT count(*) n FROM result_audit WHERE tournament_id = ?', id)).toBe(audits);

    // Stale: another device already changed it.
    const stale = await command(id, { type: 'RecordScore', matchId: sf1.id, scoreA: 6, scoreB: 15, expectedRevision: sf1.revision - 1, confirmImpact: true });
    expect(stale.body.error.code).toBe('STALE_MATCH');

    // Confirmed and retried with the same key (lost response): applied exactly once.
    const key = newKey();
    const body = { type: 'RecordScore', matchId: sf1.id, scoreA: 6, scoreB: 15, expectedRevision: sf1.revision, confirmImpact: true };
    const first = await ok(id, body, key);
    const again = await ok(id, body, key);
    expect(again.replayed).toBe(true);
    expect(again.version).toBe(first.version);
    expect(first.version).toBe(version + 1);
    // Corrected + 2 discarded (Bronze and Grand Final), in one transaction.
    expect(await count('SELECT count(*) n FROM result_audit WHERE tournament_id = ?', id)).toBe(audits + 3);
    expect(await count("SELECT count(*) n FROM result_audit WHERE tournament_id = ? AND action = 'voided'", id)).toBe(2);
    state = (await getState(id)).state;
    expect(state.stage).toBe('finals');
    expect(slot(state, 'C-GF')).toMatchObject({ status: 'scheduled', teamAId: sf1.teamBId });
    expect(await loadState(db(), id)).toEqual(state);
  });

  it('knockout walkovers, Plate regeneration and the Grand Final pause persist and reload exactly', async () => {
    const id = await createTournament();
    const confirmed = await toFinals(id);
    const cands = confirmed.view.finals.plate.candidates as { teamId: string }[];
    const entries = (n: number) => Object.fromEntries(cands.map((c, i) => [c.teamId, i < n ? 'entered' : 'social']));
    await ok(id, { type: 'GeneratePlate', entries: entries(5) });
    await ok(id, { type: 'GeneratePlate', entries: entries(7) });
    let { state } = await getState(id);
    expect(state.plateGeneration).toBe(2);
    expect(state.matches.filter((m) => m.competition === 'plate' && m.status !== 'void')).toHaveLength(6);

    const sf1 = slot(state, 'C-SF1');
    await ok(id, { type: 'WithdrawTeam', teamId: sf1.teamBId!, reason: 'Injury' });
    state = (await getState(id)).state;
    expect(slot(state, 'C-SF1')).toMatchObject({ status: 'completed', resultType: 'forfeit', scoreA: 11, scoreB: 0 });
    expect(state.teams.find((t) => t.id === sf1.teamBId)!.withdrawnInFinals).toBe(true);

    await ok(id, { type: 'SetCourtStatus', court: 7, status: 'social' });
    await ok(id, { type: 'StartMatch', matchId: slot(state, 'C-SF2').id });
    await play(id, slot(state, 'C-SF2').id);
    state = (await getState(id)).state;
    // Bronze is a walkover too (the withdrawn team cannot play); the Grand Final can start.
    expect(slot(state, 'C-BR').resultType).toBe('forfeit');
    await ok(id, { type: 'StartMatch', matchId: slot(state, 'C-GF').id, pauseSocial: true });
    state = (await getState(id)).state;
    expect(state.stage).toBe('grand_final');
    expect(state.courts.find((c) => c.number === 7)!.manualStatus).toBe('unavailable');
    const blocked = await command(id, { type: 'StartReadyPlateMatches' });
    expect(blocked.body.error.code).toBe('GRAND_FINAL_IN_PROGRESS');
    await play(id, slot(state, 'C-GF').id);
    state = (await getState(id)).state;
    expect(state.stage).toBe('finals');
    expect(state.courts.find((c) => c.number === 7)!.manualStatus).toBe('social');
    expect(await loadState(db(), id)).toEqual(state);
  });

  it('rejects malformed finals commands at the boundary', async () => {
    const id = await createTournament();
    await toFinals(id);
    expect((await command(id, { type: 'GeneratePlate', entries: { x: 'maybe' } })).status).toBe(422);
    expect((await command(id, { type: 'GeneratePlate', entries: [] })).status).toBe(422);
    expect((await command(id, { type: 'GeneratePlate', entries: {}, tiebreaks: [{ groupKey: 'plate|x' }] })).status).toBe(422);
    expect((await command(id, { type: 'StartSemiFinals', extra: true })).status).toBe(422);
    const notEligible = await command(id, { type: 'GeneratePlate', entries: { nobody: 'entered' } });
    expect(notEligible.status).toBe(422);
  });

  it('the server refuses an 11-point championship score and accepts first to 15, leaving pool and Plate at first to 11', async () => {
    const id = await createTournament();
    await toFinals(id);
    await ok(id, { type: 'SkipPlate' });
    await ok(id, { type: 'StartSemiFinals' });
    let { state } = await getState(id);
    const sf1 = slot(state, 'C-SF1');
    const before = state.version;
    for (const [a, b] of [[11, 6], [16, 14], [15, 15]]) {
      const r = await command(id, { type: 'RecordScore', matchId: sf1.id, scoreA: a, scoreB: b, expectedRevision: sf1.revision });
      expect(r.status, `${a}-${b}`).toBe(422);
      expect(r.body.error.code).toBe('INVALID_SCORE');
    }
    expect((await getState(id)).state.version).toBe(before);
    await play(id, sf1.id, 15, 14);
    state = (await getState(id)).state;
    expect(slot(state, 'C-SF1')).toMatchObject({ status: 'completed', scoreA: 15, scoreB: 14 });
    expect(await loadState(db(), id)).toEqual(state);
    const pool = state.matches.find((m) => m.competition === 'pool' && m.resultType === 'played')!;
    const r = await command(id, { type: 'RecordScore', matchId: pool.id, scoreA: 15, scoreB: 3, expectedRevision: pool.revision, confirmImpact: true });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('INVALID_SCORE');
  });
});
