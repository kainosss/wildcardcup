import { expect, test as base, type APIRequestContext, type Page } from '@playwright/test';

/** Every browser test fails if the page throws (a crashed React tree renders blank). */
export const test = base.extend<{ crashGuard: void }>({
  crashGuard: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.stack ?? e.message));
      await use();
      expect(errors, 'uncaught page errors').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };
import type { Command, Match, TournamentState, TournamentView } from '../../src/engine';

export const NAMES = 'Ava Ben Cal Dee Eli Fay Gus Hal Ivy Jon Kit Lea Max Nia Oli Pam Quin Rex Sue Tom Uma Vic Wes Xan Yas Zed Abe Bea Cy Di Ed Flo'.split(' ');
/** Team n (1-based) is NAMES[2n-2] & NAMES[2n-1]. */
export const teamPlayers = (n: number) => `${NAMES[2 * n - 2]} & ${NAMES[2 * n - 1]}`;

let seq = 0;
const key = () => `e2e-${Date.now().toString(36)}-${(++seq).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export interface Loaded {
  state: TournamentState;
  view: TournamentView;
}

async function json<T>(res: Awaited<ReturnType<APIRequestContext['get']>>): Promise<T> {
  const body = await res.json();
  if (!res.ok()) throw new Error(`${res.status()} ${JSON.stringify(body)}`);
  return body as T;
}

/** Archive every active tournament so the test starts from the setup screen. */
export async function reset(request: APIRequestContext) {
  const { tournaments } = await json<{ tournaments: { id: string; archivedAt: string | null }[] }>(await request.get('/api/admin/tournaments'));
  for (const t of tournaments.filter((x) => !x.archivedAt)) {
    const { state } = await load(request, t.id);
    await cmd(request, t.id, { type: 'ArchiveTournament', confirmName: state.name });
  }
}

export const load = async (request: APIRequestContext, id: string) => json<Loaded>(await request.get(`/api/admin/tournaments/${id}`));

export async function cmd(request: APIRequestContext, id: string, command: Command) {
  return json<Loaded & { outcome: Record<string, unknown> }>(
    await request.post(`/api/admin/tournaments/${id}/commands`, { data: { idempotencyKey: key(), command } }),
  );
}

export async function create(request: APIRequestContext, teams = 0): Promise<string> {
  await reset(request);
  const { state } = await json<Loaded>(await request.post('/api/admin/tournaments', { data: { kind: 'live' } }));
  for (let n = 1; n <= teams; n++) await cmd(request, state.id, { type: 'CreateTeam', player1: NAMES[2 * n - 2]!, player2: NAMES[2 * n - 1]! });
  return state.id;
}

export async function toPoolPlay(request: APIRequestContext, opts: { scoring?: 'first_to_11' | 'win_by_2' } = {}) {
  const id = await create(request, 16);
  if (opts.scoring) await cmd(request, id, { type: 'UpdateSettings', scoringMode: opts.scoring });
  await cmd(request, id, { type: 'GeneratePools' });
  await cmd(request, id, { type: 'ConfirmPools' });
  return id;
}

type ScoreFn = (m: Match, s: TournamentState) => [number, number];

/** Lower team number wins 11–(a+b)%10: distinct win totals, so no ties. */
export const byNumber: ScoreFn = (m, s) => {
  const num = (id: string | null) => s.teams.find((t) => t.id === id)!.number;
  const lo = (num(m.teamAId) + num(m.teamBId)) % 10;
  return num(m.teamAId) < num(m.teamBId) ? [11, lo] : [lo, 11];
};

/** Play `rounds` rounds through the API. */
export async function playRounds(request: APIRequestContext, id: string, rounds: number, score: ScoreFn = byNumber) {
  for (let r = 0; r < rounds; r++) {
    let { state } = await cmd(request, id, { type: 'StartNextRound' });
    for (const m of state.matches.filter((x) => x.round === state.currentRound && x.status === 'in_progress')) {
      const [a, b] = score(m, state);
      ({ state } = await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b }));
    }
  }
}

/** Fails the test if the page scrolls sideways. */
export async function expectNoHorizontalOverflow(page: Page) {
  const [scroll, inner] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(scroll, 'page must not scroll sideways').toBeLessThanOrEqual(inner);
}

/** Full pool phase through the API (no ties with `byNumber`), standings confirmed: the finals are set. */
export async function toFinals(request: APIRequestContext) {
  const id = await toPoolPlay(request);
  await playRounds(request, id, 7);
  return (await cmd(request, id, { type: 'ConfirmStandings' })) && id;
}

/** Enter every eliminated team in the Plate (or the first n by seeding). */
export async function enterPlate(request: APIRequestContext, id: string, n = 12) {
  const { view } = await load(request, id);
  const entries = Object.fromEntries(view.finals!.plate.candidates.map((c, i) => [c.teamId, i < n ? 'entered' : 'social'] as const));
  try {
    return await cmd(request, id, { type: 'GeneratePlate', entries });
  } catch (e) {
    // Entrants level on every measure: accept the listed order, as the organiser would by coin toss.
    const m = /PLATE_SEED_TIES.*?(\{.*\})$/.exec(String((e as Error).message));
    if (!m) throw e;
    const ties = (JSON.parse(String((e as Error).message).slice(String((e as Error).message).indexOf('{'))).error.details.ties) as { groupKey: string; teamIds: string[] }[];
    return cmd(request, id, { type: 'GeneratePlate', entries, tiebreaks: ties.map((t) => ({ groupKey: t.groupKey, orderedTeamIds: t.teamIds })) });
  }
}
