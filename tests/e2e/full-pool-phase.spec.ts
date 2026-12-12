import { writeFileSync, mkdirSync } from 'node:fs';
import { expect, test, load, NAMES, toPoolPlay } from './helpers';

/**
 * The whole pool phase (7 rounds x 8 courts = 56 results) entered through the
 * phone UI against the local database, counting every tap the organiser makes.
 */
test('full 56-match pool phase through the mobile UI', async ({ page, request }) => {
  test.setTimeout(240_000);
  const id = await toPoolPlay(request);
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin\/live$/);

  const teamNumber = (text: string) => {
    const first = /([A-Z][a-z]+) & /.exec(text)![1]!;
    return NAMES.indexOf(first) / 2 + 1;
  };
  const perResult: { taps: number; ms: number; via: 'card' | 'toast' }[] = [];
  let roundTaps = 0;

  for (let round = 1; round <= 7; round++) {
    await page.getByRole('button', { name: `Start Round ${round}` }).click();
    roundTaps++;
    await expect(page.getByRole('heading', { name: `Round ${round} of 7` })).toBeVisible();

    for (let i = 0; i < 8; i++) {
      let taps = 0;
      const t0 = Date.now();
      const toastNext = page.locator('.toast').getByRole('button', { name: /^Court \d$/ });
      let via: 'card' | 'toast' = 'card';
      if (await toastNext.isVisible()) {
        await toastNext.click();
        via = 'toast';
      } else {
        await page.getByRole('button', { name: 'Enter score' }).first().click();
      }
      taps++;
      const sheet = page.getByRole('dialog');
      const sides = sheet.locator('.pick-team button');
      const a = teamNumber((await sides.nth(0).textContent())!);
      const b = teamNumber((await sides.nth(1).textContent())!);
      await sides.nth(a < b ? 0 : 1).click(); // better-seeded team wins
      taps++;
      await sheet.getByRole('button', { name: `11–${(a + b) % 10}`, exact: true }).click();
      taps++;
      await sheet.getByRole('button', { name: 'Save result' }).click();
      taps++;
      await expect(sheet).toBeHidden(); // closes only once the server has confirmed
      perResult.push({ taps, ms: Date.now() - t0, via });
    }
    if (round < 7) await expect(page.getByText('8/8')).toBeVisible();
  }

  // Automatic move to standings review after result 56.
  await expect(page.getByText('All 56 pool results are in')).toBeVisible();
  await expect(page.getByRole('button', { name: /Start Round/ })).toHaveCount(0);

  const { state, view } = await load(request, id);
  expect(state.stage).toBe('standings_review');
  expect(state.matches.filter((m) => m.status === 'completed')).toHaveLength(56);
  expect(view.progress.poolMatchesCompleted).toBe(56);
  for (const s of view.standings) {
    expect(s.rows.reduce((n, r) => n + r.played, 0)).toBe(56); // 28 matches x 2 teams per pool
    expect(s.unresolvedTies).toHaveLength(0);
  }
  const audit = (await (await request.get(`/api/admin/tournaments/${id}/audit`)).json()).audit as unknown[];
  expect(audit).toHaveLength(56); // exactly one entry per result: no duplicates
  const drafts = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('wcc.drafts') && localStorage.getItem(k) !== '{}'));
  expect(drafts).toEqual([]);

  const taps = perResult.map((r) => r.taps);
  const ms = perResult.map((r) => r.ms).sort((x, y) => x - y);
  const summary = {
    results: perResult.length,
    tapsPerResult: { min: Math.min(...taps), max: Math.max(...taps) },
    openedFromToast: perResult.filter((r) => r.via === 'toast').length,
    roundStartTaps: roundTaps,
    totalTaps: taps.reduce((x, y) => x + y, 0) + roundTaps,
    msPerResult: { median: ms[Math.floor(ms.length / 2)], p95: ms[Math.floor(ms.length * 0.95)], max: ms[ms.length - 1] },
  };
  console.log('FULL_POOL_PHASE', JSON.stringify(summary));
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/full-pool-phase.json', JSON.stringify(summary, null, 2));
  expect(summary.tapsPerResult.max).toBeLessThanOrEqual(4);
});
