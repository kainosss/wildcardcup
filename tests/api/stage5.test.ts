// Stage 5: no sign-in, no public feed, practice mode isolation, backup / CSV / restore.
import { describe, expect, it } from 'vitest';
import { championshipComplete, plateComplete, standingsConfirmed, type TournamentState } from '../../src/engine';
import { loadState } from '../../src/server/repo';
import { call, command, count, createTournament, getState, newKey, ok, testEnv } from './helpers';

const demo = (id: string, action: string, key = newKey()) => call('POST', `/api/admin/tournaments/${id}/demo`, { idempotencyKey: key, action });

async function demoOk(id: string, action: string) {
  const r = await demo(id, action);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as { state: TournamentState; outcome: { steps: number; stoppedBy: unknown } };
}

/** A complete practice tournament (pools, championship and a full Plate), 71 fixtures. */
async function fullPractice() {
  const id = await createTournament('demo');
  await demoOk(id, 'teams');
  await demoOk(id, 'pools');
  await demoOk(id, 'all-pools');
  await demoOk(id, 'championship');
  const r = await demoOk(id, 'plate');
  return { id, state: r.state };
}

describe('no sign-in and no public pages', () => {
  it('opens the organiser API without any credentials', async () => {
    const r = await call('GET', '/api/admin/tournaments');
    expect(r.status).toBe(200);
    expect(r.headers.get('X-Robots-Tag')).toContain('noindex');
  });

  it('has no public feed, session or login routes', async () => {
    for (const path of ['/api/public/snapshot', '/api/admin/session', '/api/login']) {
      expect((await call('GET', path)).status).toBe(404);
    }
  });

  it('still refuses cross-site writes and non-JSON bodies', async () => {
    const id = await createTournament('live');
    const cross = await call('POST', `/api/admin/tournaments/${id}/commands`, { idempotencyKey: newKey(), command: { type: 'CreateTeam', player1: 'A', player2: 'B' } }, { headers: { Origin: 'https://evil.example' } });
    expect(cross.status).toBe(403);
    const form = await call('POST', `/api/admin/tournaments/${id}/commands`, undefined, { headers: { 'Content-Type': 'text/plain' } });
    expect(form.status).toBe(415);
    expect((await getState(id)).state.teams).toHaveLength(0);
  });

  it('a new real tournament starts empty', async () => {
    const id = await createTournament('live');
    const { state } = await getState(id);
    expect(state.kind).toBe('live');
    expect(state.teams).toHaveLength(0);
    expect(state.matches).toHaveLength(0);
    expect(state.stage).toBe('registration');
  });
});

describe('practice mode', () => {
  it('runs a whole practice tournament: 16 teams, 56 pool matches, championship and a 12-team Plate (71 fixtures)', async () => {
    const id = await createTournament('demo');
    const teams = await demoOk(id, 'teams');
    expect(teams.state.teams).toHaveLength(16);
    expect(teams.state.teams.every((t) => t.players.every((p) => p.displayName.length > 3))).toBe(true);

    const pools = await demoOk(id, 'pools');
    expect(pools.state.stage).toBe('pool_play');
    expect(pools.state.matches).toHaveLength(56);

    const r1 = await demoOk(id, 'round');
    expect(r1.state.matches.filter((m) => m.status === 'completed')).toHaveLength(8);
    // Partly-entered round: the simulation finishes it without starting the next one.
    const r2start = await ok(id, { type: 'StartNextRound' });
    const first = r2start.state.matches.find((m: { status: string }) => m.status === 'in_progress');
    await ok(id, { type: 'RecordScore', matchId: first.id, scoreA: 11, scoreB: 4 });
    const r2 = await demoOk(id, 'round');
    expect(r2.state.currentRound).toBe(2);
    expect(r2.state.matches.filter((m) => m.status === 'completed')).toHaveLength(16);

    const all = await demoOk(id, 'all-pools');
    expect(all.state.stage).toBe('standings_review');
    expect(all.state.matches.filter((m) => m.status === 'completed')).toHaveLength(56);

    const champ = await demoOk(id, 'championship');
    expect(championshipComplete(champ.state)).toBe(true);
    expect(champ.state.stage).toBe('finals'); // the Plate is still to decide

    const plate = await demoOk(id, 'plate');
    expect(plateComplete(plate.state)).toBe(true);
    expect(plate.state.stage).toBe('completed');
    const played = plate.state.matches.filter((m) => m.status === 'completed');
    expect(played).toHaveLength(71);
    expect(await count("SELECT count(*) n FROM result_audit WHERE tournament_id = ? AND action = 'entered'", id)).toBe(71);
    // Reloads identically from the database.
    expect(await loadState(testEnv.DB, id)).toEqual(plate.state);
  });

  it('can test the championship straight from pool play (it finishes the pools first)', async () => {
    const id = await createTournament('demo');
    await demoOk(id, 'teams');
    await demoOk(id, 'pools');
    const r = await demoOk(id, 'championship');
    expect(championshipComplete(r.state)).toBe(true);
    expect(r.state.matches.filter((m) => m.competition === 'championship' && m.status === 'completed')).toHaveLength(4);
  });

  it('refuses every practice tool on the real tournament and leaves it untouched', async () => {
    const live = await createTournament('live');
    await ok(live, { type: 'CreateTeam', player1: 'Real', player2: 'Player' });
    const before = await getState(live);
    for (const action of ['teams', 'pools', 'round', 'all-pools', 'championship', 'plate']) {
      const r = await demo(live, action);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('DEMO_ONLY');
    }
    expect((await getState(live)).state).toEqual(before.state);
    expect(await count('SELECT count(*) n FROM mutations WHERE tournament_id = ? AND command_type LIKE ?', live, 'Demo:%')).toBe(0);
  });

  it('practice activity never changes the real tournament', async () => {
    const live = await createTournament('live');
    await ok(live, { type: 'CreateTeam', player1: 'Real', player2: 'Player' });
    const before = await getState(live);
    await fullPractice();
    expect((await getState(live)).state).toEqual(before.state);
  });

  it('a repeated practice request (same key) applies once', async () => {
    const id = await createTournament('demo');
    const key = newKey();
    const a = await demo(id, 'teams', key);
    const b = await demo(id, 'teams', key);
    expect(a.status).toBe(200);
    expect(b.body.replayed).toBe(true);
    expect((await getState(id)).state.teams).toHaveLength(16);
  });

  it('reset archives the practice data (nothing deleted) and starts a fresh practice tournament', async () => {
    const live = await createTournament('live');
    const id = await createTournament('demo');
    await demoOk(id, 'teams');
    const r = await call('POST', '/api/admin/demo/reset', { idempotencyKey: newKey() });
    expect(r.status).toBe(201);
    expect(r.body.state.kind).toBe('demo');
    expect(r.body.state.teams).toHaveLength(0);
    expect(r.body.state.id).not.toBe(id);
    const old = await loadState(testEnv.DB, id);
    expect(old!.archivedAt).not.toBeNull();
    expect(old!.teams).toHaveLength(16);
    // The real tournament is still the open one.
    const list = (await call('GET', '/api/admin/tournaments')).body.tournaments as { id: string; archivedAt: string | null }[];
    expect(list.find((t) => t.id === live)!.archivedAt).toBeNull();
  });

  it('rejects unknown practice actions', async () => {
    const id = await createTournament('demo');
    expect((await demo(id, 'delete-everything')).status).toBe(422);
  });
});

describe('backup, CSV and restore', () => {
  it('exports a complete JSON backup and a CSV of results at any point', async () => {
    const id = await createTournament('demo');
    // Before anything has happened.
    const empty = await call('GET', `/api/admin/tournaments/${id}/export.json`);
    expect(empty.status).toBe(200);
    expect(empty.headers.get('Content-Disposition')).toMatch(/attachment; filename=".*-backup\.json"/);
    await demoOk(id, 'teams');
    await demoOk(id, 'pools');
    await demoOk(id, 'round');
    const mid = await call('GET', `/api/admin/tournaments/${id}/export.json`);
    expect(mid.body.format).toBe('wildcardcup-backup');
    expect(mid.body.tournament.matches).toHaveLength(56);
    expect(mid.body.audit).toHaveLength(8);
    expect(mid.body.events.length).toBeGreaterThan(0);

    const csv = await call('GET', `/api/admin/tournaments/${id}/export.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    const lines = csv.text.trim().split('\r\n');
    expect(lines[0]).toContain('"Competition","Match"');
    expect(lines.filter((l) => l.startsWith('"Pool A","Pool A · Round'))).toHaveLength(28);
    expect(lines.some((l) => l.startsWith('"Pool","Position"'))).toBe(true);
  });

  it('restores a finished tournament as a new copy, identical apart from identifiers', async () => {
    const { id, state } = await fullPractice();
    const backup = (await call('GET', `/api/admin/tournaments/${id}/export.json`)).body;

    // Refused while the original is still open: nothing is ever overwritten.
    const refused = await call('POST', '/api/admin/restore', { idempotencyKey: newKey(), backup });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('ACTIVE_EXISTS');

    await ok(id, { type: 'ArchiveTournament', confirmName: 'Practice Cup' });

    const key = newKey();
    const r = await call('POST', '/api/admin/restore', { idempotencyKey: key, backup });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const restored = r.body.state as TournamentState;
    expect(restored.id).not.toBe(id);
    expect(restored.archivedAt).toBeNull();

    // Same tournament, new identifiers.
    const shape = (s: TournamentState) => {
      const teamNo = new Map(s.teams.map((t) => [t.id, t.number]));
      return {
        stage: s.stage,
        plate: [s.plateStatus, s.plateGeneration],
        teams: s.teams.map((t) => [t.number, t.pool, t.poolSlot, t.players.map((p) => p.displayName)]),
        matches: s.matches.map((m) => [m.slot, m.status, m.court, teamNo.get(m.teamAId ?? ''), teamNo.get(m.teamBId ?? ''), m.scoreA, m.scoreB, teamNo.get(m.winnerTeamId ?? ''), m.resultType, m.revision]),
        courts: s.courts,
      };
    };
    expect(shape(restored)).toEqual(shape(state));
    expect(standingsConfirmed(restored)).toBe(standingsConfirmed(state));
    expect(r.body.view.finals.results.champion).not.toBeNull();
    expect(await count('SELECT count(*) n FROM result_audit WHERE tournament_id = ?', restored.id)).toBe(backup.audit.length);
    expect(await count("SELECT count(*) n FROM event_log WHERE tournament_id = ? AND type = 'restored_from_backup'", restored.id)).toBe(1);
    // The original is still there, archived.
    expect((await loadState(testEnv.DB, id))!.matches).toHaveLength(state.matches.length);

    // A repeated restore request does not create a second copy.
    const again = await call('POST', '/api/admin/restore', { idempotencyKey: key, backup });
    expect(again.body.replayed).toBe(true);
    expect(again.body.state.id).toBe(restored.id);

    // The restored tournament keeps working: corrections are accepted.
    const pool = restored.matches.find((m) => m.competition === 'pool' && m.status === 'completed')!;
    const fix = await command(restored.id, { type: 'RecordScore', matchId: pool.id, scoreA: pool.scoreA, scoreB: pool.scoreB, expectedRevision: pool.revision });
    expect(fix.status).toBe(200);
  });

  it('restores a tournament in the middle of a round (matches in progress, unsaved round state)', async () => {
    const id = await createTournament('demo');
    await demoOk(id, 'teams');
    await demoOk(id, 'pools');
    await ok(id, { type: 'StartNextRound' });
    const backup = (await call('GET', `/api/admin/tournaments/${id}/export.json`)).body;
    await ok(id, { type: 'ArchiveTournament', confirmName: 'Practice Cup' });
    const r = await call('POST', '/api/admin/restore', { idempotencyKey: newKey(), backup });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.state.matches.filter((m: { status: string }) => m.status === 'in_progress')).toHaveLength(8);
  });

  it('rejects a damaged or foreign file and writes nothing', async () => {
    const before = await count('SELECT count(*) n FROM tournaments');
    for (const backup of [null, { format: 'other' }, { format: 'wildcardcup-backup', formatVersion: 1, tournament: { kind: 'live' } }]) {
      const r = await call('POST', '/api/admin/restore', { idempotencyKey: newKey(), backup });
      expect(r.status).toBe(422);
    }
    // Structurally valid but inconsistent (two teams with the same number): the database refuses it whole.
    const id = await createTournament('demo');
    await demoOk(id, 'teams');
    const backup = (await call('GET', `/api/admin/tournaments/${id}/export.json`)).body;
    await ok(id, { type: 'ArchiveTournament', confirmName: 'Practice Cup' });
    backup.tournament.teams[1].number = backup.tournament.teams[0].number;
    const bad = await call('POST', '/api/admin/restore', { idempotencyKey: newKey(), backup });
    expect(bad.status).toBe(422);
    expect(await count('SELECT count(*) n FROM tournaments')).toBe(before + 1); // only the practice one made above
  });
});
