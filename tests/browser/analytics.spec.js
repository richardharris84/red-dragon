import { expect, test } from '@playwright/test';
import { VERSION } from '../../shared/content.js';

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
    await expect(page.locator('#private-analytics-settings')).toBeHidden();
    await expect(page.locator('script[data-cf-beacon]')).toHaveCount(injected ? 1 : 0);
    expect(beaconRequests).toBe(injected ? 1 : 0);
    await expect(page.locator('#toast')).not.toContainText('analytics');
  });
}

for (const requiresOptIn of [true, false]) {
  test.describe(`private analytics ${requiresOptIn ? 'opt-in' : 'opt-out'}`, () => {
    test.use({ hasTouch: true, isMobile: true });
    test('presents controls without blocking play', async ({ page }) => {
    const calls = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
    await page.route('**/main.js', async route => {
      const response = await route.fetch();
      const source = (await response.text()).replace('import.meta.env = {',
        'import.meta.env = {"VITE_PRIVATE_ANALYTICS_URL":"https://collector.example.test",');
      await route.fulfill({ response, body: source });
    });
    await page.route('https://collector.example.test/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      const headers = {
        'access-control-allow-origin': 'http://127.0.0.1:5178',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
      };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      calls.push({ path, body: request.postDataJSON() });
      if (path === '/policy') return route.fulfill({ status: 200, headers, json: {
        requires_opt_in: requiresOptIn, notice_url: 'https://example.test/privacy', policy_version: 'v1',
      } });
      if (path === '/prepare') return route.fulfill({ status: 200, headers, json: {
        subject_id: '00000000-0000-4000-8000-000000000001', secret: 'a'.repeat(64),
        game_secret: 'b'.repeat(64), proof: 'c'.repeat(64), issued_at_ms: Date.now(), policy_version: 'v1',
      } });
      return route.fulfill({ status: 204, headers });
    });
    await page.goto('/');
    const banner = page.locator('#private-analytics-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('IP address');
    if (requiresOptIn) {
      expect(calls.map(call => call.path)).toEqual(['/policy']);
      await page.locator('#private-analytics-allow').tap();
      await expect(banner).toBeHidden();
      expect(calls.find(call => call.path === '/register').body.decision).toBe('allow');
      await page.locator('#setup-toggle').click();
      await page.locator('#privacy-button').click();
      await expect(page.locator('#private-analytics-settings a[href="mailto:dragonislesapp@gmail.com"]')).toBeVisible();
      await page.locator('#private-analytics-stop').click();
      await expect(page.locator('#private-analytics-status')).toContainText('off');
    } else {
      await expect.poll(() => calls.some(call => call.path === '/register')).toBe(true);
      expect(calls.find(call => call.path === '/register').body.decision).toBe('default');
      await expect(page.locator('#private-analytics-status')).toContainText('Game reporting is off');
      await expect(banner).toContainText('Game activity is not reported unless you allow it');
      await expect(page.locator('#private-analytics-allow')).toHaveText('Allow game reporting');
      await page.locator('#private-analytics-allow').tap();
      await expect(banner).toBeHidden();
      expect(calls.find(call => call.path === '/visit').body.decision).toBe('allow');
      await page.locator('#setup-toggle').click();
      await page.locator('#privacy-button').click();
      await page.locator('#private-analytics-stop').click();
      await expect(page.locator('#private-analytics-status')).toContainText('off');
    }
    expect(calls.filter(call => call.path === '/withdraw')).toHaveLength(1);
    const before = calls.length;
    await page.reload();
    await expect(page.locator('#private-analytics-banner')).toBeHidden();
    expect(calls).toHaveLength(before);
    });
  });
}

test('shares an opt-out across browser tabs', async ({ context, page }) => {
  const calls = [];
  await context.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await context.route('**/main.js', async route => {
    const response = await route.fetch();
    const source = (await response.text()).replace('import.meta.env = {',
      'import.meta.env = {"VITE_PRIVATE_ANALYTICS_URL":"https://collector.example.test",');
    await route.fulfill({ response, body: source });
  });
  await context.route('https://collector.example.test/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const headers = {
      'access-control-allow-origin': 'http://127.0.0.1:5178',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    calls.push(path);
    if (path === '/policy') return route.fulfill({ status: 200, headers, json: {
      requires_opt_in: false, notice_url: 'https://example.test/privacy', policy_version: 'v1',
    } });
    if (path === '/prepare') return route.fulfill({ status: 200, headers, json: {
      subject_id: '00000000-0000-4000-8000-000000000001', secret: 'a'.repeat(64),
      game_secret: 'b'.repeat(64), proof: 'c'.repeat(64), issued_at_ms: Date.now(), policy_version: 'v1',
    } });
    return route.fulfill({ status: 204, headers });
  });
  await page.goto('/');
  await expect.poll(() => calls.includes('/register')).toBe(true);
  const second = await context.newPage();
  await second.goto('/');
  await expect.poll(() => calls.includes('/visit')).toBe(true);
  await second.locator('#private-analytics-decline').click();
  await expect(second.locator('#private-analytics-banner')).toBeHidden();
  await expect(page.locator('#private-analytics-status')).toHaveText('Private analytics is off for this browser.');
  expect(calls.filter(path => path === '/withdraw')).toHaveLength(1);
  const count = calls.length;
  await page.reload();
  await expect(page.locator('#private-analytics-banner')).toBeHidden();
  expect(calls).toHaveLength(count);
});

test('sends and clears a game credential only after consent', async ({ page }) => {
  const calls = [];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(version => {
    localStorage.setItem('red-dragon-graphics-v1', 'low');
    window.testGameMessages = [];
    window.WebSocket = class {
      static OPEN = 1;
      constructor() {
        this.readyState = 1;
        queueMicrotask(() => {
          this.onopen?.();
          this.onmessage?.({ data: JSON.stringify({ type: 'hello', version, features: ['private-game-analytics-v1'] }) });
        });
      }
      send(data) { window.testGameMessages.push(JSON.parse(data)); }
      close() { this.readyState = 3; }
    };
  }, VERSION);
  await page.route('**/main.js', async route => {
    const response = await route.fetch();
    const source = (await response.text()).replace('import.meta.env = {',
      'import.meta.env = {"VITE_PRIVATE_ANALYTICS_URL":"https://collector.example.test","VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER":"wss://trusted.example.test/ws",');
    await route.fulfill({ response, body: source });
  });
  await page.route('https://collector.example.test/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const headers = {
      'access-control-allow-origin': 'http://127.0.0.1:5178',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    calls.push(path);
    if (path === '/policy') return route.fulfill({ status: 200, headers, json: {
      requires_opt_in: true, notice_url: 'https://example.test/privacy', policy_version: 'v1',
    } });
    if (path === '/prepare') return route.fulfill({ status: 200, headers, json: {
      subject_id: '00000000-0000-4000-8000-000000000001', secret: 'a'.repeat(64),
      game_secret: 'b'.repeat(64), proof: 'c'.repeat(64), issued_at_ms: Date.now(), policy_version: 'v1',
    } });
    return route.fulfill({ status: 204, headers });
  });
  await page.goto('/');
  await expect(page.locator('#private-analytics-banner')).toBeVisible();
  await page.evaluate(() => {
    document.getElementById('server-url').value = 'wss://trusted.example.test/ws';
    document.getElementById('refresh-rooms').click();
  });
  await expect.poll(() => page.evaluate(() => window.testGameMessages.some(message => message.type === 'list'))).toBe(true);
  expect(await page.evaluate(() => window.testGameMessages.filter(message => message.type === 'privateAnalytics'))).toEqual([]);
  await page.locator('#private-analytics-allow').click();
  await expect.poll(() => page.evaluate(() => window.testGameMessages.filter(message => message.type === 'privateAnalytics'))).toEqual([{
    type: 'privateAnalytics', subject: {
      subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'b'.repeat(64),
    },
  }]);
  await page.locator('#private-analytics-stop').evaluate(button => button.click());
  await expect.poll(() => page.evaluate(() => window.testGameMessages.filter(message => message.type === 'privateAnalytics').at(-1)))
    .toEqual({ type: 'privateAnalytics', subject: null });
  await expect.poll(() => calls.filter(path => path === '/withdraw').length).toBe(1);
});
