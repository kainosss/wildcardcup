import { apply, newTournament, seededRandomInt, type Command, type EngineContext, type TournamentState } from '../../src/engine';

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
