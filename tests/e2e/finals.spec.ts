import type { Locator, Page } from '@playwright/test';
import { cmd, enterPlate, expect, load, playRounds, test, toFinals, toPoolPlay } from './helpers';

/** Counts every organiser tap so the report can quote the effort for the finals. */
class Taps {
  n = 0;
  async tap(l: Locator) {
    await l.click();
    this.n++;
  }
}

/**
 * Winner = side A, loser scores 5: the same 4 taps as in pool play (open, winner, score, save).
 * The sheet states the match's target; championship matches are first to 15, Plate first to 11.
 */
async function enterScore(page: Page, t: Taps, open: Locator) {
  await t.tap(open);
  const sheet = page.getByRole('dialog');
  const title = (await sheet.getByRole('heading').first().textContent()) ?? '';
  const championship = /Semi-final \d|Bronze|Grand Final/.test(title) && !/Plate/.test(title);
  const target = championship ? 15 : 11;
  await expect(sheet.getByTestId('score-rule')).toHaveText(`First to ${target}`);
  await expect(sheet.locator('.score-grid button')).toHaveCount(target);
  await t.tap(sheet.locator('.pick-team button').first());
  await t.tap(sheet.getByRole('button', { name: `${target}–5`, exact: true }));
  await t.tap(sheet.getByRole('button', { name: 'Save result' }));
  await expect(sheet).toBeHidden();
}

async function settleSeedTies(page: Page, t: Taps) {
  for (const b of await page.getByRole('button', { name: 'Use this order' }).all()) await t.tap(b);
}

const usable = async (l: Locator) => (await l.isVisible()) && (await l.isEnabled({ timeout: 500 }).catch(() => false));

/** Drives the Live screen until the tournament is complete, always taking the obvious next action. */
async function runFinalsFromLive(page: Page, t: Taps) {
  for (let guard = 0; guard < 120; guard++) {
    if (await page.getByRole('heading', { name: 'Tournament complete' }).isVisible()) return;
    const toastCourt = page.locator('.toast').getByRole('button', { name: /^Court \d$/ });
    const enter = page.getByRole('button', { name: /^Enter (Grand Final )?score$/ }).first();
    const semis = page.getByRole('button', { name: /^Start (semi-finals|Semi-final \d)$/ });
    const plate = page.getByRole('button', { name: /^Start \d+ Plate match/ });
    const bronze = page.getByRole('button', { name: 'Start Bronze playoff' });
    const gf = page.getByTestId('gf-hero').getByRole('button', { name: 'Start Grand Final' });
    if (await toastCourt.isVisible()) {
      await enterScore(page, t, toastCourt);
    } else if (await semis.isVisible()) {
      await t.tap(semis);
    } else if (await usable(plate)) {
      await t.tap(plate);
    } else if (await usable(bronze)) {
      await t.tap(bronze);
    } else if (await enter.isVisible()) {
      await enterScore(page, t, enter);
    } else if (await gf.isVisible()) {
      await t.tap(gf);
      await t.tap(page.getByRole('alertdialog').getByRole('button', { name: /^Start (Grand Final|anyway)$/ }));
      await expect(page.getByRole('alertdialog')).toBeHidden();
    } else {
      await page.waitForTimeout(150);
    }
  }
  throw new Error('finals did not complete');
}

async function noConflicts(request: Parameters<typeof load>[0], id: string) {
  const { state } = await load(request, id);
  const live = state.matches.filter((m) => m.status === 'in_progress');
  expect(new Set(live.map((m) => m.court)).size).toBe(live.length);
  const teamsBusy = live.flatMap((m) => [m.teamAId, m.teamBId]);
  expect(new Set(teamsBusy).size).toBe(teamsBusy.length);
  return state;
}

test.describe('finals and Wildcard Plate', () => {
  test('simulation 2: full participation, all through the phone: 71 fixtures, podium, Plate winner', async ({ page, request }) => {
    test.setTimeout(240_000);
    const id = await toPoolPlay(request);
    await playRounds(request, id, 7);
    const t = new Taps();

    // Standings review → confirm: the championship is generated straight away.
    await page.goto('/admin/live');
    await t.tap(page.getByRole('button', { name: 'Review final standings' }));
    await t.tap(page.getByRole('button', { name: 'Confirm final standings' }));
    await t.tap(page.getByRole('alertdialog').getByRole('button', { name: 'Confirm standings' }));
    await expect(page.getByRole('alertdialog')).toBeHidden();
    await t.tap(page.getByRole('link', { name: 'Live' }));
    await expect(page.getByRole('button', { name: 'Start semi-finals' })).toBeVisible();

    // Plate: everyone in.
    await t.tap(page.getByRole('button', { name: 'Choose Plate teams' }));
    await t.tap(page.getByRole('button', { name: 'Select all' }));
    await expect(page.getByTestId('plate-summary')).toContainText('12 entering · 11 matches · 4 byes');
    await settleSeedTies(page, t);
    await t.tap(page.getByRole('button', { name: 'Generate Plate' }));
    await expect(page.getByTestId('plate-byes')).toBeVisible();
    await t.tap(page.getByRole('link', { name: 'Live' }));

    await runFinalsFromLive(page, t);

    const state = await noConflicts(request, id);
    const played = state.matches.filter((m) => m.status !== 'void');
    expect(played).toHaveLength(71);
    expect(played.filter((m) => m.competition === 'plate')).toHaveLength(11);
    expect(played.every((m) => m.status === 'completed' && m.resultType === 'played')).toBe(true);
    const { view } = await load(request, id);
    const res = view.finals!.results;
    expect(res.stats.played).toBe(71);
    expect(res.plateWinner).not.toBeNull();
    // No lost or duplicated scores: exactly one "entered" audit row per fixture.
    const audit = await (await request.get(`/api/admin/tournaments/${id}/audit`)).json();
    const entries = (audit.entries ?? audit.audit ?? audit) as { action: string; matchId: string }[];
    const entered = entries.filter((e) => e.action === 'entered');
    expect(entered).toHaveLength(71);
    expect(new Set(entered.map((e) => e.matchId)).size).toBe(71);

    await page.getByRole('link', { name: 'Finals' }).click();
    await expect(page.getByTestId('podium')).toContainText('Champions');
    const names = (id2: string) => state.teams.find((x) => x.id === id2)!.players.map((p) => p.displayName).join(' & ');
    await expect(page.getByTestId('podium')).toContainText(names(res.champion!.teamId));
    await expect(page.getByTestId('podium')).toContainText(names(res.plateWinner!.teamId));
    console.log(`FINALS_TAPS ${t.n} (15 knockout results, from completed pool play to tournament complete)`);
    expect(t.n).toBeLessThanOrEqual(15 * 4 + 20);
  });

  test('scoring targets: every championship match is first to 15 (losers 0–14), the Plate first to 11, in 4 taps', async ({ page, request }) => {
    const id = await toFinals(request);
    await enterPlate(request, id, 12);
    await page.goto('/admin/finals');
    for (const slot of ['C-SF1', 'C-SF2', 'C-BR', 'C-GF']) await expect(page.getByTestId(`match-${slot}`).getByTestId('score-rule')).toHaveText('First to 15');
    await page.getByRole('tab', { name: 'Plate' }).click();
    const plateRules = page.locator('.match-box.plate [data-testid="score-rule"]');
    expect(await plateRules.count()).toBeGreaterThan(0);
    for (const r of await plateRules.all()) await expect(r).toHaveText('First to 11');

    await cmd(request, id, { type: 'StartSemiFinals' });
    await page.goto('/admin/live');
    const t = new Taps();
    await enterScore(page, t, page.getByTestId('court-1').getByRole('button', { name: 'Enter score' }));
    expect(t.n).toBe(4);
    const { state } = await load(request, id);
    const sf = state.matches.find((m) => m.slot === 'C-SF1' || m.slot === 'C-SF2')!;
    const done = state.matches.filter((m) => m.competition === 'championship' && m.status === 'completed');
    expect(done).toHaveLength(1);
    expect(Math.max(done[0]!.scoreA!, done[0]!.scoreB!)).toBe(15);
    expect(sf).toBeTruthy();
    // The quick selector lists every losing score 0–14 for a championship match.
    await page.getByRole('button', { name: /^Enter score$/ }).first().click();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByTestId('score-rule')).toHaveText('First to 15');
    for (let l = 0; l <= 14; l++) await expect(sheet.getByRole('button', { name: `15–${l}`, exact: true })).toHaveText(String(l));
  });

  test('simulation 1: no Plate; the event completes after the Grand Final', async ({ page, request }) => {
    const id = await toFinals(request);
    await page.goto('/admin/finals');
    await page.getByRole('button', { name: 'Skip Plate' }).click();
    await expect(page.getByText('No Wildcard Plate this time.')).toBeVisible();
    await page.getByRole('link', { name: 'Live' }).click();
    await runFinalsFromLive(page, new Taps());
    const { state, view } = await load(request, id);
    expect(state.stage).toBe('completed');
    expect(state.matches.filter((m) => m.status === 'completed')).toHaveLength(60);
    expect(view.finals!.results.plateWinner).toBeNull();
    await page.getByRole('link', { name: 'Finals' }).click();
    await expect(page.getByTestId('podium')).not.toContainText('Wildcard Plate');
  });

  test('simulation 3: an uneven Plate (7 teams) gives the top seed a bye and no fake match', async ({ page, request }) => {
    const id = await toFinals(request);
    await page.goto('/admin/finals');
    await page.getByRole('tab', { name: 'Plate' }).click();
    const rows = page.getByTestId('plate-candidates').locator('li');
    for (let i = 0; i < 7; i++) await rows.nth(i).getByRole('button', { name: 'Plate', exact: true }).click();
    await rows.nth(7).getByRole('button', { name: 'Left' }).click();
    await expect(page.getByTestId('plate-summary')).toContainText('7 entering · 6 matches · 1 bye');
    await settleSeedTies(page, new Taps());
    await page.getByRole('button', { name: 'Generate Plate' }).click();
    await expect(page.getByTestId('plate-byes')).toContainText('seed 1');
    const { state } = await load(request, id);
    expect(state.matches.filter((m) => m.competition === 'plate' && m.status !== 'void')).toHaveLength(6);
    expect(state.plateEntries.filter((e) => e.choice === 'withdrawn')).toHaveLength(1);
    await page.getByRole('link', { name: 'Live' }).click();
    await runFinalsFromLive(page, new Taps());
    const { view } = await load(request, id);
    expect(view.finals!.results.stats.platePlayed).toBe(6);
    expect(view.finals!.results.plateWinner).not.toBeNull();
  });

  test('simulation 4: a semi-finalist withdraws (walkover), a forfeit-free podium, and a Plate correction with preview', async ({ page, request }) => {
    const id = await toFinals(request);
    await enterPlate(request, id, 4);
    let { state } = await load(request, id);
    const sf1 = state.matches.find((m) => m.slot === 'C-SF1')!;
    const quitter = state.teams.find((x) => x.id === sf1.teamBId)!;

    // Withdraw from the Teams tab: the dialog explains the walkover.
    await page.goto('/admin/teams');
    await page.getByTestId(`team-${quitter.number}`).getByRole('button', { name: 'Edit' }).click();
    await page.getByTestId(`team-${quitter.number}`).getByRole('button', { name: 'Withdraw team' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('walkover');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Withdraw team' }).click();
    await expect(page.getByRole('alertdialog')).toBeHidden();
    ({ state } = await load(request, id));
    expect(state.matches.find((m) => m.slot === 'C-SF1')).toMatchObject({ status: 'completed', resultType: 'forfeit' });

    // Play the Plate semis, then correct one after the Plate final has been decided.
    await page.goto('/admin/live');
    await runFinalsFromLive(page, new Taps());
    ({ state } = await load(request, id));
    const plateSemi = state.matches.find((m) => m.competition === 'plate' && m.round === 1 && m.status === 'completed')!;
    await page.getByRole('link', { name: 'More' }).click();
    await page.getByRole('button', { name: /Match history/ }).click();
    await page.locator('.history-item', { hasText: 'Plate semi-final 1' }).click();
    const sheet = page.getByRole('dialog');
    await sheet.locator('.pick-team button').nth(1).click();
    await sheet.getByRole('button', { name: '11–3' }).click();
    await sheet.getByRole('button', { name: 'Save correction' }).click();
    await expect(sheet.getByTestId('impact-preview')).toContainText('Plate Final');
    await expect(sheet.getByTestId('impact-preview')).toContainText('is removed');
    await sheet.getByRole('button', { name: 'Apply correction and update the bracket' }).click();
    await expect(sheet).toBeHidden();
    ({ state } = await load(request, id));
    expect(state.stage).toBe('finals'); // reopened: the Plate final must be replayed
    expect(state.matches.find((m) => m.id === plateSemi.id)!.winnerTeamId).toBe(plateSemi.teamBId);
    const pf = state.matches.find((m) => m.competition === 'plate' && m.round === 2 && m.status !== 'void')!;
    expect(pf.status).toBe('scheduled');
    const { view } = await load(request, id);
    expect(view.finals!.results.bronze?.byWalkover).toBe(true);
    expect(view.finals!.results.stats.forfeits).toBe(2);
  });

  test('simulation 5: the championship finishes first; the Plate carries on and then completes the event', async ({ page, request }) => {
    const id = await toFinals(request);
    await enterPlate(request, id, 12);
    let { state } = await load(request, id);
    for (const slot of ['C-SF1', 'C-SF2', 'C-BR', 'C-GF']) {
      ({ state } = await load(request, id));
      const m = state.matches.find((x) => x.slot === slot)!;
      await cmd(request, id, { type: 'StartMatch', matchId: m.id, ...(slot === 'C-GF' ? { override: true } : {}) });
      await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: 15, scoreB: 8 });
    }
    ({ state } = await load(request, id));
    expect(state.stage).toBe('finals');
    await page.goto('/admin/live');
    await expect(page.getByTestId('champion-banner')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start 4 Plate matches' })).toBeVisible();
    await runFinalsFromLive(page, new Taps());
    ({ state } = await load(request, id));
    expect(state.stage).toBe('completed');
  });

  test('simulation 6: a pool correction that changes a qualifier rebuilds the bracket only after a preview', async ({ page, request }) => {
    const id = await toFinals(request);
    await enterPlate(request, id, 12);
    let { state, view } = await load(request, id);
    const a2 = view.finals!.qualifiers.A2!;
    // Turn A2's wins into heavy defeats one by one through the API; the first one that would
    // change the finals is refused without confirmation, and that one is done on the phone.
    const wins = state.matches.filter((m) => m.competition === 'pool' && (m.teamAId === a2 || m.teamBId === a2) && m.winnerTeamId === a2);
    let target: (typeof wins)[number] | null = null;
    for (const m of wins) {
      const a2IsA = m.teamAId === a2;
      try {
        await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: a2IsA ? 0 : 11, scoreB: a2IsA ? 11 : 0 });
      } catch (e) {
        expect(String(e)).toContain('IMPACT_CONFIRMATION_REQUIRED');
        target = m;
        break;
      }
    }
    expect(target, 'some correction must change a finals place').not.toBeNull();
    ({ state } = await load(request, id));
    const versionBefore = state.version;
    const names = (tid: string) => state.teams.find((x) => x.id === tid)!.players.map((p) => p.displayName).join(' & ');
    const opp = target!.teamAId === a2 ? target!.teamBId! : target!.teamAId!;

    await page.goto('/admin/more');
    await page.getByRole('button', { name: /Match history/ }).click();
    await page.locator('.history-item', { hasText: `${names(a2)} won` }).filter({ hasText: names(opp) }).click();
    const sheet = page.getByRole('dialog');
    await sheet.locator('.pick-team button').nth(target!.teamAId === a2 ? 1 : 0).click();
    await sheet.getByRole('button', { name: '11–0' }).click();
    await sheet.getByRole('button', { name: 'Save correction' }).click();
    const preview = sheet.getByTestId('impact-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(/Semi-final|Wildcard Plate|tie/);
    expect((await load(request, id)).state.version).toBe(versionBefore); // nothing applied yet
    await sheet.getByRole('button', { name: 'Apply correction and update the bracket' }).click();
    await expect(sheet).toBeHidden();

    ({ state, view } = await load(request, id));
    expect(state.version).toBe(versionBefore + 1);
    if (view.finals!.frozen.championship) {
      // The correction left a tie for a semi-final place: settle it on the Pools tab.
      await page.getByRole('link', { name: 'Live' }).click();
      await page.getByRole('button', { name: 'Settle the tie' }).click();
      for (const pool of ['A', 'B'] as const) {
        await page.getByRole('tab', { name: `Pool ${pool}` }).click();
        for (const b of await page.getByRole('button', { name: 'Set the order' }).all()) {
          await b.click();
          await page.getByRole('button', { name: 'Save order' }).click();
          const apply = page.getByRole('button', { name: 'Save order' });
          if (await page.getByText('This order changes the finals.').isVisible().catch(() => false)) await apply.click();
        }
      }
      ({ state, view } = await load(request, id));
    }
    expect(Object.values(view.finals!.qualifiers)).not.toContain(a2);
    const sfTeams = state.matches.filter((m) => m.slot === 'C-SF1' || m.slot === 'C-SF2').flatMap((m) => [m.teamAId, m.teamBId]);
    expect(sfTeams).not.toContain(a2);
    expect(state.plateGeneration).toBeGreaterThan(1); // the Plate was redrawn for its new entrants
    expect(state.matches.filter((m) => m.competition === 'plate' && m.status !== 'void')).toHaveLength(view.finals!.plate.entrants - 1);
    // And the event still runs to completion.
    await page.getByRole('link', { name: 'Live' }).click();
    await runFinalsFromLive(page, new Taps());
  });

  test('Grand Final safeguards: checklist, social courts paused and restored, Plate held during the final', async ({ page, request }) => {
    const id = await toFinals(request);
    await enterPlate(request, id, 6);
    let { state } = await load(request, id);
    await cmd(request, id, { type: 'StartSemiFinals' });
    for (const slot of ['C-SF1', 'C-SF2']) {
      const m = state.matches.find((x) => x.slot === slot)!;
      await cmd(request, id, { type: 'RecordScore', matchId: m.id, scoreA: 15, scoreB: 4 });
    }
    await cmd(request, id, { type: 'SetCourtStatus', court: 8, status: 'social' });
    await cmd(request, id, { type: 'StartReadyPlateMatches' });
    await page.goto('/admin/live');
    await page.getByTestId('gf-hero').getByRole('button', { name: 'Start Grand Final' }).click();
    const dlg = page.getByRole('alertdialog');
    await expect(dlg).toContainText('The Bronze playoff has not finished');
    await expect(dlg).toContainText('Still being played');
    await expect(dlg.getByRole('checkbox')).toBeChecked();
    await dlg.getByRole('button', { name: 'Start anyway' }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Grand Final' })).toBeVisible();
    await expect(page.getByTestId('court-8')).toContainText('Paused for the Grand Final');
    // Plate matches carry on; new ones are only offered as an explicit override.
    ({ state } = await load(request, id));
    expect(state.matches.filter((m) => m.competition === 'plate' && m.status === 'in_progress').length).toBeGreaterThan(0);
    await enterScore(page, new Taps(), page.getByRole('button', { name: 'Enter Grand Final score' }));
    ({ state } = await load(request, id));
    expect(state.courts.find((c) => c.number === 8)!.manualStatus).toBe('social');
    await expect(page.getByTestId('champion-banner')).toBeVisible();
  });
});
