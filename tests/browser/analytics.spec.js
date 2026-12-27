import { expect, test } from '@playwright/test';

for (const { preference, injected } of [
  { preference: null, injected: true },
  { preference: 'allowed', injected: true },
  { preference: 'denied', injected: true },
  { preference: 'allowed', injected: false },
]) {
  test(`discloses Cloudflare analytics with previous preference ${preference ?? 'unset'} and proxy injection ${injected}`, async ({ page }) => {
    let beaconRequests = 0;
    await page.route('**/*', async route => {
      if (!injected || route.request().resourceType() !== 'document') return route.continue();
      const response = await route.fetch();
      const body = (await response.text()).replace('</body>',
        `<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"test","spa":false}'></script></body>`);
      return route.fulfill({ response, body });
    });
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
    await expect(page.locator('#privacy')).toContainText('Cloudflare may automatically collect');
    await expect(page.locator('#privacy')).toContainText('does not offer a switch');
    await expect(page.locator('#privacy')).toContainText('Earlier analytics preferences');
    await expect(page.locator('#analytics-enable, #analytics-disable')).toHaveCount(0);
    await expect(page.locator('script[data-cf-beacon]')).toHaveCount(injected ? 1 : 0);
    expect(beaconRequests).toBe(injected ? 1 : 0);
    await expect(page.locator('#toast')).not.toContainText('analytics');
  });
}
