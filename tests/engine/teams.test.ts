import { describe, expect, it } from 'vitest';
import { buildView, nameKey } from '../../src/engine';
import { Harness, expectError } from './helpers';

describe('team registration', () => {
  it('registers exactly 16 teams with numbers 1–16 and reports progress', () => {
    const h = new Harness();
    h.registerAll(12);
    expect(buildView(h.state).registration).toEqual({ registered: 12, required: 16, complete: false });
    h.registerAll(0);
    for (let i = 12; i < 16; i++) h.run({ type: 'CreateTeam', player1: `P${i}a`, player2: `P${i}b` });
    expect(h.state.teams.map((t) => t.number)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(buildView(h.state).registration.complete).toBe(true);
    expectError(() => h.run({ type: 'CreateTeam', player1: 'Extra', player2: 'Person' }), 'TEAM_LIMIT');
  });

  it('cleans names and stores an optional team name', () => {
    const h = new Harness();
    const r = h.run({ type: 'CreateTeam', player1: '  Ava   Lee ', player2: 'Ben', teamName: '  ' });
    const t = h.state.teams.find((t) => t.id === r.outcome.teamId)!;
    expect(t.players[0].displayName).toBe('Ava Lee');
    expect(t.name).toBeNull();
    h.run({ type: 'UpdateTeam', teamId: t.id, teamName: 'Dink Dynasty' });
    expect(h.state.teams[0]!.name).toBe('Dink Dynasty');
  });

  it.each([
    ['Ava', 'ava'],
    ['José', 'jose'],
    ['Mary  Ann', ' mary ann '],
  ])('treats "%s" and "%s" as the same player across teams', (a, b) => {
    const h = new Harness();
    h.run({ type: 'CreateTeam', player1: a, player2: 'Partner' });
    expectError(() => h.run({ type: 'CreateTeam', player1: 'Someone', player2: b }), 'DUPLICATE_PLAYER');
    expect(nameKey(a)).toBe(nameKey(b));
  });

  it('rejects the same person twice in one team, and incomplete teams', () => {
    const h = new Harness();
    expectError(() => h.run({ type: 'CreateTeam', player1: 'Sam', player2: 'SAM' }), 'DUPLICATE_PLAYER');
    expectError(() => h.run({ type: 'CreateTeam', player1: 'Sam', player2: '   ' }), 'INVALID_INPUT');
    expectError(() => h.run({ type: 'CreateTeam', player1: '', player2: 'Kim' }), 'INVALID_INPUT');
    expectError(() => h.run({ type: 'CreateTeam', player1: 'x'.repeat(41), player2: 'Kim' }), 'INVALID_INPUT');
    expect(h.state.teams).toHaveLength(0);
  });

  it('prevents editing a player into a duplicate of another team', () => {
    const h = new Harness().registerAll(2);
    expectError(() => h.run({ type: 'UpdateTeam', teamId: h.team(2).id, player1: 'Ava' }), 'DUPLICATE_PLAYER');
    // Editing a team to keep its own names is fine.
    expect(h.run({ type: 'UpdateTeam', teamId: h.team(1).id, player1: 'Ava' }).changed).toBe(false);
  });

  it('reuses the lowest free team number after a deletion', () => {
    const h = new Harness().registerAll(5);
    h.run({ type: 'DeleteTeam', teamId: h.team(3).id });
    const r = h.run({ type: 'CreateTeam', player1: 'New', player2: 'Pair' });
    expect(r.outcome.number).toBe(3);
  });

  it('locks membership once pools are confirmed', () => {
    const h = new Harness().toPoolPlay();
    const t = h.team(1);
    expectError(() => h.run({ type: 'DeleteTeam', teamId: t.id }), 'MEMBERSHIP_LOCKED');
    expectError(() => h.run({ type: 'UpdateTeam', teamId: t.id, player1: 'Typo' }), 'MEMBERSHIP_LOCKED');
    expectError(() => h.run({ type: 'CreateTeam', player1: 'Late', player2: 'Comer' }), 'INVALID_STAGE');
    // Team name changes are harmless; a deliberate, confirmed spelling fix is allowed and logged.
    h.run({ type: 'UpdateTeam', teamId: t.id, teamName: 'Net Gains' });
    const r = h.run({ type: 'UpdateTeam', teamId: t.id, player1: 'Avah', confirmLockedEdit: true });
    expect(r.events[0]!.type).toBe('team_corrected_after_start');
  });

  it('deleting a team during the draw discards the draw', () => {
    const h = new Harness().registerAll();
    h.run({ type: 'GeneratePools' });
    h.run({ type: 'DeleteTeam', teamId: h.team(4).id });
    expect(h.state.stage).toBe('registration');
    expect(h.state.teams.every((t) => t.pool === null)).toBe(true);
  });
});
