import { expect, test } from '@playwright/test';

test('loads bot verification only on admission and retries without losing mobile form input', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let scripts = 0;
  let releaseScript;
  const scriptReady = new Promise(resolve => { releaseScript = resolve; });
  let leaveRoom, confirmClosed;
  const roomClosed = new Promise(resolve => { confirmClosed = resolve; });
  const admissions = [];
  await page.routeWebSocket('ws://127.0.0.1:3101/ws', socket => {
    const backend = socket.connectToServer();
    leaveRoom = () => backend.send(JSON.stringify({ type: 'exit' }));
    backend.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'hello') message.features.push('turnstile-v1');
      if (message.type === 'abandoned') confirmClosed();
      socket.send(JSON.stringify(message));
    });
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (['create', 'join'].includes(message.type)) admissions.push(message);
      backend.send(raw);
    });
  });
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async route => {
    scripts++;
    await scriptReady;
    return route.fulfill({ contentType: 'application/javascript', body: `
      let options, attempts = 0;
      window.turnstile = {
        render(container, value) { options = value; return 'widget'; },
        execute() {
          attempts++;
          if (attempts === 1) options['before-interactive-callback']();
          else if (attempts === 2) options['expired-callback']();
          else options.callback('browser-test-token-' + attempts);
        },
        remove() {}
      };
    ` });
  });
  await page.goto('/');
  await page.locator('#setup-toggle').click();
  await page.locator('#refresh-rooms').click();
  await expect(page.locator('#connection')).toHaveClass(/live/);
  expect(scripts).toBe(0);
  await page.locator('#player-name').fill('Verified Commander');
  await page.locator('#room-name').fill('Verified war room');
  await page.locator('#create-button').click();
  await expect(page.locator('#bot-check')).toBeVisible();
  await expect.poll(() => scripts).toBe(1);
  await page.locator('#cancel-bot-check').click();
  await expect(page.locator('#setup-error')).toContainText('cancelled');
  await expect(page.locator('#create-button')).toBeEnabled();
  releaseScript();
  await page.locator('#create-button').click();
  await expect(page.locator('#bot-check-status')).toHaveText('Tick the box below to confirm you are human.');
  await expect(page.locator('#bot-check-status')).toBeInViewport();
  await page.locator('#cancel-bot-check').click();
  await expect(page.locator('#create-button')).toBeEnabled();
  await page.locator('#create-button').click();
  await expect(page.locator('#setup-error')).toContainText('expired');
  await expect(page.locator('#room-name')).toHaveValue('Verified war room');
  await expect(page.locator('#create-button')).toBeEnabled();
  expect(admissions).toHaveLength(0);
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  expect(scripts).toBe(1);
  expect(admissions).toHaveLength(1);
  expect(admissions[0].verificationToken).toBe('browser-test-token-3');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  leaveRoom();
  await roomClosed;
});

test('recovers from a stalled bot check without sending an unverified admission', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let admissions = 0, leaveRoom, confirmClosed;
  const roomClosed = new Promise(resolve => { confirmClosed = resolve; });
  await page.routeWebSocket('ws://127.0.0.1:3101/ws', socket => {
    const backend = socket.connectToServer();
    leaveRoom = () => backend.send(JSON.stringify({ type: 'exit' }));
    backend.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'hello') message.features.push('turnstile-v1');
      if (message.type === 'abandoned') confirmClosed();
      socket.send(JSON.stringify(message));
    });
    socket.onMessage(raw => {
      if (JSON.parse(String(raw)).type === 'create') admissions++;
      backend.send(raw);
    });
  });
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route =>
    route.fulfill({ contentType: 'application/javascript', body: `
      let options, attempts = 0, container;
      window.turnstile = {
        render(element, value) {
          options = value; container = element;
          if (options.appearance === 'always') container.textContent = 'Verification widget';
          return 'widget';
        },
        execute() { if (++attempts > 1) options.callback('browser-test-token'); },
        remove() { container.textContent = ''; }
      };
    ` }));
  await page.goto('/');
  await page.locator('#player-name').fill('Verified Commander');
  await page.locator('#room-name').fill('Verified war room');
  await page.locator('#create-button').click();
  await expect(page.locator('#bot-widget')).toHaveText('Verification widget', { timeout: 10000 });
  await page.clock.fastForward(30000);
  await expect(page.locator('#setup-error')).toContainText('did not respond');
  await expect(page.locator('#create-button')).toBeEnabled();
  expect(admissions).toBe(0);
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  expect(admissions).toBe(1);
  leaveRoom();
  await roomClosed;
});

test('still creates a room through the backup path when the bot check never answers', async ({ page }) => {
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let admission, leaveRoom, confirmClosed;
  const roomClosed = new Promise(resolve => { confirmClosed = resolve; });
  await page.routeWebSocket('ws://127.0.0.1:3101/ws', socket => {
    const backend = socket.connectToServer();
    leaveRoom = () => backend.send(JSON.stringify({ type: 'exit' }));
    backend.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'hello') message.features.push('turnstile-v1', 'turnstile-fallback-v1');
      if (message.type === 'abandoned') confirmClosed();
      socket.send(JSON.stringify(message));
    });
    socket.onMessage(raw => {
      const message = JSON.parse(String(raw));
      if (message.type === 'create') {
        admission = message;
        // The local test server has no bot check, so stand in for its degraded-admission notice.
        socket.send(JSON.stringify({ type: 'warning', code: 'VERIFICATION_DEGRADED', message: 'Bot verification is temporarily unavailable.' }));
      }
      backend.send(raw);
    });
  });
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route =>
    route.fulfill({ contentType: 'application/javascript', body: `
      window.turnstile = { render: element => { element.textContent = 'Verification widget'; return 'widget'; }, execute() {}, remove() {} };
    ` }));
  const logs = [];
  page.on('console', message => logs.push(message.text()));
  await page.goto('/');
  await page.locator('#player-name').fill('Backup Commander');
  await page.locator('#room-name').fill('Backup war room');
  await page.locator('#create-button').click();
  await expect(page.locator('#bot-widget')).toHaveText('Verification widget', { timeout: 30_000 });
  await page.clock.fastForward(15000);
  await expect(page.locator('#lobby')).toBeVisible({ timeout: 30_000 });
  expect(admission).not.toHaveProperty('verificationToken');
  await expect.poll(() => logs.join('\n')).toContain('Bot verification is temporarily unavailable');
  await expect(page.getByText('Bot verification is temporarily unavailable')).toHaveCount(0);
  leaveRoom();
  await roomClosed;
});

test('collapses and restores the mobile welcome panel without losing input', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  const toggle = page.locator('#setup-toggle');
  await expect(toggle).toHaveText('Start');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#setup-content')).toBeHidden();
  await toggle.click();
  await page.locator('#player-name').fill('Commander');
  await toggle.click();
  await expect(toggle).toHaveText('Start');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#setup-content')).toBeHidden();
  await page.setViewportSize({ width: 700, height: 390 });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.locator('#player-name')).toHaveValue('Commander');
  await toggle.click();
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(toggle).toBeHidden();
  await expect(page.locator('#setup-content')).toBeVisible();
  await expect(page.locator('#player-name')).toHaveValue('Commander');
});

test('aligns the mobile war room actions at the top right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.goto('/');
  await page.locator('#setup-toggle').click();
  await page.locator('#player-name').fill('Mobile commander');
  await page.locator('#room-name').fill('Mobile war room');
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page.locator('#computer-ratio')).toHaveValue('1');
  await page.locator('#computer-ratio').selectOption('2');
  await expect.poll(() => page.evaluate(() => window.redDragon.room.computersPerHuman)).toBe(2);
  await page.locator('#map-choice').selectOption('fantasy');
  await expect.poll(() => page.evaluate(() => window.redDragon.room.mapKind)).toBe('fantasy');
  await page.locator('[data-slot="0"][data-field="race"]').selectOption('elf');
  await expect.poll(() => page.evaluate(() => window.redDragon.room.slots[0].race)).toBe('elf');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('#chat-toggle')).toHaveText('🗣️ Chat');
  expect(await page.evaluate(() => {
    const panel = document.querySelector('.lobby-panel').getBoundingClientRect();
    const [chat, invite, exit] = ['#chat-toggle', '#invite-button', '#top-abandon-lobby'].map(selector =>
      document.querySelector(selector).getBoundingClientRect());
    return chat.top === invite.top && invite.top === exit.top && chat.right < invite.left && invite.right < exit.left &&
      exit.right <= panel.right && exit.right > panel.right - 30 && chat.top >= panel.top;
  })).toBe(true);
  await page.locator('#chat-toggle').click();
  await expect(page.locator('#chat-panel')).toBeVisible();
  expect(await page.evaluate(() => {
    const panel = document.querySelector('#chat-panel').getBoundingClientRect();
    return panel.left >= 0 && panel.right <= innerWidth;
  })).toBe(true);
  await page.screenshot({ path: test.info().outputPath('mobile-war-room-chat.png') });
  await page.locator('#chat-message').fill('Ready on mobile');
  await page.locator('#chat-message').press('Enter');
  await expect(page.locator('#chat-log')).toContainText('Ready on mobile');
  await page.locator('#chat-message').press('Escape');
  await expect(page.locator('#countdown-status')).toBeVisible();
  await expect(page.locator('#top-abandon-lobby')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#top-abandon-lobby').click();
  await expect(page.locator('#lobby')).toBeHidden();
});

test('shares Heartlands and Elf choices between multiplayer clients', async ({ browser }) => {
  test.setTimeout(120000);
  const options = { viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' };
  const hostContext = await browser.newContext(options), guestContext = await browser.newContext(options);
  for (const context of [hostContext, guestContext])
    await context.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const host = await hostContext.newPage(), guest = await guestContext.newPage(), errors = [];
  for (const page of [host, guest]) page.on('pageerror', error => errors.push(error.message));
  try {
    await host.goto('/');
    await host.locator('#player-name').fill('Heartlands Host');
    await host.locator('#room-name').fill('Heartlands Multiplayer');
    await host.locator('#create-button').click();
    await expect(host.locator('#lobby')).toBeVisible();
    await host.locator('#map-choice').selectOption('fantasy');
    await expect.poll(() => host.evaluate(() => window.redDragon.room.mapKind)).toBe('fantasy');
    await guest.goto('/');
    await guest.locator('#player-name').fill('Elf Guest');
    await guest.locator('#refresh-rooms').click();
    await guest.locator('.room-choice', { hasText: 'Heartlands Multiplayer' }).click();
    await guest.locator('#join-button').click();
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(guest.locator('#map-choice')).toBeDisabled();
    await expect(guest.locator('#map-choice')).toHaveValue('fantasy');
    await guest.locator('[data-slot="1"][data-field="race"]').selectOption('elf');
    await expect.poll(() => host.evaluate(() => window.redDragon.room.slots[1].race)).toBe('elf');
    await guest.reload();
    await expect.poll(() => host.evaluate(() => window.redDragon.room.slots[1].connected)).toBe(false);
    await expect(guest.locator('#resume-button')).toBeVisible();
    await guest.locator('#resume-button').click();
    await expect(guest.locator('#lobby')).toBeVisible();
    await expect(guest.locator('#map-choice')).toHaveValue('fantasy');
    await expect(guest.locator('[data-slot="1"][data-field="race"]')).toHaveValue('elf');
    await guest.locator('#top-ready-button').click();
    await expect.poll(() => host.evaluate(() => window.redDragon.room.slots[1].ready)).toBe(true);
    await host.locator('#start-button').click();
    await Promise.all([expect(host.locator('#hud')).toBeVisible({ timeout: 30000 }), expect(guest.locator('#hud')).toBeVisible({ timeout: 30000 })]);
    for (const page of [host, guest]) {
      await page.waitForFunction(() => window.redDragon.state?.tick > 0 && !window.redDragon.room.paused);
      expect(await page.evaluate(() => ({
        map: window.redDragon.state.map.kind,
        races: window.redDragon.state.players.slice(0, 2).map(player => player.race),
      }))).toEqual({ map: 'fantasy', races: ['human', 'elf'] });
    }
    expect(errors).toEqual([]);
  } finally {
    await guestContext.close();
    await hostContext.close();
  }
});

test('discovers and joins a password-protected island room without entering a code', async ({ browser }) => {
  test.setTimeout(120000);
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const host = await context.newPage();
  const guestContext = await browser.newContext({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
  await guestContext.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const guest = await guestContext.newPage();
  const errors = [];
  for (const page of [host, guest]) page.on('pageerror', error => errors.push(error.message));
  await host.goto('/');
  await host.locator('#player-name').fill('Harbor Host');
  await host.locator('#room-name').fill('Dragon Harbor');
  await host.locator('#host-password').fill('swordfish');
  await host.locator('#create-button').click();
  await expect(host.locator('#lobby')).toBeVisible();
  await guest.goto('/');
  await guest.locator('#player-name').fill('Guest Commander');
  await guest.locator('#refresh-rooms').click();
  const room = guest.locator('.room-choice', { hasText: 'Dragon Harbor' });
  await expect(room).toContainText('Host: Harbor Host');
  await expect(room).toContainText('Password');
  await room.click();
  await guest.locator('#join-password').fill('swordfish');
  await guest.locator('#join-button').click();
  await expect(guest.locator('#lobby')).toBeVisible();
  await expect(host.locator('#computer-ratio')).toHaveValue('1');
  await expect(guest.locator('#computer-ratio')).toBeDisabled();
  await expect(host.locator('details[data-island]')).toHaveCount(0);
  await host.locator('#computer-ratio').selectOption('2');
  await expect(guest.locator('#computer-ratio')).toHaveValue('2');
  await host.locator('#computer-ratio').selectOption('1');
  await expect(guest.locator('#computer-ratio')).toHaveValue('1');
  await expect(guest.locator('[data-slot="1"][data-field="team"]')).toBeDisabled();
  await host.locator('[data-slot="1"][data-field="team"]').selectOption('0');
  await expect(guest.locator('[data-slot="1"][data-field="team"]')).toHaveValue('0');
  await expect(host.locator('#chat-toggle')).toHaveText('🗣️ Chat');
  expect(await host.locator('#chat').evaluate(element => element.closest('.lobby-panel') !== null)).toBe(true);
  expect(await host.evaluate(() => {
    const panel = document.querySelector('.lobby-panel').getBoundingClientRect();
    const [chat, invite, exit] = ['#chat-toggle', '#invite-button', '#top-abandon-lobby'].map(selector =>
      document.querySelector(selector).getBoundingClientRect());
    return chat.top === invite.top && invite.top === exit.top && chat.right < invite.left && invite.right < exit.left &&
      exit.right <= panel.right && exit.right > panel.right - 40 && chat.top >= panel.top;
  })).toBe(true);
  await host.locator('#chat-toggle').click();
  await host.locator('#chat-channel').selectOption('allies');
  await host.locator('#chat-message').fill('<b>Ready?</b>');
  await host.locator('#chat-message').press('Enter');
  await guest.locator('#chat-toggle').click();
  await expect(guest.locator('#chat-log')).toContainText('[Allies] Harbor Host: <b>Ready?</b>');
  await expect(guest.locator('#chat-log b')).toHaveCount(0);
  await guest.locator('#chat-message').press('Escape');
  await host.locator('#chat-message').press('Escape');
  await host.evaluate(() => { window.originalRatioControl = document.querySelector('#computer-ratio'); });
  await expect(guest.locator('#countdown-status')).toHaveText('Countdown not active.');
  await guest.locator('#top-ready-button').click();
  await expect(host.locator('[data-slot="1"][data-field="controller"]').locator('..').locator('..').locator('.slot-status')).toContainText('Ready');
  expect(await host.evaluate(() => window.originalRatioControl === document.querySelector('#computer-ratio'))).toBe(true);
  await expect(host.locator('#ready-button')).toBeHidden();
  await expect(host.locator('#top-ready-button')).toBeHidden();
  await expect(host.locator('#countdown-status')).toContainText('Setting sail in');
  await expect(guest.locator('#ready-button')).toHaveText('Unready');
  await expect(guest.locator('#top-ready-button')).toHaveText('Unready');
  await guest.locator('#ready-button').click();
  await expect(guest.locator('#top-ready-button')).toHaveText('Ready');
  await host.locator('#start-button').click();
  await Promise.all([expect(host.locator('#hud')).toBeVisible({ timeout: 30000 }), expect(guest.locator('#hud')).toBeVisible({ timeout: 30000 })]);
  await expect(host.locator('#chat-toggle')).toBeVisible();
  expect(await host.locator('#chat').evaluate(element => element.parentElement === document.body)).toBe(true);
  await guest.locator('#chat-toggle').click();
  await guest.locator('#chat-message').fill('Battle ready');
  await guest.locator('#chat-message').press('Enter');
  await expect(host.locator('#chat-log')).toContainText('Guest Commander: Battle ready');
  await guest.locator('#chat-message').press('Escape');
  await Promise.all([host.waitForFunction(() => window.redDragon.state?.tick > 0),
    guest.waitForFunction(() => window.redDragon.state?.tick > 0)]);
  const players = await host.evaluate(() => ({
    players: window.redDragon.state.players.length,
    islands: window.redDragon.state.map.islands.length,
  }));
  expect(players).toEqual({ players: 4, islands: 2 });
  expect(await host.evaluate(() => window.redDragon.state.players.slice(0, 2).map(player => player.team))).toEqual([0, 0]);
  expect(errors).toEqual([]);
  await guestContext.close();
  await context.close();
});
