import { expect, test, create, expectNoHorizontalOverflow, NAMES, reset } from './helpers';

test('creates a tournament and registers 16 teams with keyboard flow, duplicate warnings, edit and delete', async ({ page, request }) => {
  await reset(request);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'New tournament' })).toBeVisible();
  await page.getByRole('button', { name: 'Create and add teams' }).click();

  await expect(page).toHaveURL(/\/admin\/teams$/);
  await expect(page.getByText('0/16')).toBeVisible();
  const p1 = page.getByLabel('Player 1');
  const p2 = page.getByLabel('Player 2');

  // Player 1 -> Enter -> Player 2 -> Enter saves and returns focus to Player 1.
  for (let n = 1; n <= 3; n++) {
    await expect(page.getByRole('heading', { name: `Team ${n}` })).toBeVisible();
    await p1.fill(NAMES[2 * n - 2]!);
    await p1.press('Enter');
    await expect(p2).toBeFocused();
    await page.keyboard.type(NAMES[2 * n - 1]!);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId(`team-${n}`)).toContainText(`${NAMES[2 * n - 2]} & ${NAMES[2 * n - 1]}`);
    await expect(p1).toBeFocused();
  }
  await expect(page.getByText('3/16')).toBeVisible();

  // Duplicate players are caught before saving (case and spacing don't matter).
  await p1.fill('  ava ');
  await p2.fill('Zoe');
  await expect(page.getByRole('alert')).toContainText('already in team 1');
  await expect(page.getByRole('button', { name: 'Save and add next' })).toBeDisabled();
  await p1.fill('Zoe');
  await expect(page.getByRole('alert')).toContainText('same name');
  await p1.fill('');
  await p2.fill('');

  // Edit before the draw.
  await page.getByTestId('team-2').getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('team-2').getByLabel('Player 2').fill('Dina');
  await page.getByTestId('team-2').getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('team-2')).toContainText('Cal & Dina');

  // Delete before the draw, with confirmation; the number is reused by the next team.
  await page.getByTestId('team-3').getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('team-3').getByRole('button', { name: 'Delete team' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete team' }).click();
  await expect(page.getByTestId('team-3')).toHaveCount(0);
  await expect(page.getByText('2/16')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Team 3' })).toBeVisible();

  for (let n = 3; n <= 16; n++) {
    await p1.fill(NAMES[2 * n - 2]!);
    await p2.fill(NAMES[2 * n - 1]!);
    await page.getByRole('button', { name: 'Save and add next' }).click();
    await expect(page.getByTestId(`team-${n}`)).toBeVisible();
  }
  await expect(page.getByText('16/16')).toBeVisible();
  await expect(page.getByLabel('Player 1')).toHaveCount(0); // form gone once full
  await expectNoHorizontalOverflow(page);

  // Generate -> review -> redraw -> confirm.
  await page.getByRole('button', { name: 'Generate pools' }).click();
  await expect(page).toHaveURL(/\/admin\/pools$/);
  await expect(page.getByTestId('draw-A').locator('li')).toHaveCount(8);
  await expect(page.getByTestId('draw-B').locator('li')).toHaveCount(8);
  await page.getByRole('button', { name: 'Redraw' }).click();
  await expect(page.getByText('Pools redrawn')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm pools' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Teams are locked');
  await expect(dialog).toContainText('56 pool matches');
  await dialog.getByRole('button', { name: 'Confirm and create fixtures' }).click();

  // Live shows Round 1 ready to start; nothing auto-starts.
  await expect(page).toHaveURL(/\/admin\/live$/);
  await expect(page.getByRole('button', { name: 'Start Round 1' })).toBeVisible();
  await expect(page.locator('[data-testid^=court-]')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Enter score' })).toHaveCount(0);
});

test('back to teams discards the draw and allows changes', async ({ page, request }) => {
  await create(request, 16);
  await page.goto('/admin/teams');
  await page.getByRole('button', { name: 'Generate pools' }).click();
  await page.getByRole('button', { name: 'Back to teams' }).click();
  await expect(page).toHaveURL(/\/admin\/teams$/);
  await expect(page.getByRole('button', { name: 'Generate pools' })).toBeVisible();
});

test('after confirmation teams are locked: spelling fixes need an explicit tick', async ({ page, request }) => {
  const id = await create(request, 16);
  await request.post(`/api/admin/tournaments/${id}/commands`, { data: { idempotencyKey: 'e2e-gen-' + Date.now(), command: { type: 'GeneratePools' } } });
  await request.post(`/api/admin/tournaments/${id}/commands`, { data: { idempotencyKey: 'e2e-conf-' + Date.now(), command: { type: 'ConfirmPools' } } });
  await page.goto('/admin/teams');
  await expect(page.getByText('Teams are locked')).toBeVisible();
  const row = page.getByTestId('team-1');
  await row.getByRole('button', { name: 'Edit' }).click();
  await expect(row.getByRole('button', { name: 'Delete team' })).toHaveCount(0);
  await row.getByLabel('Player 1').fill('Avah');
  const save = row.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();
  await row.getByText('This fixes a spelling').click();
  await save.click();
  await expect(row).toContainText('Avah & Ben');
});
