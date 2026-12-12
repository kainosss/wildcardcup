import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test, cmd, expectNoHorizontalOverflow, load, playRounds, toPoolPlay } from './helpers';

const SIZES = [
  { name: '320', width: 320, height: 640, mobile: true },
  { name: '360', width: 360, height: 780, mobile: true },
  { name: '390', width: 390, height: 844, mobile: true },
  { name: '430', width: 430, height: 932, mobile: true },
  { name: 'tablet', width: 820, height: 1180, mobile: true },
  { name: 'desktop', width: 1280, height: 800, mobile: false },
];

const SHOTS = 'docs/screenshots';
mkdirSync(SHOTS, { recursive: true });

/** Buttons and links must be comfortably tappable. */
async function expectTapTargets(page: Page) {
  const small = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, a[href], input, select')]
      .filter((el) => el.offsetParent !== null && !el.closest('.link-btn') && !el.classList.contains('link-btn'))
      .map((el) => ({ el: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30), h: el.getBoundingClientRect().height }))
      .filter((x) => x.h < 40),
  );
  expect(small, 'tap targets under 40px').toEqual([]);
}

/** Inputs at 16px or more so mobile browsers don't zoom on focus. */
async function expectNoZoomInputs(page: Page) {
  const tiny = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('input, select, textarea')].map((el) => parseFloat(getComputedStyle(el).fontSize)).filter((s) => s < 16),
  );
  expect(tiny).toEqual([]);
}

for (const size of SIZES) {
  test.describe(size.mobile && /^\d+$/.test(size.name) ? `${size.name}px` : size.name, () => {
    test.use({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: 2, isMobile: size.mobile, hasTouch: size.mobile });

    test('every main screen fits without sideways scrolling', async ({ page, request }) => {
      const id = await toPoolPlay(request);
      await playRounds(request, id, 2);
      await cmd(request, id, { type: 'StartNextRound' });
      const { state } = await load(request, id);
      const r3 = state.matches.filter((m) => m.round === 3 && m.status === 'in_progress');
      for (const m of r3.slice(0, 3)) await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: 11, scoreB: 6 });
      const key = size.name === '390';

      await page.goto('/admin/live');
      await expect(page.getByRole('heading', { name: 'Round 3 of 7' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectTapTargets(page);
      if (key || size.name === '320' || !size.mobile || size.name === 'tablet') await page.screenshot({ path: `${SHOTS}/live-${size.name}.png` });

      await page.getByRole('button', { name: 'Enter score' }).first().click();
      const sheet = page.getByRole('dialog');
      await sheet.locator('.pick-team button').first().click();
      await sheet.getByRole('button', { name: '11–8', exact: true }).click();
      await expect(sheet.getByRole('button', { name: 'Save result' })).toBeInViewport();
      await expectNoHorizontalOverflow(page);
      if (key || size.name === '320') await page.screenshot({ path: `${SHOTS}/score-sheet-${size.name}.png` });
      await sheet.getByRole('button', { name: 'Type both scores instead' }).click();
      await expectNoZoomInputs(page);
      if (key) await page.screenshot({ path: `${SHOTS}/score-sheet-typed-${size.name}.png` });
      await sheet.getByRole('button', { name: 'Close' }).click();

      for (const [link, file] of [
        ['Teams', 'teams'],
        ['Pools', 'standings'],
        ['Finals', 'finals'],
        ['More', 'more'],
      ] as const) {
        await page.getByRole('link', { name: link }).click();
        await expect(page.locator('.topbar h1')).toBeVisible();
        await expectNoHorizontalOverflow(page);
        await expectNoZoomInputs(page);
        if (key) await page.screenshot({ path: `${SHOTS}/${file}-${size.name}.png`, fullPage: file === 'standings' });
      }
      await page.getByRole('button', { name: /^Courts/ }).click();
      await expectNoHorizontalOverflow(page);
      if (key) await page.screenshot({ path: `${SHOTS}/courts-${size.name}.png` });
    });

    test('registration and draw screens fit', async ({ page, request }) => {
      const { create } = await import('./helpers');
      const id = await create(request, 11);
      await page.goto('/admin/teams');
      await expect(page.getByText('11/16')).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectNoZoomInputs(page);
      await expectTapTargets(page);
      if (size.name === '390' || size.name === '320') await page.screenshot({ path: `${SHOTS}/registration-${size.name}.png` });
      for (let n = 12; n <= 16; n++) await cmd(request, id, { type: 'CreateTeam', player1: `Extra${n}a`, player2: `Extra${n}b` });
      await cmd(request, id, { type: 'GeneratePools' });
      await page.goto('/admin/pools');
      await expect(page.getByRole('button', { name: 'Confirm pools' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      if (size.name === '390') await page.screenshot({ path: `${SHOTS}/pool-draw-${size.name}.png`, fullPage: true });
    });
  });
}
