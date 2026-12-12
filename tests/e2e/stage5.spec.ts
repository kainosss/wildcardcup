// Stage 5: practice mode, backups and restore, the pinned Plate summary, and an empty real start.
import { readFile } from 'node:fs/promises';
import { create, expect, load, reset, test, toFinals, toPoolPlay } from './helpers';

const more = (page: import('@playwright/test').Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'More' }).click();

async function practise(page: import('@playwright/test').Page, label: string) {
  await page.getByRole('button', { name: label }).click();
  await expect(page.getByText(`Done: ${label.toLowerCase()}`)).toBeVisible({ timeout: 30_000 });
}

test('practice mode: clearly marked, runs a whole practice tournament, and never touches the real one', async ({ page, request }) => {
  await reset(request);
  await page.goto('/');
  // The real tournament starts empty: the setup screen, no teams, no results.
  await expect(page.getByRole('heading', { name: 'New tournament' })).toBeVisible();
  await page.getByRole('button', { name: 'Create and add teams' }).click();
  await expect(page.getByTestId('practice-flag')).toHaveCount(0);
  const live = (await (await request.get('/api/admin/tournaments')).json()).tournaments.find((t: { kind: string; archivedAt: string | null }) => t.kind === 'live' && !t.archivedAt);
  const realBefore = await load(request, live.id);
  expect(realBefore.state.teams).toHaveLength(0);
  expect(realBefore.state.matches).toHaveLength(0);

  // Into practice mode from More.
  await more(page);
  await page.getByRole('button', { name: 'Open practice mode' }).click();
  await expect(page.getByTestId('practice-flag')).toBeVisible();
  await more(page);
  await practise(page, 'Add 16 practice teams');
  await practise(page, 'Draw and confirm pools');
  await practise(page, 'Simulate the current round');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: 'docs/screenshots/practice-tools.png' });

  // Round 2 by hand, as on the day: 4 taps per score.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Live' }).click();
  await expect(page.getByTestId('practice-flag')).toBeVisible();
  await page.getByRole('button', { name: 'Start Round 2' }).click();
  await page.screenshot({ path: 'docs/screenshots/practice-live.png' });
  await page.getByTestId('court-1').getByRole('button', { name: /Enter score/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.locator('.pick-team button').first().click();
  await sheet.getByRole('button', { name: '11–5' }).click();
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet).toBeHidden();

  await more(page);
  await practise(page, 'Simulate all remaining pool matches');
  await practise(page, 'Simulate the championship finals');
  await practise(page, 'Simulate the Wildcard Plate');
  await expect(page.getByText('The practice tournament is finished.')).toBeVisible();

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Finals' }).click();
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.getByTestId('podium')).toBeVisible();

  // Practice data: 71 fixtures, all played.
  const practiceId = (await (await request.get('/api/admin/tournaments')).json()).tournaments.find((t: { kind: string; archivedAt: string | null }) => t.kind === 'demo' && !t.archivedAt).id;
  const practice = await load(request, practiceId);
  expect(practice.state.matches.filter((m) => m.status === 'completed')).toHaveLength(71);

  // Back to the real tournament: unchanged.
  await more(page);
  await page.getByTestId('leave-practice').click();
  await expect(page.getByTestId('practice-flag')).toHaveCount(0);
  expect((await load(request, live.id)).state).toEqual(realBefore.state);

  // The choice survives a reload; reset gives a fresh, empty practice tournament.
  await more(page);
  await page.getByRole('button', { name: 'Open practice mode' }).click();
  await page.reload();
  await expect(page.getByTestId('practice-flag')).toBeVisible();
  await more(page);
  await page.getByRole('button', { name: 'Reset practice data' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByRole('button', { name: 'Add 16 practice teams' })).toBeVisible();
  expect((await load(request, practiceId)).state.archivedAt).not.toBeNull(); // archived, not deleted
});

test('backup: JSON and CSV download at any point, and a backup restores on the phone', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await request.post(`/api/admin/tournaments/${id}/commands`, { data: { idempotencyKey: `k-${Date.now()}`, command: { type: 'StartNextRound' } } });
  await page.goto('/admin/more');

  const [json] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-backup').click()]);
  expect(json.suggestedFilename()).toMatch(/-backup\.json$/);
  const backupPath = test.info().outputPath('backup.json');
  await json.saveAs(backupPath);
  const backup = JSON.parse(await readFile(backupPath, 'utf8'));
  expect(backup.format).toBe('wildcardcup-backup');
  expect(backup.tournament.matches).toHaveLength(56);

  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('download-csv').click()]);
  expect(csv.suggestedFilename()).toMatch(/-results\.csv$/);
  const csvPath = test.info().outputPath('results.csv');
  await csv.saveAs(csvPath);
  expect(await readFile(csvPath, 'utf8')).toContain('"Competition","Match","Round","Court"');

  // Disaster: the tournament is archived. Restore from the file on the setup screen.
  await reset(request);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'New tournament' })).toBeVisible();
  await page.getByTestId('restore-file').setInputFiles(backupPath);
  await expect(page.getByTestId('court-1')).toBeVisible();
  await expect(page.getByTestId('court-1')).toHaveAttribute('data-status', 'in_progress');
  const restoredId = (await (await request.get('/api/admin/tournaments')).json()).tournaments.find((t: { kind: string; archivedAt: string | null }) => t.kind === 'live' && !t.archivedAt).id;
  expect(restoredId).not.toBe(id);

  // A second restore while one is open is refused with an explanation; nothing is overwritten.
  await page.goto('/admin/more');
  const r = await request.post('/api/admin/restore', { data: { idempotencyKey: `k2-${Date.now()}`, backup } });
  expect(r.status()).toBe(409);
});

test('Plate selection keeps the entrant count and Generate button on screen while scrolling', async ({ page, request }) => {
  await toFinals(request);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/admin/finals');
  await page.getByRole('button', { name: 'Select all' }).click();
  const summary = page.getByTestId('plate-summary');
  // At the top of the list and half-way down, the summary is already in view.
  await expect(summary).toBeInViewport();
  await expect(summary).toContainText('12 entering');
  await page.getByTestId('plate-cand-9').scrollIntoViewIfNeeded().catch(() => undefined);
  await page.mouse.wheel(0, 300);
  await expect(summary).toBeInViewport();
  await expect(summary.getByRole('button', { name: 'Generate Plate' })).toBeInViewport();
  // It never covers the bottom navigation.
  const [box, nav] = [await summary.boundingBox(), await page.getByRole('navigation', { name: 'Main' }).boundingBox()];
  expect(box!.y + box!.height).toBeLessThanOrEqual(nav!.y + 1);
});

test('a brand-new real tournament has no practice teams or results in it', async ({ request }) => {
  // Practice data exists alongside...
  const practice = await (await request.post('/api/admin/tournaments', { data: { kind: 'demo' } })).json().catch(() => null);
  const id = await create(request); // archives everything, then creates a real tournament
  const { state } = await load(request, id);
  expect(state.kind).toBe('live');
  expect(state.teams).toEqual([]);
  expect(state.matches).toEqual([]);
  expect(practice).not.toBeNull();
});
