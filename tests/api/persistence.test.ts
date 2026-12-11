import { describe, expect, it } from 'vitest';
import { buildPersistBatch, loadState } from '../../src/server/repo';
import { apply, computePoolStandings, seededRandomInt } from '../../src/engine';
import { call, command, count, createTournament, getState, newKey, ok, testEnv, toPoolPlay } from './helpers';

const db = () => testEnv.DB;

async function firstRoundMatch(id: string) {
  await ok(id, { type: 'StartNextRound' });
  const { state } = await getState(id);
  return state.matches.find((m) => m.status === 'in_progress')!;
}

describe('tournament creation and archiving', () => {
  it('allows one active live and one active demo tournament', async () => {
    await createTournament('live');
    await createTournament('demo');
    const dup = await call('POST', '/api/admin/tournaments', { kind: 'live' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('ACTIVE_EXISTS');
  });

  it('archives instead of deleting, then allows a fresh tournament', async () => {
    const id = await createTournament();
    await ok(id, { type: 'CreateTeam', player1: 'Ava', player2: 'Ben' });
    const bad = await command(id, { type: 'ArchiveTournament', confirmName: 'nope' });
    expect(bad.body.error.code).toBe('CONFIRMATION_MISMATCH');
    await ok(id, { type: 'ArchiveTournament', confirmName: 'The Wildcard Cup' });
    const old = await getState(id);
    expect(old.state.archivedAt).not.toBeNull();
    expect(old.state.teams).toHaveLength(1); // data retained
    const id2 = await createTournament();
    expect(id2).not.toBe(id);
  });
});

describe('result persistence and idempotency', () => {
  it('persists a result and survives a "refresh" (fresh read from the database)', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    const saved = await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 7, expectedRevision: 0 });
    expect(saved.replayed).toBe(false);
    const fresh = await loadState(db(), id);
    expect(fresh).toEqual(saved.state);
    expect(fresh!.matches.find((x) => x.id === m.id)).toMatchObject({ status: 'completed', scoreA: 11, scoreB: 7, revision: 1, winnerTeamId: m.teamAId });
    expect(await count('SELECT count(*) n FROM result_audit WHERE match_id = ?', m.id)).toBe(1);
  });

  it('save → connection lost → retry with the same key: applied exactly once, outcome recovered', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    const key = newKey();
    const body = { type: 'RecordScore', matchId: m.id, scoreA: 9, scoreB: 11, expectedRevision: 0 };

    // The phone sends the save, the server commits, but the response never arrives.
    void (await command(id, body, key));
    const versionAfterFirst = (await getState(id)).state.version;

    // The phone reconnects and retries the identical submission (same idempotency key).
    const retry = await command(id, body, key);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.outcome).toMatchObject({ matchId: m.id, winnerTeamId: m.teamBId, revision: 1 });
    expect(retry.body.state.version).toBe(versionAfterFirst);
    expect(await count('SELECT count(*) n FROM result_audit WHERE match_id = ?', m.id)).toBe(1);
    expect(await count('SELECT count(*) n FROM mutations WHERE idempotency_key = ?', key)).toBe(1);
  });

  it('save never reached the server → retry applies it once', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    const key = newKey();
    // (No first request reached the server.)
    const retry = await command(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3, expectedRevision: 0 }, key);
    expect(retry.body.replayed).toBe(false);
    expect(await count('SELECT count(*) n FROM result_audit WHERE match_id = ?', m.id)).toBe(1);
  });

  it('a fresh submission of an already-saved identical score is a harmless no-op', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3, expectedRevision: 0 });
    const v = (await getState(id)).state.version;
    const again = await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3, expectedRevision: 0 });
    expect(again.outcome).toMatchObject({ alreadyRecorded: true, unchanged: true });
    expect((await getState(id)).state.version).toBe(v);
    expect(await count('SELECT count(*) n FROM result_audit WHERE match_id = ?', m.id)).toBe(1);
  });

  it('refuses to reuse a key for a different action', async () => {
    const id = await createTournament();
    const key = newKey();
    await ok(id, { type: 'CreateTeam', player1: 'Ava', player2: 'Ben' }, key);
    const r = await command(id, { type: 'UpdateSettings', name: 'Other' }, key);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('five simultaneous duplicates of one submission apply exactly once', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    const key = newKey();
    const body = { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 5, expectedRevision: 0 };
    const results = await Promise.all(Array.from({ length: 5 }, () => command(id, body, key)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => !r.body.replayed)).toHaveLength(1);
    expect(await count('SELECT count(*) n FROM result_audit WHERE match_id = ?', m.id)).toBe(1);
  });

  it('eight different scores submitted at the same moment all persist (concurrent updates)', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    await ok(id, { type: 'StartNextRound' });
    const before = await getState(id);
    const active = before.state.matches.filter((m) => m.status === 'in_progress');
    expect(active).toHaveLength(8);
    const results = await Promise.all(
      active.map((m, i) => command(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: i, expectedRevision: 0 })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    const after = await getState(id);
    expect(after.state.version).toBe(before.state.version + 8);
    expect(after.view.round).toMatchObject({ recorded: 8, canStartNextRound: true });
    expect(await count('SELECT count(*) n FROM result_audit WHERE tournament_id = ?', id)).toBe(8);
  });

  it('rejects a stale correction from an outdated screen', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 3, expectedRevision: 0 });
    // Another device corrects it.
    await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 4, expectedRevision: 1 });
    // The first phone, still showing revision 1, tries a different correction.
    const stale = await command(id, { type: 'RecordScore', matchId: m.id, scoreA: 8, scoreB: 11, expectedRevision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: 'STALE_MATCH', details: { revision: 2, scoreA: 11, scoreB: 4 } });
    const audit = await call('GET', `/api/admin/tournaments/${id}/audit`);
    expect(audit.body.audit.map((a: { action: string }) => a.action)).toEqual(['entered', 'corrected']);
  });

  it('rejects invalid scores and saves nothing', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    const m = await firstRoundMatch(id);
    const v = (await getState(id)).state.version;
    for (const [a, b] of [[11, 11], [12, 10], [-1, 11], [11.5, 3]]) {
      const r = await command(id, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b });
      expect(r.status).toBe(422);
      expect(r.body.error.code).toBe('INVALID_SCORE');
    }
    for (const scoreA of ['11', null, true]) {
      const r = await command(id, { type: 'RecordScore', matchId: m.id, scoreA, scoreB: 3 });
      expect(r.status).toBe(422);
    }
    expect((await getState(id)).state.version).toBe(v);
  });

  it('rejects malformed commands at the boundary', async () => {
    const id = await createTournament();
    const cases = [
      { idempotencyKey: 'short', command: { type: 'GeneratePools' } },
      { idempotencyKey: 'abcdefgh', command: { type: 'DropTables' } },
      { idempotencyKey: 'abcdefgh', command: { type: 'CreateTeam', player1: 'A' } },
      { idempotencyKey: 'abcdefgh', command: { type: 'CreateTeam', player1: 'A', player2: 'B', admin: true } },
      { idempotencyKey: 'abcdefgh', command: null },
    ];
    for (const body of cases) {
      const r = await call('POST', `/api/admin/tournaments/${id}/commands`, body);
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    const big = await call('POST', `/api/admin/tournaments/${id}/commands`, { idempotencyKey: 'abcdefgh', command: { type: 'CreateTeam', player1: 'x'.repeat(20000), player2: 'B' } });
    expect(big.status).toBe(413);
  });
});

describe('atomic batches and database constraints', () => {
  it('a version conflict aborts the entire batch — no partial writes', async () => {
    const id = await createTournament();
    const before = (await loadState(db(), id))!;
    const ctx = { now: new Date().toISOString(), newId: () => crypto.randomUUID(), randomInt: seededRandomInt(1) };
    const r = apply(before, { type: 'CreateTeam', player1: 'Ava', player2: 'Ben' }, ctx);
    // Someone else writes first.
    await ok(id, { type: 'UpdateSettings', name: 'Moved On' });
    const batch = buildPersistBatch(db(), {
      before, after: { ...r.state, version: before.version + 1 }, audit: r.audit, events: r.events,
      actor: 't', now: ctx.now, idempotencyKey: newKey(), commandType: 'CreateTeam', response: {},
    });
    await expect(db().batch(batch)).rejects.toThrow(/VERSION_CONFLICT/);
    expect(await count('SELECT count(*) n FROM teams WHERE tournament_id = ?', id)).toBe(0);
    expect(await count("SELECT count(*) n FROM event_log WHERE tournament_id = ? AND type = 'team_created'", id)).toBe(0);
  });

  it('enforces integrity rules even against direct writes', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    await ok(id, { type: 'StartNextRound' });
    const { state } = await getState(id);
    const [m1, m2] = state.matches.filter((m) => m.status === 'in_progress');
    const scheduled = state.matches.find((m) => m.status === 'scheduled')!;
    const t1 = state.teams[0]!;
    const run = (sql: string, ...b: unknown[]) => db().prepare(sql).bind(...b).run();

    // Duplicate player (case-insensitive key) in another team.
    await expect(run('INSERT INTO players (id, tournament_id, team_id, slot, display_name, name_key) VALUES (?, ?, ?, 1, ?, ?)', 'px', id, state.teams[1]!.id, 'X', t1.players[0].nameKey)).rejects.toThrow(/UNIQUE/);
    // Two active matches on one court.
    await expect(run('UPDATE matches SET court = ? WHERE id = ?', m1!.court, m2!.id)).rejects.toThrow(/UNIQUE/);
    // A team in two active matches.
    const busy = state.matches.find((m) => m.status === 'scheduled' && (m.teamAId === m1!.teamAId || m.teamBId === m1!.teamAId))!;
    await expect(run("UPDATE matches SET status = 'in_progress', court = NULL WHERE id = ?", busy.id)).rejects.toThrow(/TEAM_BUSY/);
    // Tied, negative, decimal, or inconsistent results.
    const complete = (a: number, b: number, w: string) =>
      run("UPDATE matches SET status = 'completed', score_a = ?, score_b = ?, winner_team_id = ?, result_type = 'played' WHERE id = ?", a, b, w, m1!.id);
    await expect(complete(11, 11, m1!.teamAId!)).rejects.toThrow(/CHECK/);
    await expect(complete(11, -1, m1!.teamAId!)).rejects.toThrow(/CHECK/);
    await expect(complete(11, 7.5, m1!.teamAId!)).rejects.toThrow(/CHECK/);
    await expect(complete(11, 7, m1!.teamBId!)).rejects.toThrow(/CHECK/); // wrong winner
    await expect(complete(16, 14, m1!.teamAId!)).rejects.toThrow(/CHECK/);
    // Duplicate pool fixture in reverse order.
    await expect(
      run("INSERT INTO matches (id, tournament_id, competition, slot, pool, round, team_a_id, team_b_id, status, updated_at) VALUES ('dup', ?, 'pool', 'dup', ?, 1, ?, ?, 'scheduled', 'x')", id, scheduled.pool, scheduled.teamBId, scheduled.teamAId),
    ).rejects.toThrow(/UNIQUE/);
    // Score history is append-only.
    await ok(id, { type: 'RecordScore', matchId: m1!.id, scoreA: 11, scoreB: 2 });
    await expect(run('UPDATE result_audit SET new_a = 0 WHERE tournament_id = ?', id)).rejects.toThrow(/APPEND_ONLY/);
    await expect(run('DELETE FROM result_audit WHERE tournament_id = ?', id)).rejects.toThrow(/APPEND_ONLY/);
  });
});

describe('full pool phase through the API and database', () => {
  it('registration → 7 rounds → tie resolution → confirmed standings, with a correction and a withdrawal', async () => {
    const id = await createTournament();
    await toPoolPlay(id);
    let s = await getState(id);
    expect(s.state.matches).toHaveLength(56);
    expect(await count('SELECT count(*) n FROM matches WHERE tournament_id = ?', id)).toBe(56);

    const rnd = seededRandomInt(42);
    for (let round = 1; round <= 7; round++) {
      await ok(id, { type: 'StartNextRound' });
      if (round === 4) {
        const team = (await getState(id)).state.teams[5]!.id;
        const w = await ok(id, { type: 'WithdrawTeam', teamId: team, reason: 'Injury' });
        expect((w.outcome.forfeited as string[]).length).toBeGreaterThan(0);
      }
      s = await getState(id);
      for (const m of s.state.matches.filter((x) => x.status === 'in_progress')) {
        const lo = rnd(10);
        const [a, b] = rnd(2) ? [11, lo] : [lo, 11];
        await ok(id, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b, expectedRevision: 0 });
      }
      if (round === 2) {
        const done = (await getState(id)).state.matches.find((x) => x.status === 'completed')!;
        const [a, b] = done.scoreA! > done.scoreB! ? [4, 11] : [11, 4];
        await ok(id, { type: 'RecordScore', matchId: done.id, scoreA: a, scoreB: b, expectedRevision: done.revision, reason: 'Entered backwards' });
      }
    }
    s = await getState(id);
    expect(s.state.stage).toBe('standings_review');
    expect(s.view.progress).toEqual({ poolMatchesCompleted: 56, poolMatchesTotal: 56 });

    for (const pool of ['A', 'B'] as const) {
      for (const g of computePoolStandings(s.state, pool).unresolvedTies) {
        await ok(id, { type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds });
      }
    }
    const confirmed = await ok(id, { type: 'ConfirmStandings' });
    expect(confirmed.view.standingsConfirmed).toBe(true);

    // Everything the dashboard shows is reproducible from the database alone.
    const fresh = await loadState(db(), id);
    expect(fresh).toEqual(confirmed.state);
    expect(await count("SELECT count(*) n FROM result_audit WHERE tournament_id = ? AND action = 'corrected'", id)).toBe(1);
    expect(await count("SELECT count(*) n FROM result_audit WHERE tournament_id = ? AND action = 'forfeited'", id)).toBeGreaterThan(0);
    expect(await count("SELECT count(*) n FROM event_log WHERE tournament_id = ? AND type = 'round_started'", id)).toBe(7);
  });
});

describe('demo isolation and public snapshot', () => {
  it('never exposes demo data and serves 304 when nothing changed', async () => {
    const demo = await createTournament('demo');
    await ok(demo, { type: 'CreateTeam', player1: 'Demo', player2: 'Only' });
    const none = await call('GET', '/api/public/snapshot', undefined, { auth: null });
    expect(none.status).toBe(404);

    const live = await createTournament('live');
    await ok(live, { type: 'CreateTeam', player1: 'Real', player2: 'Player' });
    const snap = await call('GET', '/api/public/snapshot', undefined, { auth: null });
    expect(snap.status).toBe(200);
    expect(JSON.stringify(snap.body)).not.toContain('Demo');
    expect(snap.body.snapshot.teams.map((t: { label: string }) => t.label)).toEqual(['Real & Player']);
    // Organiser-only data is not exposed.
    expect(JSON.stringify(snap.body)).not.toMatch(/nameKey|standingsConfirmedHash|actor|organiser@/);

    const etag = snap.headers.get('ETag')!;
    const same = await call('GET', '/api/public/snapshot', undefined, { auth: null, headers: { 'If-None-Match': etag } });
    expect(same.status).toBe(304);
    await ok(live, { type: 'CreateTeam', player1: 'Second', player2: 'Team' });
    const changed = await call('GET', '/api/public/snapshot', undefined, { auth: null, headers: { 'If-None-Match': etag } });
    expect(changed.status).toBe(200);

    // Demo activity does not change the live tournament's version or snapshot.
    const v = (await getState(live)).state.version;
    await ok(demo, { type: 'CreateTeam', player1: 'Another', player2: 'Pair' });
    expect((await getState(live)).state.version).toBe(v);

    // The organiser can hide the public page without affecting administration.
    await ok(live, { type: 'UpdateSettings', publicVisible: false });
    expect((await call('GET', '/api/public/snapshot', undefined, { auth: null })).status).toBe(404);
    await ok(live, { type: 'CreateTeam', player1: 'Still', player2: 'Works' });
  });

  it('commands against a demo tournament cannot touch the live one', async () => {
    const live = await createTournament('live');
    const demo = await createTournament('demo');
    await ok(live, { type: 'CreateTeam', player1: 'Ava', player2: 'Ben' });
    const liveTeam = (await getState(live)).state.teams[0]!.id;
    // Same player names are allowed in a separate tournament.
    await ok(demo, { type: 'CreateTeam', player1: 'Ava', player2: 'Ben' });
    // A live team id sent to the demo tournament is simply not found.
    const r = await command(demo, { type: 'DeleteTeam', teamId: liveTeam });
    expect(r.status).toBe(404);
    expect((await getState(live)).state.teams).toHaveLength(1);
  });
});
