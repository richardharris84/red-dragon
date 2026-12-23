import { expect, test } from '@playwright/test';

test('discovers and joins a password-protected island room without entering a code', async ({ browser }) => {
  test.setTimeout(120000);
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await context.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const host = await context.newPage();
  const guestContext = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  await guestContext.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const guest = await guestContext.newPage();
  const errors = [];
  for (const page of [host, guest]) page.on('pageerror', error => errors.push(error.message));
  await Promise.all([host.goto('/'), guest.goto('/')]);
  await host.locator('#player-name').fill('Harbor Host');
  await host.locator('#room-name').fill('Dragon Harbor');
  await host.locator('#host-password').fill('swordfish');
  await host.locator('#create-button').click();
  await expect(host.locator('#lobby')).toBeVisible();
  await guest.locator('#player-name').fill('Guest Commander');
  await guest.locator('#refresh-rooms').click();
  const room = guest.locator('.room-choice', { hasText: 'Dragon Harbor' });
  await expect(room).toContainText('Host: Harbor Host');
  await expect(room).toContainText('Password');
  await room.click();
  await guest.locator('#join-password').fill('swordfish');
  await guest.locator('#join-button').click();
  await expect(guest.locator('#lobby')).toBeVisible();
  await host.locator('details[data-island="0"] summary').click();
  await host.evaluate(() => { window.originalLobbySummary = document.querySelector('details[data-island="0"] summary'); });
  await guest.locator('#ready-button').click();
  await expect(host.locator('[data-slot="1"][data-field="controller"]').locator('..').locator('..').locator('.slot-status')).toContainText('Ready');
  expect(await host.evaluate(() => window.originalLobbySummary === document.querySelector('details[data-island="0"] summary'))).toBe(true);
  await expect(host.locator('details[data-island="0"]')).toHaveAttribute('open', '');
  await host.locator('#ready-button').click();
  await expect(host.locator('#ready-button')).toHaveText('Unready');
  await expect(guest.locator('#ready-button')).toHaveText('Unready');
  await host.locator('#start-button').click();
  await Promise.all([expect(host.locator('#hud')).toBeVisible(), expect(guest.locator('#hud')).toBeVisible()]);
  await Promise.all([host.waitForFunction(() => window.redDragon.state?.tick > 0),
    guest.waitForFunction(() => window.redDragon.state?.tick > 0)]);
  const players = await host.evaluate(() => ({
    players: window.redDragon.state.players.length,
    islands: window.redDragon.state.map.islands.length,
  }));
  expect(players).toEqual({ players: 4, islands: 2 });
  expect(errors).toEqual([]);
  await guestContext.close();
  await context.close();
});
