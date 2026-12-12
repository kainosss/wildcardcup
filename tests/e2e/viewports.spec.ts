import { mkdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, test, cmd, enterPlate, expectNoHorizontalOverflow, load, playRounds, toFinals, toPoolPlay } from './helpers';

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
      // A checkbox counts with its label: the whole row is the tap target.
      .map((el) => ({ el: (el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 30), h: (el.closest('label') ?? el).getBoundingClientRect().height }))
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

    test('finals screens fit: live courts, Plate choice and bracket, Grand Final, podium', async ({ page, request }) => {
      const shot = size.name === '390' || size.name === '320' || size.name === 'desktop';
      const check = async (file: string, fullPage = false) => {
        await expectNoHorizontalOverflow(page);
        await expectNoZoomInputs(page);
        await expectTapTargets(page);
        if (shot) await page.screenshot({ path: `${SHOTS}/${file}-${size.name}.png`, fullPage });
      };
      const id = await toFinals(request);
      await page.goto('/admin/finals');
      await expect(page.getByTestId('plate-candidates')).toBeVisible();
      await page.getByRole('button', { name: 'Select all' }).click();
      await check('plate-choice');
      await enterPlate(request, id, 12);
      await cmd(request, id, { type: 'StartSemiFinals' });
      await cmd(request, id, { type: 'StartReadyPlateMatches' });
      await page.goto('/admin/live');
      await expect(page.getByTestId('court-1')).toContainText('Semi-final 1');
      await check('finals-live');
      await page.getByTestId('court-1').getByRole('button', { name: 'Enter score' }).click();
      await page.getByRole('dialog').locator('.pick-team button').first().click();
      await expect(page.getByRole('dialog').getByTestId('score-rule')).toHaveText('First to 15');
      await expect(page.getByRole('dialog').locator('.score-grid button')).toHaveCount(15);
      await page.getByRole('dialog').getByRole('button', { name: '15–14', exact: true }).click();
      await expect(page.getByRole('dialog').getByRole('button', { name: '15–14', exact: true })).toBeInViewport();
      await expect(page.getByRole('dialog').getByRole('heading', { name: /Semi-final 1/ })).toBeInViewport();
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Save result' })).toBeInViewport();
      await check('finals-score-sheet');
      await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
      await page.goto('/admin/finals');
      await page.getByRole('tab', { name: 'Plate' }).click();
      await check('plate-bracket', size.name === '390');
      await page.getByRole('tab', { name: 'Championship' }).click();
      await check('championship', size.name === '390');

      // Semis and Bronze done: the Grand Final panel and its checklist.
      let { state } = await load(request, id);
      for (const slot of ['C-SF1', 'C-SF2']) await cmd(request, id, { type: 'RecordScore', matchId: state.matches.find((m) => m.slot === slot)!.id, scoreA: 15, scoreB: 6 });
      ({ state } = await load(request, id));
      const br = state.matches.find((m) => m.slot === 'C-BR')!;
      await cmd(request, id, { type: 'StartMatch', matchId: br.id });
      await cmd(request, id, { type: 'RecordScore', matchId: br.id, scoreA: 15, scoreB: 9 });
      await cmd(request, id, { type: 'SetCourtStatus', court: 8, status: 'social' });
      await page.goto('/admin/live');
      await expect(page.getByTestId('gf-hero')).toBeVisible();
      await check('grand-final-ready');
      await page.getByTestId('gf-hero').getByRole('button', { name: 'Start Grand Final' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await check('grand-final-checklist');
      await page.getByRole('alertdialog').getByRole('button', { name: /^Start/ }).click();
      await expect(page.getByRole('alertdialog')).toBeHidden();
      ({ state } = await load(request, id));
      const gf = state.matches.find((m) => m.slot === 'C-GF')!;
      await cmd(request, id, { type: 'RecordScore', matchId: gf.id, scoreA: 15, scoreB: 9 });
      // Finish the Plate so the podium is complete.
      for (let i = 0; i < 30; i++) {
        ({ state } = await load(request, id));
        if (state.stage === 'completed') break;
        const going = state.matches.find((m) => m.status === 'in_progress');
        if (going) await cmd(request, id, { type: 'RecordScore', matchId: going.id, scoreA: going.competition === 'championship' ? 15 : 11, scoreB: 7 });
        else await cmd(request, id, { type: 'StartReadyPlateMatches' });
      }
      await page.goto('/admin/live');
      await expect(page.getByTestId('champion-banner')).toBeVisible();
      await check('finals-complete');
      await page.goto('/admin/finals');
      await expect(page.getByTestId('podium')).toBeVisible();
      await check('podium', true);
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

/** No two visible lines of a block overlap each other (e.g. the "v" separator and a team name). */
async function expectNoOverlap(page: Page, selector: string) {
  const overlaps = await page.evaluate((sel) => {
    const out: string[] = [];
    for (const root of document.querySelectorAll<HTMLElement>(sel)) {
      const kids = [...root.children].filter((k) => (k as HTMLElement).offsetParent !== null).map((k) => ({ t: (k.textContent ?? '').trim().slice(0, 20) || k.className, r: k.getBoundingClientRect() }));
      for (let i = 1; i < kids.length; i++) {
        if (kids[i]!.r.top < kids[i - 1]!.r.bottom - 0.5) out.push(`${kids[i - 1]!.t} / ${kids[i]!.t}`);
      }
      // Text must fit its own box (a 1px-high box holding a letter overflows).
      for (const k of root.querySelectorAll<HTMLElement>('.vs')) if (k.textContent && k.scrollHeight > k.clientHeight + 1) out.push(`overflowing separator in ${sel}`);
    }
    return out;
  }, selector);
  expect(overlaps, `overlapping lines in ${selector}`).toEqual([]);
}

test('semi-final previews and bracket match boxes have no overlapping lines at phone widths', async ({ page, request }) => {
  // Standings review: the semi-final preview cards.
  const id = await toPoolPlay(request);
  await playRounds(request, id, 7);
  for (const size of SIZES.slice(0, 4)) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/admin/finals');
    await expect(page.getByTestId('semi-preview')).toBeVisible();
    await expectNoOverlap(page, '.matchup');
    await expectNoHorizontalOverflow(page);
    if (size.name === '360') await page.screenshot({ path: `${SHOTS}/semi-preview-360.png` });
  }
  // Live brackets: championship and Plate match boxes.
  await cmd(request, id, { type: 'ConfirmStandings' });
  await enterPlate(request, id, 12);
  for (const size of SIZES.slice(0, 4)) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/admin/finals');
    await page.getByRole('tab', { name: 'Championship' }).click();
    await expect(page.getByTestId('match-C-SF1')).toBeVisible();
    await expectNoOverlap(page, '.match-box');
    await page.getByRole('tab', { name: 'Plate' }).click();
    await expect(page.locator('.match-box').first()).toBeVisible();
    await expectNoOverlap(page, '.match-box');
    await expectNoHorizontalOverflow(page);
  }
});
