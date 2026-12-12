import type { Match, TournamentState } from '../../src/engine';
import { expect, test, byNumber, cmd, load, playRounds, toPoolPlay } from './helpers';

/** Pool A slots 1–3 beat everyone else and each other in a cycle: an unbreakable three-way tie for 1st–3rd. */
function threeWayTie(m: Match, s: TournamentState): [number, number] {
  if (m.pool !== 'A') return byNumber(m, s);
  const slot = (id: string | null) => s.teams.find((t) => t.id === id)!.poolSlot!;
  const a = slot(m.teamAId);
  const b = slot(m.teamBId);
  const aWins = a <= 3 && b <= 3 ? (a % 3) + 1 === b : a < b;
  return aWins ? [11, 5] : [5, 11];
}

test('standings review: an unbreakable tie must be settled before standings can be confirmed', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await playRounds(request, id, 7, threeWayTie);
  expect((await load(request, id)).state.stage).toBe('standings_review'); // automatic after 56 results

  await page.goto('/');
  await expect(page.getByText('All 56 pool results are in')).toBeVisible();
  await page.getByRole('button', { name: 'Review final standings' }).click();
  await expect(page).toHaveURL(/\/admin\/pools$/);
  await expect(page.locator('.stage-chip')).toHaveText('Provisional');

  const tableA = page.getByTestId('standings-A');
  await expect(tableA.locator('tbody tr')).toHaveCount(8);
  await expect(tableA.locator('td.pos', { hasText: 'T1' })).toHaveCount(3);
  await expect(tableA.locator('tr.q')).toHaveCount(0); // nobody in a straddling tie qualifies yet
  await expect(page.getByRole('heading', { name: 'Tie to settle: places 1–3' })).toBeVisible();
  const confirm = page.getByRole('button', { name: 'Confirm final standings' });
  await expect(confirm).toBeDisabled();

  await page.getByRole('tab', { name: 'Pool B' }).click();
  await expect(page.getByTestId('standings-B').locator('tr.q')).toHaveCount(2);
  await page.getByRole('tab', { name: 'Pool A' }).click();

  // Settle it: move the third team to the top.
  await page.getByRole('button', { name: 'Set the order' }).click();
  const third = (await page.locator('.order-list li').nth(2).locator('.names').textContent())!;
  await page.getByRole('button', { name: `Move ${third} up` }).click();
  await page.getByRole('button', { name: `Move ${third} up` }).click();
  await page.getByRole('button', { name: 'Save order' }).click();
  await expect(page.getByRole('heading', { name: 'Tie settled: places 1–3' })).toBeVisible();
  await expect(tableA.locator('tbody tr').first()).toContainText(third);
  await expect(tableA.locator('tbody tr').first()).toContainText('Tie settled by you');
  await expect(tableA.locator('tr.q')).toHaveCount(2);

  await confirm.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.locator('li')).toHaveCount(4);
  await expect(dialog).toContainText(`A1 ${third}`);
  await dialog.getByRole('button', { name: 'Confirm standings' }).click();
  await expect(page.locator('.stage-chip')).toHaveText('Final');
  await expect(page.getByText('Final standings confirmed')).toBeVisible();

  // Confirming generates the championship: A1 opens Semi-final 1 on court 1.
  await page.getByRole('button', { name: 'See qualifiers' }).click();
  await page.getByRole('tab', { name: 'Championship' }).click();
  await expect(page.getByTestId('qualifiers')).toContainText(`A1 ${third}`);
  await expect(page.getByTestId('match-C-SF1')).toContainText(third);
});

test('withdrawing a team turns its remaining games into labelled 11–0 forfeits, and can be undone', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await playRounds(request, id, 2);
  await page.goto('/admin/teams');
  const row = page.getByTestId('team-5');
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.getByRole('button', { name: 'Withdraw team' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('remaining pool games will be recorded as 11–0 forfeits');
  await dialog.getByLabel('Reason (optional)').fill('injury');
  await dialog.getByRole('button', { name: 'Withdraw team' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'withdrawn' })).toContainText('5 games recorded as 11–0 forfeits');
  await expect(row).toContainText('Withdrawn');

  const { state } = await load(request, id);
  const team5 = state.teams.find((t) => t.number === 5)!;
  const forfeits = state.matches.filter((m) => m.resultType === 'forfeit');
  expect(forfeits).toHaveLength(5);
  expect(forfeits.every((m) => m.winnerTeamId !== team5.id && Math.max(m.scoreA!, m.scoreB!) === 11 && Math.min(m.scoreA!, m.scoreB!) === 0)).toBe(true);

  // Live labels the forfeit on its court.
  await page.getByRole('link', { name: 'Live' }).click();
  await page.getByRole('button', { name: 'Start Round 3' }).click();
  const forfeitCourt = forfeits.find((m) => m.round === 3)!.court;
  await expect(page.getByTestId(`court-${forfeitCourt}`)).toContainText('Forfeit');
  await expect(page.getByText('1/8')).toBeVisible();

  // Standings: the withdrawn team sits last and is marked.
  await page.getByRole('link', { name: 'Pools' }).click();
  await page.getByRole('tab', { name: `Pool ${team5.pool}` }).click();
  const last = page.getByTestId(`standings-${team5.pool}`).locator('tbody tr').last();
  await expect(last).toHaveClass(/withdrawn/);
  await expect(last).toContainText('Withdrawn');

  // Undo.
  await page.getByRole('link', { name: 'Teams' }).click();
  await row.getByRole('button', { name: 'Edit' }).click();
  await row.getByRole('button', { name: 'Undo withdrawal' }).click();
  await expect(row).not.toContainText('Withdrawn');
  expect((await load(request, id)).state.matches.filter((m) => m.resultType === 'forfeit')).toHaveLength(0);
});

test('court management: unavailable courts hold matches with a reason, and matches can be moved or started', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await cmd(request, id, { type: 'StartNextRound' });
  await page.goto('/admin/more');
  await page.getByRole('button', { name: /^Courts/ }).click();

  // A court with a match in progress can't be closed: the reason is shown.
  const c3 = page.getByTestId('manage-court-3');
  await c3.getByRole('button', { name: 'Unavailable' }).click();
  await expect(page.getByRole('alert')).toContainText('Court 3 has a match in progress');

  // Finish round 1, then close court 3.
  await playRoundOutstanding(request, id);
  await page.reload();
  await page.getByRole('button', { name: /^Courts/ }).click();
  await c3.getByRole('button', { name: 'Unavailable' }).click();
  await expect(c3.getByRole('button', { name: 'Unavailable' })).toHaveAttribute('aria-pressed', 'true');

  // Starting round 2 leaves court 3's match waiting, with the reason on Live.
  await page.getByRole('link', { name: 'Live' }).click();
  await page.getByRole('button', { name: 'Start Round 2' }).click();
  await expect(page.getByTestId('court-3')).toContainText('Waiting: Court 3 is marked unavailable');
  await expect(page.getByText('waiting for a court')).toBeVisible();

  // Courts screen explains why it can't start; restoring the court lets it start early.
  await page.getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: /^Courts/ }).click();
  const waiting = page.locator('[data-testid^=movable-A-R2]').filter({ hasText: 'Waiting' });
  await expect(waiting).toContainText("Can't start yet: Court 3 is marked unavailable");
  await expect(waiting.getByRole('button', { name: 'Start now' })).toBeDisabled();
  await c3.getByRole('button', { name: 'Available', exact: true }).click();
  await waiting.getByRole('button', { name: 'Start now' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Started on court 3' })).toBeVisible();

  // Move a match to another court (swaps with the match there).
  const slot = (await load(request, id)).state.matches.find((m) => m.round === 3 && m.court === 5)!.slot;
  const r3 = page.getByTestId(`movable-${slot}`);
  await r3.getByRole('combobox').selectOption('6');
  await expect(page.getByRole('status').filter({ hasText: 'Moved to court 6' })).toBeVisible();
  const after = (await load(request, id)).state.matches.find((m) => m.slot === slot)!;
  expect(after.court).toBe(6);
});

async function playRoundOutstanding(request: Parameters<typeof load>[0], id: string) {
  let { state } = await load(request, id);
  for (const m of state.matches.filter((x) => x.status === 'in_progress')) {
    const [a, b] = byNumber(m, state);
    ({ state } = await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: a, scoreB: b }));
  }
}
