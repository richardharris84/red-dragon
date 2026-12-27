import { test, expect } from '@playwright/test';

test('Ask Josh shows a dragon portrait and reports unavailable replies', async ({ page }) => {
  test.setTimeout(90000);
  const errors = [];
  const portraitRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.resourceType() === 'image' && request.url().includes('josh-portrait.')) portraitRequests.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  expect(portraitRequests).toEqual([]);
  await expect(page.locator('#josh-image-error')).toBeHidden();
  await page.locator('#setup-toggle').click();
  await page.locator('#ask-josh-button').click();
  await expect(page.locator('#josh')).toBeVisible();
  await expect.poll(() => portraitRequests.length).toBeGreaterThan(0);
  await page.locator('#josh-question').fill('How do I gather gold?');
  const start = Date.now();
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-message')).toContainText('gold', { timeout: 10000 });
  expect(Date.now() - start).toBeLessThan(10000);
  await expect(page.locator('#josh-message')).not.toContainText('About "gold":');
  expect(Number(await page.locator('#josh-message').evaluate(element => getComputedStyle(element).fontWeight))).toBeGreaterThanOrEqual(700);
  expect(parseFloat(await page.locator('#josh-message').evaluate(element => getComputedStyle(element).fontSize))).toBe(32);
  const first = await page.locator('#josh-message').textContent();
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-submit')).toBeEnabled();
  const second = await page.locator('#josh-message').textContent();
  expect(second).not.toBe(first);
  await expect(page.locator('#josh-art')).toBeVisible();
  expect(await page.locator('#josh-art').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('ask-josh-mobile.png') });
  await page.reload();
  await page.locator('#setup-toggle').click();
  await page.locator('#ask-josh-button').click();
  await page.locator('#josh-question').fill('How do I gather gold?');
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-submit')).toBeEnabled();
  const third = await page.locator('#josh-message').textContent();
  expect([first, second]).not.toContain(third);
  await page.route('**/ask-josh', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Josh is unavailable.' }) }));
  await page.locator('#josh-submit').click();
  await expect(page.locator('#josh-error')).toContainText('unavailable');
  await expect(page.locator('#josh-art')).toBeVisible();
  await expect(page.locator('#josh-submit')).toBeEnabled();
  await page.locator('#close-josh').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#player-name')).toHaveValue('');
  expect(errors).toEqual([]);
});

test('Josh reports a portrait loading failure', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.route('**/assets/josh-portrait.*', route =>
    route.request().resourceType() === 'image' ? route.abort() : route.continue());
  await page.goto('/');
  await expect(page.locator('#josh-image-error')).toBeHidden();
  await page.locator('#ask-josh-button').click();
  await expect(page.locator('#josh-image-error')).toBeVisible();
});

test('Josh uses the JPEG portrait when WebP is unsupported', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  await page.locator('#josh-art-webp').evaluate(source => { source.type = 'image/unsupported'; });
  await page.locator('#ask-josh-button').click();
  await expect.poll(() => page.locator('#josh-art').evaluate(image =>
    image.complete && image.naturalWidth > 0 && image.currentSrc.includes('josh-portrait.jpg'))).toBe(true);
  await expect(page.locator('#josh-image-error')).toBeHidden();
});

test('serves the dragon favicon', async ({ page, request }) => {
  await page.goto('/');
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute('href', './favicon-source.ico');
  const response = await request.get(await icon.getAttribute('href'));
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toMatch(/image\/(x-icon|vnd\.microsoft\.icon)/);
  expect((await request.get('/favicon.ico')).status()).toBe(200);
});
