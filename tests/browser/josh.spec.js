import { test, expect } from '@playwright/test';

test('Ask Josh returns a real cowsay dragon before play and reports unavailable replies', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.locator('#ask-josh-button').click();
  await expect(page.locator('#josh')).toBeVisible();
  await page.locator('#josh-question').fill('How do I gather gold?');
  const start = Date.now();
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-art')).toBeVisible({ timeout: 10000 });
  expect(Date.now() - start).toBeLessThan(10000);
  await expect(page.locator('#josh-message')).toContainText('gold');
  await expect(page.locator('#josh-art')).toContainText('/0  0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('ask-josh-mobile.png') });
  await page.route('**/ask-josh', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Josh is unavailable.' }) }));
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-error')).toContainText('unavailable');
  await expect(page.locator('#josh-art')).toBeHidden();
  await expect(page.locator('#josh-submit')).toBeEnabled();
  await page.locator('#close-josh').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#player-name')).toHaveValue('');
  expect(errors).toEqual([]);
});
