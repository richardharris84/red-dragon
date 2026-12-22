import { test, expect } from '@playwright/test';

function watchErrors(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /THREE.WebGLProgram|shader error|Error creating WebGL context/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}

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
    const worker = window.redDragon.state.entities.find(e => e.owner === window.redDragon.state.you && e.kind === 'worker');
    return window.redDragon.screenPoint(worker.id);
  });
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Wayfarer');
}
test('AI-textured dragon renders as a complete animated 3D preview', async ({ page }) => {
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 960, height: 720 });
  await page.route('**/dragon-preview', route => route.fulfill({
    contentType: 'text/html',
    body: `<html><body style="margin:0"><div id="preview" style="width:100vw;height:100vh"></div>
      <script type="module">
        import { Battlefield } from '/scene.js';
        window.renderErrors = [];
        const scene = new Battlefield(document.getElementById('preview'), message => window.renderErrors.push(message));
        scene.target.set(48, 0, 39); scene.zoom = 19; scene.quality('low');
        window.dragonPreview = scene;
      </script></body></html>`,
  }));
  await page.goto('/dragon-preview');
  await page.waitForFunction(() => {
    let loaded = false;
    window.dragonPreview?.models.get(-10)?.traverse(mesh => { if (mesh.material?.map?.image?.naturalWidth === 512) loaded = true; });
    return loaded && window.dragonPreview.performance().triangles > 0;
  });
  expect(await page.evaluate(() => window.renderErrors)).toEqual([]);
  expect(errors).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('dragon-preview.png') });
  console.log('Dragon preview geometry:', await page.evaluate(() => window.dragonPreview.performance()));
});
test('desktop playable economy, hero controls and refresh reconnection', async ({ page }) => {
  const errors = watchErrors(page);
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
  await page.locator('#menu-button').click();
  await page.locator('#sound-button').click();
  await expect(page.locator('#sound-button')).toHaveText('Mute sound and ambience');
  await page.locator('#sound-button').click();
  await expect(page.locator('#sound-button')).toHaveText('Enable sound and sea ambience');
  await page.locator('#close-menu').click();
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
  const page = await context.newPage(), errors = watchErrors(page);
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

test('three human commanders reconnect across desktop and touch in 2v1', async ({ page: host, browser }) => {
  const mobileOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
  const mobile = await browser.newContext(mobileOptions), allyContext = await browser.newContext({ viewport: { width: 960, height: 720 } });
  const guest = await mobile.newPage(), ally = await allyContext.newPage();
  const errors = [watchErrors(host), watchErrors(guest), watchErrors(ally)];
  await host.goto('/');
  await host.locator('#player-name').fill('Host');
  await host.locator('#mode').selectOption('teams');
  await host.locator('#create-button').click();
  await expect(host.locator('#lobby')).toBeVisible();
  const code = await host.locator('#lobby-code').textContent();
  for (const [page, name] of [[guest, 'Touch commander'], [ally, 'Ally']]) {
    await page.goto('/');
    await page.locator('#player-name').fill(name);
    await page.locator('#room-code').fill(code);
    await page.locator('#join-button').click();
    await expect(page.locator('#lobby')).toBeVisible();
  }
  for (const page of [host, guest, ally]) {
    await page.locator('#ready-button').click();
    await expect(page.locator('#ready-button')).toHaveText('Unready');
  }
  await host.locator('#start-button').click();
  for (const page of [host, guest, ally]) {
    await expect(page.locator('#hud')).toBeVisible();
    await page.waitForFunction(() => window.redDragon?.state?.tick > 0 && !window.redDragon.room.paused);
  }
  expect(await guest.evaluate(() => window.redDragon.state.players.map(player => player.team))).toEqual([0, 1, 1]);
  await guest.locator('[data-quick="workers"]').tap();
  await expect(guest.locator('#selection-summary h3')).toContainText('Wayfarer');
  await guest.locator('[data-quick="command"]').tap();
  const mine = await guest.evaluate(() => window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.kind === 'gold').id));
  await guest.touchscreen.tap(mine.x, mine.y);
  await guest.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 1 && e.kind === 'worker' && e.order?.action === 'gather'));
  const storageState = await mobile.storageState();
  await mobile.close();
  await expect(host.locator('#battle-banner')).toContainText('Waiting for Touch commander');
  const pausedTick = await host.evaluate(() => window.redDragon.state.tick);
  const returning = await browser.newContext({ ...mobileOptions, storageState });
  const rejoined = await returning.newPage();
  errors.push(watchErrors(rejoined));
  await rejoined.goto('/');
  await rejoined.locator('#resume-button').tap();
  await expect(rejoined.locator('#hud')).toBeVisible();
  await host.waitForFunction(tick => !window.redDragon.room.paused && window.redDragon.state.tick > tick, pausedTick);
  expect(await rejoined.evaluate(() => window.redDragon.state.you)).toBe(1);
  await expect(host.locator('#battle-banner')).toBeHidden();
  expect(errors.flat()).toEqual([]);
  await Promise.all([returning.close(), allyContext.close()]);
});
