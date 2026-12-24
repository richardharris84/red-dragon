import { expect, test } from '@playwright/test';

test('requires consent before loading website analytics and disables it on reload', async ({ page }) => {
  test.setTimeout(90000);
  let requests = 0;
  await page.route('https://static.cloudflareinsights.com/beacon.min.js', route => {
    requests++;
    return route.fulfill({ contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  await page.locator('#privacy-button').click();
  await expect(page.locator('#analytics-status')).toContainText('off');
  expect(requests).toBe(0);
  await page.locator('#analytics-enable').click();
  await expect.poll(() => requests).toBe(1);
  await expect(page.locator('#analytics-status')).toContainText('enabled');
  await Promise.all([page.waitForEvent('load'), page.locator('#analytics-disable').click()]);
  await page.locator('#privacy-button').click();
  await expect(page.locator('#analytics-status')).toContainText('off');
  expect(requests).toBe(1);
});

test('does not load analytics when a page URL contains a room code', async ({ page }) => {
  test.setTimeout(90000);
  let requests = 0;
  await page.route('https://static.cloudflareinsights.com/beacon.min.js', route => {
    requests++;
    return route.abort();
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('red-dragon-graphics-v1', 'low');
    localStorage.setItem('red-dragon-web-analytics-consent-v1', 'allowed');
  });
  await page.goto('/?room=private');
  await page.locator('#privacy-button').click();
  await expect(page.locator('#analytics-status')).toContainText('has not started');
  expect(requests).toBe(0);
});
