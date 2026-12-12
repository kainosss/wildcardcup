import type { Page } from '@playwright/test';
import { expect, test, cmd, load, toPoolPlay } from './helpers';

async function liveRound1(page: Page, request: Parameters<typeof toPoolPlay>[0]) {
  const id = await toPoolPlay(request);
  await cmd(request, id, { type: 'StartNextRound' });
  await page.goto('/admin/live');
  await expect(page.getByRole('button', { name: 'Enter score' })).toHaveCount(8);
  return id;
}

async function enter(page: Page, court: number, label: string, side = 0) {
  await page.getByTestId(`court-${court}`).getByRole('button', { name: /Enter score|Retry save|Edit score/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.locator('.pick-team button').nth(side).click();
  await sheet.getByRole('button', { name: label, exact: true }).click();
  return sheet;
}

const audit = async (request: Parameters<typeof load>[0], id: string) =>
  ((await (await request.get(`/api/admin/tournaments/${id}/audit`)).json()) as { audit: { matchId: string; action: string }[] }).audit;

test('a failed save is never shown as complete, survives a reload, and retries with the same key', async ({ page, request }) => {
  const id = await liveRound1(page, request);
  const keys: string[] = [];
  await page.route('**/commands', (route) => {
    keys.push(route.request().postDataJSON().idempotencyKey);
    return route.abort('internetdisconnected');
  });

  const sheet = await enter(page, 4, '11–6');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet.getByRole('alert')).toContainText('Not saved');
  await expect(sheet.getByRole('button', { name: 'Retry save' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();

  const card = page.getByTestId('court-4');
  await expect(card).toHaveAttribute('data-status', 'unsaved');
  await expect(card).toContainText('Not saved');
  await expect(card).not.toContainText('Final');
  await expect(page.getByText('1 result not saved yet')).toBeVisible();

  // Reload: the entry is still on the phone and still marked unsaved.
  await page.reload();
  await expect(page.getByTestId('court-4')).toHaveAttribute('data-status', 'unsaved');
  await expect(page.getByText('1 result not saved yet')).toBeVisible();
  const { state } = await load(request, id);
  expect(state.matches.find((m) => m.round === 1 && m.court === 4)!.status).toBe('in_progress');

  // Signal returns: retry from the banner.
  await page.getByRole('button', { name: 'Retry', exact: true }).click(); // fails again (still offline)
  await expect(page.getByRole('status').filter({ hasText: 'Still not saved' })).toBeVisible();
  await page.unroute('**/commands');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByTestId('court-4')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByText('1 result not saved yet')).toHaveCount(0);
  expect(new Set(keys).size, 'every retry reuses one idempotency key').toBe(1);
});

test('a lost response (saved on the server, reply never arrived) reconciles without a duplicate', async ({ page, request }) => {
  const id = await liveRound1(page, request);
  await page.route('**/commands', async (route) => {
    await route.fetch(); // the server applies it...
    await route.abort('connectionreset'); // ...but the phone never hears back
  });
  const sheet = await enter(page, 6, '11–2');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet.getByRole('button', { name: 'Retry save' })).toBeVisible();
  await page.unroute('**/commands');

  // Retrying replays the stored outcome rather than applying twice.
  const replay = page.waitForResponse((r) => r.url().includes('/commands'));
  await sheet.getByRole('button', { name: 'Retry save' }).click();
  expect((await (await replay).json()).replayed).toBe(true);
  await expect(page.getByTestId('court-6')).toHaveAttribute('data-status', 'completed');
  const m = (await load(request, id)).state.matches.find((x) => x.round === 1 && x.court === 6)!;
  expect(m.revision).toBe(1);
  expect((await audit(request, id)).filter((a) => a.matchId === m.id)).toHaveLength(1);
});

test('a lost response is also cleared by simply reloading', async ({ page, request }) => {
  await liveRound1(page, request);
  await page.route('**/commands', async (route) => {
    await route.fetch();
    await route.abort('connectionreset');
  });
  const sheet = await enter(page, 7, '11–9');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet.getByRole('button', { name: 'Retry save' })).toBeVisible();
  await page.unroute('**/commands');
  await page.reload();
  await expect(page.getByTestId('court-7')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByText('not saved yet')).toHaveCount(0);
});

test('offline is announced and entries are kept until back online', async ({ page, context, request }) => {
  await liveRound1(page, request);
  await context.setOffline(true);
  await expect(page.getByText("You're offline")).toBeVisible();
  const sheet = await enter(page, 2, '11–5');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet.getByRole('button', { name: 'Retry save' })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("You're offline")).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Retry save' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('court-2')).toHaveAttribute('data-status', 'completed');
});

test('a result changed on another device is never silently overwritten', async ({ page, browser, request }) => {
  const id = await liveRound1(page, request);
  const other = await browser.newPage();
  await other.goto('/admin/live');
  await expect(other.getByRole('button', { name: 'Enter score' })).toHaveCount(8);

  // Phone 1 saves first.
  let sheet = await enter(page, 1, '11–7');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet).toBeHidden();

  // Phone 2 still shows the old state and tries to save a different score.
  sheet = await enter(other, 1, '11–3');
  await sheet.getByRole('button', { name: 'Save result' }).click();
  await expect(sheet.getByRole('alert')).toContainText('changed on another device');
  await expect(sheet.getByRole('alert')).toContainText('11–7');
  let m = (await load(request, id)).state.matches.find((x) => x.round === 1 && x.court === 1)!;
  expect([m.scoreA, m.scoreB].sort((a, b) => a! - b!)).toEqual([7, 11]);

  // Deliberately replacing it is a correction.
  await sheet.getByRole('button', { name: 'Save correction' }).click();
  await expect(sheet).toBeHidden();
  m = (await load(request, id)).state.matches.find((x) => x.round === 1 && x.court === 1)!;
  expect([m.scoreA, m.scoreB].sort((a, b) => a! - b!)).toEqual([3, 11]);
  await other.close();
});

test.describe('sign-in and loading states', () => {
  for (const [status, code, heading] of [
    [401, 'UNAUTHENTICATED', 'Signed out'],
    [403, 'FORBIDDEN', 'No access'],
    [503, 'NOT_CONFIGURED', 'Not set up yet'],
  ] as const) {
    test(`${status} shows "${heading}"`, async ({ page }) => {
      await page.route('**/api/admin/session', (r) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code, message: 'x' } }) }));
      await page.goto('/admin/live');
      await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    });
  }

  test('an expired Access session (redirect) is treated as signed out', async ({ page }) => {
    await page.route('**/api/admin/session', (r) => r.fulfill({ status: 302, headers: { Location: 'https://example.cloudflareaccess.com/login' } }));
    await page.goto('/admin/live');
    await expect(page.getByRole('heading', { name: 'Signed out' })).toBeVisible();
  });

  test('an unreachable server offers a retry', async ({ page, request }) => {
    await toPoolPlay(request);
    let fail = true;
    await page.route('**/api/admin/session', (r) => (fail ? r.abort('connectionrefused') : r.fallback()));
    await page.goto('/admin/live');
    await expect(page.getByRole('heading', { name: "Can't reach the server" })).toBeVisible();
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: 'Start Round 1' })).toBeVisible();
  });

  test('shows a loading state while the session loads', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route('**/api/admin/session', async (r) => {
      await gate;
      await r.fallback();
    });
    await page.goto('/admin/live');
    await expect(page.getByRole('heading', { name: 'Loading…' })).toBeVisible();
    release();
    await expect(page.getByRole('heading', { name: 'Loading…' })).toHaveCount(0);
  });
});
