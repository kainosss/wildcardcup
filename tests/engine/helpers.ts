import {
  apply,
  buildView,
  computePoolStandings,
  currentPlateMatches,
  matchScoreRule,
  newTournament,
  ruleTarget,
  seededRandomInt,
  type Command,
  type EngineContext,
  type TournamentState,
} from '../../src/engine';

export function testCtx(seed = 1): EngineContext {
  let n = 0;
  let t = Date.parse('2026-12-12T09:00:00Z');
  const randomInt = seededRandomInt(seed);
  return {
    get now() {
      t += 1000;
      return new Date(t).toISOString();
    },
    newId: () => `id${String(++n).padStart(4, '0')}`,
    randomInt,
  };
}

export const PLAYER_NAMES = [
  'Ava', 'Ben', 'Cleo', 'Dan', 'Eve', 'Finn', 'Gia', 'Hugo', 'Isla', 'Jack', 'Kai', 'Lena', 'Max', 'Nina', 'Owen', 'Pia',
  'Quinn', 'Rosa', 'Sam', 'Tess', 'Umar', 'Vera', 'Will', 'Xena', 'Yuri', 'Zoe', 'Amir', 'Bea', 'Cole', 'Dina', 'Eli', 'Faye',
];

export class Harness {
  state: TournamentState;
  constructor(readonly ctx: EngineContext = testCtx()) {
    this.state = newTournament(ctx, 'live');
  }
  run(command: Command) {
    const r = apply(this.state, command, this.ctx);
    this.state = r.state;
    return r;
  }
  registerAll(count = 16) {
    for (let i = 0; i < count; i++) {
      this.run({ type: 'CreateTeam', player1: PLAYER_NAMES[i * 2]!, player2: PLAYER_NAMES[i * 2 + 1]! });
    }
    return this;
  }
  toPoolPlay() {
    this.registerAll();
    this.run({ type: 'GeneratePools' });
    this.run({ type: 'ConfirmPools' });
    return this;
  }
  roundMatches(round = this.state.currentRound ?? 1) {
    return this.state.matches.filter((m) => m.competition === 'pool' && m.round === round);
  }
  /** Records a result for every in-progress match in the current round. */
  playRound(score: (i: number) => [number, number] = (i) => (i % 2 ? [11, 4 + (i % 7)] : [6 + (i % 5), 11])) {
    this.roundMatches()
      .filter((m) => m.status === 'in_progress')
      .forEach((m, i) => {
        const [a, b] = score(i);
        this.run({ type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b });
      });
  }
  playAllPools(score?: (i: number) => [number, number]) {
    while (this.state.stage === 'pool_play') {
      this.run({ type: 'StartNextRound' });
      this.playRound(score);
    }
    return this;
  }
  /** Pool play with every tie resolved, standings confirmed: the championship is generated. */
  toFinals(score?: (i: number) => [number, number]) {
    this.toPoolPlay().playAllPools(score);
    this.resolvePoolTies();
    this.run({ type: 'ConfirmStandings' });
    return this;
  }
  resolvePoolTies() {
    for (const pool of ['A', 'B'] as const) {
      for (const g of computePoolStandings(this.state, pool).unresolvedTies) {
        this.run({ type: 'ResolveTie', groupKey: g.groupKey, orderedTeamIds: g.teamIds.slice() });
      }
    }
  }
  match(slot: string) {
    const m = this.state.matches.find((x) => x.slot === slot && x.status !== 'void');
    if (!m) throw new Error(`no match ${slot}`);
    return m;
  }
  byId(id: string) {
    return this.state.matches.find((x) => x.id === id)!;
  }
  /** Starts (if needed) and scores a match; side A wins unless aWins is false. */
  play(id: string, aWins = true, loser = 7, extra: Partial<{ confirmImpact: boolean; override: boolean }> = {}) {
    if (this.byId(id).status === 'scheduled') this.run({ type: 'StartMatch', matchId: id, override: extra.override });
    // Championship matches are first to 15; pool and Plate matches first to 11.
    const w = ruleTarget(matchScoreRule(this.state, this.byId(id)));
    return this.run({ type: 'RecordScore', matchId: id, scoreA: aWins ? w : loser, scoreB: aWins ? loser : w, confirmImpact: extra.confirmImpact });
  }
  /** Generates the Plate with the first n eligible teams (seeding order) entered. */
  plate(n: number) {
    const cands = buildView(this.state).finals!.plate.candidates;
    const entries = Object.fromEntries(cands.map((c, i) => [c.teamId, i < n ? 'entered' : 'social'] as const));
    return this.run({ type: 'GeneratePlate', entries });
  }
  plateMatches() {
    return currentPlateMatches(this.state);
  }
  team(number: number) {
    return this.state.teams.find((t) => t.number === number)!;
  }
}

export function expectError(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (e) {
    if ((e as { code?: string }).code === code) return e as Error & { code: string; details?: Record<string, unknown> };
    throw new Error(`Expected ${code}, got ${(e as { code?: string }).code ?? e}`);
  }
  throw new Error(`Expected ${code}, but no error was thrown`);
}
