import { test, expect } from '@playwright/test';

async function createSolo(page, mode = 'ffa') {
  await page.goto('/');
  await page.locator('#player-name').fill('Playtester');
  await page.locator('#mode').selectOption(mode);
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  for (const slot of [1, 2]) {
    await page.locator(`[data-slot="${slot}"][data-field="controller"]`).selectOption('ai');
    await expect(page.locator(`[data-slot="${slot}"][data-field="controller"]`)).toHaveValue('ai');
  }
  await page.locator('#ready-button').click();
  await expect(page.locator('#ready-button')).toHaveText('Unready');
  await page.locator('#start-button').click();
  await expect(page.locator('#hud')).toBeVisible();
  await page.waitForFunction(() => window.redDragon?.state?.tick > 0 && !window.redDragon.room.paused);
}
async function selectWorker(page, touch = false) {
  const point = await page.evaluate(() => {
    const worker = window.redDragon.state.entities.find(e => e.owner === 0 && e.kind === 'worker');
    return window.redDragon.screenPoint(worker.id);
  });
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Wayfarer');
}
test('desktop playable economy, hero controls and refresh reconnection', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await createSolo(page);
  await selectWorker(page);
  await expect(page.locator('[data-action="build:barracks"]')).toBeVisible();
  const mine = await page.evaluate(() => {
    const resource = window.redDragon.state.entities.find(e => e.kind === 'gold');
    return window.redDragon.screenPoint(resource.id);
  });
  await page.mouse.click(mine.x, mine.y, { button: 'right' });
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'worker' && e.order?.action === 'gather'));
  await page.keyboard.press('Space');
  await expect(page.locator('#selection-summary h3')).toContainText('Ashwarden');
  await page.locator('[data-action="learn:0"]').click();
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'hero' && e.skills[0] === 1));
  const code = await page.locator('#menu-room').textContent();
  await page.reload();
  await page.locator('#resume-button').click();
  await expect(page.locator('#hud')).toBeVisible();
  await page.waitForFunction(() => window.redDragon?.state && !window.redDragon.room.paused);
  expect(errors).toEqual([]);
  expect(code).toBeDefined();
  await page.screenshot({ path: 'test-results/desktop-playable.png' });
  console.log('Desktop frame sample:', await page.evaluate(() => window.redDragon.performance()));
});
test('portrait touch selection, commands, minimap and landscape parity', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await createSolo(page, 'teams');
  await selectWorker(page, true);
  await page.locator('[data-quick="command"]').tap();
  const mine = await page.evaluate(() => window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.kind === 'gold').id));
  await page.touchscreen.tap(mine.x, mine.y);
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'worker' && e.order?.action === 'gather'));
  await page.locator('[data-quick="map"]').tap();
  await expect(page.locator('#minimap')).toBeVisible();
  await page.locator('[data-quick="map"]').tap();
  await page.locator('#hud-tabs [data-tab="hero"]').tap();
  await expect(page.locator('[data-action="learn:0"]')).toBeVisible();
  await page.screenshot({ path: 'test-results/mobile-portrait.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const controls = await page.locator('#touch-controls button').evaluateAll(buttons => buttons.map(button => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
  expect(controls.every(rect => rect.width >= 44 && rect.height >= 44)).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator('#hud')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/mobile-landscape.png' });
  expect(errors).toEqual([]);
  await context.close();
});
