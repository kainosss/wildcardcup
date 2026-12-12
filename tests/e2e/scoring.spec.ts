import type { Page } from '@playwright/test';
import { expect, test, cmd, expectNoHorizontalOverflow, load, playRounds, toPoolPlay } from './helpers';

async function startRound1(page: Page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin\/live$/); // Live is the default once pools are confirmed
  await page.getByRole('button', { name: 'Start Round 1' }).click();
  await expect(page.getByRole('button', { name: 'Enter score' })).toHaveCount(8);
}

test('a standard result takes 4 taps and the next court is one tap away', async ({ page, request }) => {
  await toPoolPlay(request);
  await startRound1(page);
  const posts: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('/commands') && posts.push(r.url()));

  const court1 = page.getByTestId('court-1');
  await court1.getByRole('button', { name: 'Enter score' }).click(); // 1
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Who won?')).toBeVisible();
  await expect(sheet.getByTestId('score-rule')).toHaveText('First to 11'); // pool games stay first to 11
  await expect(sheet.locator('.score-grid button')).toHaveCount(11);
  await expect(court1.getByTestId('score-rule')).toHaveText('First to 11');
  await sheet.locator('.pick-team button').first().click(); // 2
  await sheet.getByRole('button', { name: '11–7' }).click(); // 3
  await expect(sheet.locator('.result-line')).toContainText('win 11–7');
  await sheet.getByRole('button', { name: 'Save result' }).click(); // 4

  await expect(sheet).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Saved: Court 1' })).toBeVisible();
  await expect(court1).toHaveAttribute('data-status', 'completed');
  await expect(court1).toContainText('Final');
  await expect(court1.getByRole('button', { name: 'Edit score' })).toBeVisible();
  await expect(page.getByText('1/8')).toBeVisible();
  expect(posts).toHaveLength(1);

  // The toast offers the next court directly.
  await page.getByRole('button', { name: 'Court 2' }).click();
  await expect(page.getByRole('dialog').getByRole('heading')).toContainText('Court 2');
  await page.keyboard.press('Escape');

  // Outstanding-only filter.
  await page.getByRole('button', { name: 'To score (7)' }).click();
  await expect(page.locator('[data-testid^=court-]')).toHaveCount(7);
  await expect(page.getByTestId('court-1')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('a double tap on Save sends one request', async ({ page, request }) => {
  await toPoolPlay(request);
  await startRound1(page);
  let posts = 0;
  // Slow the server reply so the second tap lands while saving.
  await page.route('**/commands', async (route) => {
    posts++;
    await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  await page.getByTestId('court-3').getByRole('button', { name: 'Enter score' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.locator('.pick-team button').nth(1).click();
  await sheet.getByRole('button', { name: '11–4' }).click();
  const save = sheet.getByRole('button', { name: 'Save result' });
  await save.dblclick();
  await expect(sheet.getByRole('button', { name: 'Saving…' })).toBeVisible().catch(() => {});
  await expect(sheet).toBeHidden();
  expect(posts).toBe(1);
});

test('typed entry validates and saves; invalid scores cannot be saved', async ({ page, request }) => {
  await toPoolPlay(request);
  await startRound1(page);
  await page.getByTestId('court-5').getByRole('button', { name: 'Enter score' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Type both scores instead' }).click();
  const a = sheet.getByLabel(/^A:/);
  const b = sheet.getByLabel(/^B:/);
  await expect(a).toHaveAttribute('inputmode', 'numeric');
  const save = sheet.getByRole('button', { name: 'Save result' });

  for (const [x, y] of [
    ['11', '11'],
    ['12', '10'],
    ['9', '7'],
    ['16', '3'],
  ]) {
    await a.fill(x!);
    await b.fill(y!);
    await expect(save).toBeDisabled();
    await expect(sheet.locator('.result-line')).toHaveClass(/bad/);
  }
  await a.fill('3');
  await a.press('Enter');
  await expect(b).toBeFocused();
  await b.fill('11');
  await expect(sheet.locator('.result-line')).toContainText('win 11–3');
  await b.press('Enter'); // Enter on the last box saves
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('court-5')).toContainText('Final');
});

test('win-by-two scoring offers extended results and enforces the cap', async ({ page, request }) => {
  await toPoolPlay(request, { scoring: 'win_by_2' });
  await startRound1(page);
  await page.getByTestId('court-2').getByRole('button', { name: 'Enter score' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.locator('.pick-team button').first().click();
  for (const label of ['11–9', '12–10', '13–11', '14–12', '15–13', '15–14']) await expect(sheet.getByRole('button', { name: label })).toBeVisible();
  await expect(sheet.getByRole('button', { name: '11–10' })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Type both scores instead' }).click();
  await sheet.getByLabel(/^A:/).fill('16');
  await sheet.getByLabel(/^B:/).fill('14');
  await expect(sheet.getByRole('button', { name: 'Save result' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Pick the winner instead' }).click();
  await sheet.locator('.pick-team button').first().click();
  await sheet.getByRole('button', { name: '13–11' }).click();
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(page.getByTestId('court-2')).toContainText('13');
});

test('a correction shows the original, records a reason and appears in score changes', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await startRound1(page);
  await page.getByTestId('court-1').getByRole('button', { name: 'Enter score' }).click();
  let sheet = page.getByRole('dialog');
  await sheet.locator('.pick-team button').first().click();
  await sheet.getByRole('button', { name: '11–7' }).click();
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet).toBeHidden();

  await page.getByTestId('court-1').getByRole('button', { name: 'Edit score' }).click();
  sheet = page.getByRole('dialog');
  await expect(sheet.locator('.correction-note')).toContainText('won 11–7');
  await expect(sheet.getByRole('button', { name: 'Save correction' })).toBeDisabled(); // unchanged
  await sheet.getByRole('button', { name: '11–9' }).click();
  await sheet.getByLabel('Reason (optional)').fill('misheard');
  await sheet.getByRole('button', { name: 'Save correction' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('court-1')).toContainText('9');

  const { state } = await load(request, id);
  const m = state.matches.find((x) => x.round === 1 && x.court === 1)!;
  expect([m.scoreA, m.scoreB].sort()).toEqual([11, 9]);
  expect(m.revision).toBe(2);

  await page.getByRole('link', { name: 'More' }).click();
  await page.getByRole('button', { name: /Score changes/ }).click();
  const item = page.locator('.audit-item').first();
  await expect(item).toContainText('Corrected');
  await expect(item).toContainText('→');
  await expect(item).toContainText('misheard');
});

test('rounds never auto-start; the next round starts only on request', async ({ page, request }) => {
  const id = await toPoolPlay(request);
  await playRounds(request, id, 1);
  await page.goto('/admin/live');
  await expect(page.getByText('8/8')).toBeVisible();
  const startNext = page.getByRole('button', { name: 'Start Round 2' });
  await expect(startNext).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Round 1 of 7' })).toBeVisible();
  await startNext.click();
  await expect(page.getByRole('heading', { name: 'Round 2 of 7' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enter score' })).toHaveCount(8);

  // Browse back to Round 1 and forward to Round 3.
  await page.getByRole('button', { name: 'Previous round' }).click();
  await expect(page.locator('.round-nav')).toContainText('Finished');
  await expect(page.getByRole('button', { name: 'Edit score' })).toHaveCount(8);
  await page.getByRole('button', { name: 'Back to Round 2' }).click();
  await page.getByRole('button', { name: 'Next round' }).click();
  await expect(page.locator('.round-nav')).toContainText('Coming up');
  await expect(page.getByRole('button', { name: 'Enter score' })).toHaveCount(0);
  void cmd;
});
