import { expect, test } from '@playwright/test';

for (const preference of [null, 'allowed']) {
  test(`discloses disabled Cloudflare analytics with previous preference ${preference ?? 'unset'}`, async ({ page }) => {
    let beaconRequests = 0;
    await page.route('https://static.cloudflareinsights.com/**', route => {
      beaconRequests++;
      return route.fulfill({ contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(saved => {
      localStorage.setItem('red-dragon-graphics-v1', 'low');
      if (saved) localStorage.setItem('red-dragon-web-analytics-consent-v1', saved);
    }, preference);
    await page.goto('/?campaign=sample#section');
    await page.locator('#privacy-button').click();
    await expect(page.locator('#privacy')).toContainText('Cloudflare Web Analytics is disabled for dragonisles.app');
    await expect(page.locator('#privacy')).toContainText('Earlier analytics preferences saved by the game do not enable Cloudflare Web Analytics');
    await expect(page.locator('#analytics-enable, #analytics-disable')).toHaveCount(0);
    await expect(page.locator('script[data-cf-beacon]')).toHaveCount(0);
    expect(beaconRequests).toBe(0);
    await expect(page.locator('#toast')).not.toContainText('analytics');
  });
}
