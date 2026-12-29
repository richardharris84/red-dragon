import { expect, test } from '@playwright/test';

test('opens the game and creates a war room without visiting the story', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  await expect(page.locator('#loading')).toBeHidden();
  await expect(page.locator('#welcome')).toBeVisible();
  await page.locator('#player-name').fill('Commander');
  await page.locator('#room-name').fill('Island war room');
  await page.getByRole('button', { name: 'Create a war room' }).click();
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

for (const [device, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 390, height: 844 }],
]) {
  test(`${device} visitors can read the story and return to the game`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
    await page.goto('/');
    await expect(page.locator('#loading')).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Red Dragon Isles home' })).toBeVisible();
    if (device === 'mobile') await expect(page.locator('#setup-content')).toBeHidden();

    await page.getByRole('button', { name: 'Story', exact: true }).click();
    const storyDialog = page.getByRole('dialog', { name: 'Red Dragon Isles story' });
    await expect(storyDialog.getByRole('heading', { name: 'Under the Red Wings' })).toBeVisible();
    await expect(storyDialog.getByRole('heading', { name: 'A story carried home' })).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    await storyDialog.getByRole('button', { name: 'Close story' }).click();
    await expect(storyDialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Story', exact: true })).toBeFocused();

    const storyLink = page.getByRole('link', { name: 'Read the Red Dragon Isles short story' });
    await expect(storyLink).toBeVisible();
    await storyLink.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/story\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Under the Red Wings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'A story carried home' })).toBeVisible();
    await expect(page.locator('article')).toContainText('red dragon');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.getByRole('link', { name: 'Play Red Dragon Isles' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#welcome')).toBeVisible();
  });
}

test('the story remains readable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('link', { name: 'Read the original Red Dragon Isles short story' }).click();
    await expect(page).toHaveURL(/\/story\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Under the Red Wings' })).toBeVisible();
    await expect(page.locator('article')).toContainText('Mara');
    await expect(page.getByRole('link', { name: 'Play Red Dragon Isles' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await context.close();
  }
});
