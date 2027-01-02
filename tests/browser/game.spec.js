import { test, expect } from '@playwright/test';

function watchErrors(page) {
  const errors = [], pending = new Set();
  page.on('request', request => pending.add(request.url()));
  page.on('requestfinished', request => pending.delete(request.url()));
  page.on('requestfailed', request => pending.delete(request.url()));
  page.on('close', () => { if (pending.size) console.log('Requests pending at close:', [...pending]); });
  page.on('pageerror', error => { errors.push(error.message); console.error('Browser error:', error.message); });
  page.on('console', message => {
    if (message.type() === 'error' && /THREE.WebGLProgram|shader error|Error creating WebGL context/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}

async function openGame(page, { skipOpening = true } = {}) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test-low-graphics-initialized')) return;
    localStorage.setItem('red-dragon-graphics-v1', 'low');
    sessionStorage.setItem('test-low-graphics-initialized', 'true');
  });
  await page.goto('/', { waitUntil: 'load' });
  await page.locator('#opening:not([hidden]), #welcome:not([hidden])').first().waitFor();
  if (skipOpening && await page.locator('#opening').isVisible()) await page.locator('#skip-opening').click();
  if (await page.locator('#setup-toggle').isVisible() && await page.locator('#setup-content').isHidden())
    await page.locator('#setup-toggle').click();
  if (await page.locator('#quality').isVisible() && await page.locator('#quality').inputValue() !== 'low')
    await page.locator('#quality').selectOption('low');
}
async function expectHeaderFits(page) {
  await expect(page.locator('#author-credit')).toBeVisible();
  expect(await page.evaluate(() => {
    const header = document.querySelector('#topbar').getBoundingClientRect();
    const boxes = ['.branding', '#resources', '.top-actions'].map(selector => document.querySelector(selector))
      .filter(element => element.getClientRects().length).map(element => element.getBoundingClientRect());
    const overlap = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return boxes.every((box, i) => box.left >= 0 && box.right <= innerWidth && box.top >= header.top && box.bottom <= header.bottom &&
      boxes.slice(i + 1).every(other => !overlap(box, other)));
  })).toBe(true);
}
async function expectLowGraphicsBudget(page) {
  const sample = await page.evaluate(() => window.redDragon.performance());
  expect(sample.drawingWidth * sample.drawingHeight).toBeLessThanOrEqual(512 * 288);
  expect(sample.pixelRatio).toBeLessThanOrEqual(1);
  console.log('Low graphics frame sample:', sample);
}
test('opens Getting Started from the top navigation before Story', async ({ page }) => {
  await openGame(page);
  await expect(page.locator('#x-room-notice')).toBeVisible();
  await expect(page.locator('#x-room-notice')).toContainText('Use a password to exclude your room');
  await expect(page.locator('#create-button')).toHaveAttribute('aria-describedby', 'x-room-notice');
  await page.locator('#privacy-button').click();
  await expect(page.locator('#privacy')).toContainText('Password-protected rooms are not announced');
  await page.locator('#close-privacy').click();
  const topActions = page.locator('#topbar .top-actions');
  await expect(topActions.locator('button').nth(0)).toHaveText('Getting Started');
  await expect(topActions.locator('button').nth(1)).toHaveText('Story');
  await expect(topActions.getByRole('link', { name: 'Follow Red Dragon Isles on X' })).toHaveAttribute('href', 'https://x.com/dragonislesapp');
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await expectHeaderFits(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#help-button')).toBeHidden();
  await page.locator('#menu-button').click();
  await page.locator('#menu-help-button').click();
  await expect(page.locator('#help')).toBeVisible();
  await page.locator('#close-help').click();
  await page.locator('#getting-started-button').click();
  await expect(page.locator('#getting-started')).toBeVisible();
  await expect(page.locator('#getting-started-list > li')).toHaveCount(6);
});
async function createSolo(page, mode = 'ffa', twoComputers = false, beforeCreate = null) {
  await openGame(page);
  if (beforeCreate) await beforeCreate();
  await page.locator('#player-name').fill('Playtester');
  await page.locator('#room-name').fill('Playtester room');
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await expect(page.locator('#slots > .island-slot')).toHaveCount(4);
  if (mode === 'teams' || twoComputers) {
    await page.locator('#computer-ratio').selectOption('2');
    await page.waitForFunction(() => window.redDragon?.room?.computersPerHuman === 2);
  }
  await expect(page.locator('#countdown-status')).toContainText('Setting sail in');
  await page.locator('#start-button').click();
  await expect(page.locator('#hud')).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => window.redDragon?.state?.tick > 0 && !window.redDragon.room.paused);
}
test('tracks a Peasant while playing with the Getting Started walkthrough open', async ({ page }) => {
  test.setTimeout(90000);
  const errors = watchErrors(page);
  await createSolo(page);
  await page.locator('#menu-button').click();
  await page.locator('#getting-started-menu').click();
  await expect(page.locator('#getting-started')).toBeVisible();
  await expect(page.locator('#getting-started-list > li')).toHaveCount(6);
  await expect(page.locator('#getting-started-summary')).toContainText('0 of 6');
  await expect(page.locator('#getting-started-list')).toContainText('Collect 1000 Gold');
  await expect(page.locator('#getting-started-list')).toContainText('Create 3 Peasants');
  await expect(page.locator('#getting-started-list')).toContainText('Build an Armory');
  await expect(page.locator('#getting-started-list')).toContainText('Build a House');
  await expect(page.locator('#getting-started-list')).toContainText('Add 2 units to your Army');
  const keep = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(e => e.owner === state.you && e.kind === 'keep').id);
  });
  await page.mouse.click(keep.x, keep.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Hearthhold');
  await page.locator('[data-action="train:worker"]').click();
  await expect(page.locator('#getting-started-list > li').nth(2)).toContainText('1/3', { timeout: 30000 });
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.locator('#getting-started').evaluate(element => {
      const box = element.getBoundingClientRect();
      const obstacles = ['#hud', '#touch-controls', '#chat-toggle'].map(selector => document.querySelector(selector).getBoundingClientRect());
      const overlaps = other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && obstacles.every(other => !overlaps(other));
    })).toBe(true);
  }
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.locator('#getting-started-reset').click();
  await expect(page.locator('#getting-started-summary')).toContainText('0 of 6');
  await expect(page.locator('#getting-started-list > li').nth(2)).toContainText('0/3');
  await page.locator('#getting-started-close').click();
  await expect(page.locator('#getting-started')).toBeHidden();
  expect(errors).toEqual([]);
});
test('starts Heartlands with a selectable Elf race', async ({ page }) => {
  const errors = watchErrors(page);
  await openGame(page);
  await page.locator('#player-name').fill('Elf Commander');
  await page.locator('#room-name').fill('Heartlands Battle');
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await page.locator('#map-choice').selectOption('fantasy');
  await page.waitForFunction(() => window.redDragon.room?.mapKind === 'fantasy');
  await page.locator('[data-slot="0"][data-field="race"]').selectOption('elf');
  await page.waitForFunction(() => window.redDragon.room?.slots[0].race === 'elf');
  await page.locator('#start-button').click();
  await expect(page.locator('#hud')).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => window.redDragon?.state?.tick > 0 && !window.redDragon.room.paused);
  expect(await page.evaluate(() => ({
    map: window.redDragon.state.map.kind,
    race: window.redDragon.state.players[window.redDragon.state.you].race,
  }))).toEqual({ map: 'fantasy', race: 'elf' });
  expect(errors).toEqual([]);
});
async function selectWorker(page, touch = false) {
  const point = await page.evaluate(() => {
    const worker = window.redDragon.state.entities.find(e => e.owner === window.redDragon.state.you && e.kind === 'worker');
    return window.redDragon.screenPoint(worker.id);
  });
  if (touch) await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Peasant');
}
async function expectChatClearOfHud(page) {
  expect(await page.evaluate(() => {
    const hud = document.querySelector('#hud').getBoundingClientRect();
    return ['#chat-toggle', '#chat-panel'].map(selector => document.querySelector(selector))
      .filter(element => element.getClientRects().length).every(element => {
        const box = element.getBoundingClientRect();
        return box.right <= hud.left || box.left >= hud.right || box.bottom <= hud.top || box.top >= hud.bottom;
      });
  })).toBe(true);
}
async function resourcePoint(page, kind = 'gold') {
  let point;
  await expect.poll(async () => {
    point = await page.evaluate(kind => {
      const { state, screenPoint } = window.redDragon;
      const worker = state.entities.find(e => e.owner === state.you && e.kind === 'worker');
      const distance = e => Math.hypot(e.x - worker.x, e.z - worker.z);
      const canvas = document.querySelector('#world canvas');
      return state.entities.filter(e => e.type === 'resource' && e.kind === kind)
        .sort((a, b) => distance(a) - distance(b)).map(e => screenPoint(e.id))
        .find(p => p.visible && document.elementFromPoint(p.x, p.y) === canvas) || null;
    }, kind);
    return point;
  }, { message: `No ${kind} resource is accessible on screen`, timeout: 30000 }).not.toBeNull();
  return point;
}
async function panToNearestGold(page, touch = true) {
  const mineLocation = await page.evaluate(() => {
    const { state } = window.redDragon;
    const worker = state.entities.find(e => e.owner === state.you && e.kind === 'worker');
    const mine = state.entities.filter(e => e.type === 'resource' && e.kind === 'gold')
      .sort((a, b) => Math.hypot(a.x - worker.x, a.z - worker.z) - Math.hypot(b.x - worker.x, b.z - worker.z))[0];
    return { id: mine.id, x: mine.x / state.map.width, y: mine.z / state.map.height };
  });
  if (touch) await page.locator('#touch-controls [data-quick="map"]').tap();
  const minimap = page.locator('#minimap');
  await expect(minimap).toBeVisible();
  const mapBounds = await minimap.boundingBox();
  const position = { x: mineLocation.x * mapBounds.width, y: mineLocation.y * mapBounds.height };
  if (touch) {
    await minimap.tap({ position });
    await page.locator('#touch-controls [data-quick="map"]').tap();
  } else {
    await minimap.click({ position });
    await page.waitForFunction(id => {
      const point = window.redDragon.screenPoint(id);
      const rect = document.querySelector('#world canvas').getBoundingClientRect();
      const zone = Math.min(64, rect.width * 0.12, rect.height * 0.12);
      return point?.visible && point.x > rect.left + zone && point.x < rect.right - zone &&
        point.y > rect.top + zone && point.y < rect.bottom - zone;
    }, mineLocation.id);
  }
}
test('production progress, battlefield edge panning and match exit work together', async ({ page }) => {
  test.setTimeout(120000);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createSolo(page);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => {
      const hud = document.querySelector('#hud').getBoundingClientRect();
      const minimap = document.querySelector('#minimap').getBoundingClientRect();
      const world = document.querySelector('#world').getBoundingClientRect();
      return {
        height: hud.height, mapWidth: minimap.width, mapHeight: minimap.height,
        mapFits: minimap.left >= hud.left && minimap.right <= hud.right && minimap.top >= hud.top && minimap.bottom <= hud.bottom,
        worldMeetsPanel: Math.abs(world.bottom - hud.top) < 1,
      };
    })).toEqual({ height: 190, mapWidth: 150, mapHeight: 150, mapFits: true, worldMeetsPanel: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const initialCamera = await page.evaluate(() => {
    const camera = window.redDragon.presentation().camera;
    return { x: camera[0], z: camera[2] - camera[1] / 1.15 * 0.9 };
  });
  const mapSize = await page.evaluate(() => ({ width: window.redDragon.state.map.width, height: window.redDragon.state.map.height }));
  const minimap = page.locator('#minimap');
  const moveCamera = async (x, z) => {
    const box = await minimap.boundingBox();
    await minimap.click({ position: { x: Math.max(2, Math.min(box.width - 2, x / mapSize.width * box.width)), y: Math.max(2, Math.min(box.height - 2, z / mapSize.height * box.height)) } });
    await page.waitForTimeout(300);
  };
  const resourceLocation = await page.evaluate(() => {
    const { state } = window.redDragon;
    const worker = state.entities.find(e => e.owner === state.you && e.kind === 'worker');
    const resource = state.entities.filter(e => e.type === 'resource' && e.kind === 'gold' && !e.remembered)
      .sort((a, b) => Math.hypot(a.x - worker.x, a.z - worker.z) - Math.hypot(b.x - worker.x, b.z - worker.z))[0];
    return { id: resource.id, x: resource.x, z: resource.z };
  });
  await selectWorker(page);
  let resourceEdge = null;
  for (const offset of [-15, 15, -20, 20, -25, 25, -30, 30, -35, 35, -40, 40, -45, 45]) {
    await moveCamera(resourceLocation.x + offset, resourceLocation.z);
    resourceEdge = await page.evaluate(id => {
      const { state, screenPoint, presentation } = window.redDragon;
      const canvas = document.querySelector('#world canvas'), rect = canvas.getBoundingClientRect();
      const zone = Math.min(64, rect.width * 0.12, rect.height * 0.12);
      const cameraX = presentation().camera[0];
      for (const resource of state.entities.filter(e => e.id === id && !e.remembered)) {
        const point = screenPoint(resource.id);
        const x = point.x - rect.left, y = point.y - rect.top;
        const direction = x > 24 && x < zone - 5 && cameraX > 15 ? -1 :
          x < rect.width - 24 && x > rect.width - zone + 5 && cameraX < state.map.width - 15 ? 1 : 0;
        if (!point.visible || !direction || y < 24 || y > rect.height - 24 ||
          document.elementFromPoint(point.x, point.y) !== canvas) continue;
        canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: point.x, clientY: point.y }));
        if (document.querySelector('#resource-info strong')?.textContent === 'Gold deposit') return { id: resource.id, direction, cameraX };
      }
      return null;
    }, resourceLocation.id);
    if (resourceEdge) break;
  }
  expect(resourceEdge, 'A visible resource should be available in the edge-scroll zone').not.toBeNull();
  await expect.poll(async () => {
    const cameraX = await page.evaluate(() => window.redDragon.presentation().camera[0]);
    return (cameraX - resourceEdge.cameraX) * resourceEdge.direction;
  }).toBeGreaterThan(1);
  const battlefield = await page.locator('#world canvas').boundingBox();
  await page.mouse.move(battlefield.x + battlefield.width / 2, battlefield.y + battlefield.height / 2);
  const movedResource = await page.evaluate(id => window.redDragon.screenPoint(id), resourceEdge.id);
  expect(movedResource.visible).toBe(true);
  await page.mouse.click(movedResource.x, movedResource.y, { button: 'right' });
  await page.waitForFunction(id => window.redDragon.state.entities.some(e =>
    e.owner === window.redDragon.state.you && e.kind === 'worker' && e.order?.action === 'gather' && e.order.target === id), resourceEdge.id);
  await moveCamera(initialCamera.x, initialCamera.z);
  const keep = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(entity => entity.owner === state.you && entity.kind === 'keep').id);
  });
  await page.mouse.click(keep.x, keep.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Hearthhold');
  const heroPoint = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(e => e.owner === state.you && e.kind === 'hero').id);
  });
  expect(heroPoint.visible).toBe(true);
  await page.locator('[data-action="rally"]').click();
  await page.mouse.click(heroPoint.x, heroPoint.y);
  await expect.poll(() => page.evaluate(() => {
    const { state } = window.redDragon;
    return state.entities.find(e => e.owner === state.you && e.kind === 'keep')?.rally;
  })).toEqual(expect.objectContaining({ x: expect.any(Number), z: expect.any(Number) }));
  await page.locator('[data-action="train:worker"]').click();
  await page.locator('[data-action="train:worker"]').click();
  const progress = page.getByRole('progressbar', { name: 'Peasant training progress' });
  await expect(progress).toBeVisible();
  await expect(page.locator('#selection-summary')).toContainText(/Peasant \d+s/);
  const firstValue = Number(await progress.getAttribute('value'));
  await expect.poll(async () => Number(await progress.getAttribute('value'))).toBeGreaterThan(firstValue);
  expect(Number(await progress.getAttribute('max'))).toBe(6);
  expect(await page.evaluate(() => {
    const panel = document.querySelector('.command-panel').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('#commands button')].map(button => button.getBoundingClientRect());
    return buttons.length > 0 && buttons.every((box, i) => box.left >= panel.left && box.right <= panel.right &&
      box.top >= panel.top && box.bottom <= panel.bottom && buttons.slice(i + 1).every(other =>
        box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom));
  })).toBe(true);
  await page.locator('#desktop-controls [data-quick="hero"]').click();
  await expect(progress).toHaveCount(0);
  await page.locator('[data-action="move"]').click();
  const marchPoint = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(e => e.owner === state.you && e.kind === 'keep').id);
  });
  await page.mouse.click(marchPoint.x, marchPoint.y);
  await page.waitForFunction(() => window.redDragon.state.entities.some(e =>
    e.owner === window.redDragon.state.you && e.kind === 'hero' && e.order?.action === 'move'));

  const canvas = await page.locator('#world canvas').boundingBox();
  const center = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
  const beforeDrag = await page.evaluate(() => window.redDragon.presentation().camera[0]);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(center.x + 80, center.y, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => page.evaluate(() => window.redDragon.presentation().camera[0])).toBeLessThan(beforeDrag - 1);
  await expect(page.locator('#selection-summary h3')).toContainText('Ashwarden');
  await page.locator('#desktop-controls [data-quick="hero"]').click();
  const point = () => page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(entity => entity.owner === state.you && entity.kind === 'keep').id);
  });
  for (const [x, y, axis, sign] of [
    [canvas.x + 5, center.y, 'x', 1], [canvas.x + canvas.width - 5, center.y, 'x', -1],
    [center.x, canvas.y + 5, 'y', 1], [center.x, 5, 'y', 1],
    [center.x, canvas.y + canvas.height - 5, 'y', -1],
  ]) {
    await page.mouse.move(center.x, center.y);
    const before = await point();
    await page.mouse.move(x, y);
    await expect.poll(async () => ((await point())[axis] - before[axis]) * sign).toBeGreaterThan(10);
  }
  await page.mouse.move(center.x, center.y);
  const menu = await page.locator('#menu-button').boundingBox();
  await page.mouse.move(menu.x + menu.width / 2, menu.y + menu.height / 2);
  await page.waitForTimeout(200);
  const stopped = await page.evaluate(() => window.redDragon.presentation().camera);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.redDragon.presentation().camera)).toEqual(stopped);
  const panelLabel = await page.locator('.command-panel .panel-label').boundingBox();
  await page.mouse.move(panelLabel.x + 5, panelLabel.y + 5);
  await page.waitForTimeout(200);
  const overPanel = await page.evaluate(() => window.redDragon.presentation().camera);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.redDragon.presentation().camera)).toEqual(overPanel);
  await moveCamera(mapSize.width / 2, mapSize.height / 2);
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, -1000);
  const zone = Math.min(64, canvas.width * 0.12, canvas.height * 0.12);
  const start = await page.evaluate(() => ({ x: window.redDragon.presentation().camera[0], time: performance.now() }));
  await page.mouse.move(canvas.x + zone / 2, center.y);
  await page.waitForTimeout(1000);
  const finish = await page.evaluate(() => ({ x: window.redDragon.presentation().camera[0], time: performance.now() }));
  await page.mouse.move(center.x, center.y);
  const speed = (start.x - finish.x) / ((finish.time - start.time) / 1000);
  expect(speed).toBeGreaterThan(3);
  expect(speed).toBeLessThan(25);
  await page.locator('#menu-button').click();
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#abandon-button').click();
  await expect(page.locator('#hud')).toBeVisible();
  await page.locator('#menu-button').click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#abandon-button').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#hud')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('red-dragon-session-v1'))).toBeNull();
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  expect(errors).toEqual([]);
});
test('shows loading feedback until the game initializes', async ({ page }) => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/main.js', async route => { await blocked; await route.continue(); });
  const navigation = page.goto('/', { waitUntil: 'load' });
  try {
    await expect(page.locator('#loading')).toBeVisible();
    await expect(page.locator('#loading-message')).toHaveText('Preparing the game...');
  } finally { release(); }
  await navigation;
  await expect(page.locator('#loading')).toBeHidden();
});

test('desktop shortcuts cycle idle peasants and Ctrl-click selects visible matching units', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1200, height: 800 });
  await createSolo(page);
  const idle = page.locator('#idle-worker');
  await expect(idle).toBeEnabled();
  await idle.click();
  const first = await page.locator('#selection-list [data-select]').first().getAttribute('data-select');
  await idle.click();
  const second = await page.locator('#selection-list [data-select]').first().getAttribute('data-select');
  expect(second).not.toBe(first);
  const expected = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return state.entities.filter(e => e.owner === state.you && e.kind === 'worker' && screenPoint(e.id).visible).map(e => String(e.id));
  });
  const point = await page.evaluate(id => window.redDragon.screenPoint(Number(id)), second);
  await page.keyboard.down('Control');
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up('Control');
  await expect.poll(async () => page.locator('#selection-list [data-select]').evaluateAll(nodes => nodes.map(node => node.dataset.select))).toEqual(expected);
  await page.locator('#desktop-controls [data-quick="hero"]').click();
  await expect(page.locator('#selection-summary h3')).not.toContainText('Peasant');
});

test('opening battle lasts ten seconds, shows the formation and arrows, and supports skipping and reduced motion', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 960, height: 720 });
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    window.openingTimes = [];
    window.openingSamples = [];
    window.meleeGaps = [];
    window.arrowSamples = [];
    const opening = document.querySelector('#opening');
    new MutationObserver(() => window.openingTimes.push(performance.now())).observe(opening, { attributes: true, attributeFilter: ['hidden'] });
    const sample = () => {
      const presentation = window.redDragon?.presentation();
      const positions = presentation?.openingPositions;
      if (positions?.length) {
        window.openingSamples.push(positions[0].z);
        const guards = positions.filter(unit => unit.kind === 'guard' && unit.x === 48);
        if (guards.length === 2) window.meleeGaps.push(Math.abs(guards[0].z - guards[1].z));
      }
      if (presentation?.openingArrows[0]?.visible) window.arrowSamples.push(presentation.openingArrows[0].z);
      if (!window.openingTimes[1]) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
  await openGame(page, { skipOpening: false });
  await expect(page.locator('#opening')).toBeVisible();
  expect(await page.evaluate(() => window.redDragon.presentation().traderVisibility)).toEqual([false]);
  const first = await page.evaluate(() => window.redDragon.presentation().openingPositions);
  for (const team of [0, 1]) {
    const units = first.filter(unit => unit.team === team);
    expect(units.filter(unit => unit.kind === 'guard')).toHaveLength(5);
    expect(units.filter(unit => unit.kind === 'ranger')).toHaveLength(2);
    const mage = units.find(unit => unit.archetype === 'mage');
    expect(mage.x).toBe(48);
    expect(units.filter(unit => unit.kind === 'ranger').map(unit => unit.x)).toEqual([42, 54]);
    expect(units.filter(unit => unit.kind === 'guard').every(unit => team === 0 ? unit.z > mage.z : unit.z < mage.z)).toBe(true);
  }
  await page.waitForFunction(() => window.redDragon.presentation().openingArrows.some(arrow => arrow.visible));
  await page.screenshot({ path: test.info().outputPath('opening-battle.png') });
  await expect(page.locator('#welcome')).toBeVisible({ timeout: 14000 });
  const samples = await page.evaluate(() => window.openingSamples);
  expect(samples.length).toBeGreaterThan(1);
  expect(Math.max(...samples)).toBeGreaterThan(Math.min(...samples));
  const meleeGaps = await page.evaluate(() => window.meleeGaps);
  expect(Math.min(...meleeGaps)).toBeGreaterThanOrEqual(1.4);
  expect(Math.min(...meleeGaps)).toBeLessThan(2);
  const arrows = await page.evaluate(() => window.arrowSamples);
  expect(arrows.length).toBeGreaterThan(1);
  expect(Math.max(...arrows) - Math.min(...arrows)).toBeGreaterThan(2);
  const duration = await page.evaluate(() => window.openingTimes[1] - window.openingTimes[0]);
  expect(duration).toBeGreaterThanOrEqual(9900);
  expect(duration).toBeLessThan(14000);
  expect(await page.evaluate(() => window.redDragon.presentation().mode)).toBe('intro');
  expect(await page.evaluate(() => window.redDragon.presentation().traderVisibility)).toEqual([true]);
  await page.reload();
  await expect(page.locator('#opening')).toBeVisible();
  await page.locator('#skip-opening').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.locator('#opening')).toBeHidden();
  await expect(page.locator('#welcome')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.reload();
  await expect(page.locator('#opening')).toBeVisible();
  await page.waitForFunction(() => window.redDragon.presentation().openingPositions.length === 16 &&
    window.redDragon.presentation().camera[1] > 25);
  const portrait = await page.evaluate(() => window.redDragon.presentation().openingPositions);
  expect(portrait.every(unit => Math.abs(unit.screen[0]) < 0.9 && Math.abs(unit.screen[1]) < 0.9)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('opening-battle-mobile.png') });
});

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
  await page.goto('/dragon-preview', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => {
    let loaded = false;
    window.dragonPreview?.models.get(-10)?.traverse(mesh => { if (mesh.material?.map?.image?.naturalWidth === 512) loaded = true; });
    return loaded && window.dragonPreview.performance().triangles > 0;
  });
  expect(await page.evaluate(() => window.renderErrors)).toEqual([]);
  expect(errors).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('dragon-preview.png') });
  const previewSample = await page.evaluate(() => window.dragonPreview.performance());
  expect(previewSample.drawCalls).toBeLessThan(60);
  console.log('Dragon preview geometry:', previewSample);
  await page.evaluate(() => {
    const units = ['worker', 'guard', 'ranger', 'mender', 'ram'].map((kind, i) => ({
      id: i + 1, type: 'unit', kind, owner: 0, x: 40 + i * 4, z: 46, radius: 0.7,
      hp: 250, maxHp: 250, order: kind === 'worker' ? { action: 'gather' } : null,
    }));
    const heroes = ['warden', 'mage', 'tide'].map((archetype, i) => ({
      id: 20 + i, type: 'unit', kind: 'hero', archetype, owner: 0, x: 42 + i * 6, z: 41,
      radius: 0.85, hp: 650, maxHp: 650,
    }));
    const buildings = [['keep', 3], ['lodge', 2], ['barracks', 2.5], ['sanctuary', 2.5], ['tower', 1.5]].map(([kind, radius], i) => ({
      id: 30 + i, type: 'building', kind, owner: 0, x: 30 + i * 9, z: 32, radius, hp: 700, maxHp: 700,
    }));
    window.dragonPreview.setView({ you: 0, tick: 1, entities: [...units, ...heroes, ...buildings], fog: Array(48 * 48).fill(2), items: [], effects: [], projectiles: [] });
    window.dragonPreview.target.set(48, 0, 40); window.dragonPreview.zoom = 34;
  });
  await page.waitForFunction(() => [1, 2, 3, 4, 20, 21, 22].every(id => window.dragonPreview.models.get(id).userData.rig));
  expect(await page.evaluate(() => {
    const root = id => window.dragonPreview.models.get(id).userData.rig.root;
    return {
      differentShirts: root(1).getObjectByName('Rogue_Body').material !== root(3).getObjectByName('Rogue_Body').material,
      sharedUntintedHeads: root(1).getObjectByName('Rogue_Head').material === root(3).getObjectByName('Rogue_Head').material,
    };
  })).toEqual({ differentShirts: true, sharedUntintedHeads: true });
  await page.waitForFunction(() => window.dragonPreview.models.get(1).userData.rig.state === 'work');
  await page.evaluate(() => {
    const scene = window.dragonPreview, view = scene.view;
    scene.setView({
      ...view, tick: 2,
      entities: view.entities.map(entity => [5, 34].includes(entity.id) ? { ...entity, attackTick: 2 } : entity),
    });
  });
  await page.waitForFunction(() => window.dragonPreview.models.get(5).userData.attackLeft > 0);
  await page.waitForFunction(() => window.dragonPreview.models.get(5).userData.catapult.arm.rotation.x > 0);
  await page.waitForFunction(() => window.dragonPreview.models.get(34).userData.tower.bow.position.z < 0.15);
  const toolPose = await page.evaluate(() => window.dragonPreview.models.get(1).userData.rig.root.getObjectByName('handr').quaternion.toArray());
  await page.waitForFunction(pose => window.dragonPreview.models.get(1).userData.rig.root.getObjectByName('handr').quaternion.toArray()
    .some((value, i) => Math.abs(value - pose[i]) > 0.02), toolPose);
  await page.screenshot({ path: test.info().outputPath('army-and-base-preview.png') });
  expect(await page.evaluate(() => window.renderErrors)).toEqual([]);
  expect(errors).toEqual([]);
});
test('cinematic intro, reduced motion and reflective match outcome preserve battlefield review', async ({ page }) => {
  test.setTimeout(75000);
  const errors = watchErrors(page);
  let outcome = false;
  await page.routeWebSocket('**/ws', route => {
    const server = route.connectToServer();
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'hello') message.features = message.features.filter(feature => feature !== 'state-delta-v1');
      if (outcome && message.type === 'state') {
        message.state.winner = message.state.players[message.state.you].team;
        message.room.status = 'finished';
      }
      route.send(JSON.stringify(message));
    });
  });
  await createSolo(page, 'ffa', false, async () => {
    await page.waitForFunction(() => window.redDragon?.presentation().rigs === 2);
    await expect(page.locator('#welcome')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('cinematic-intro.png') });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.redDragon.presentation().reducedMotion);
    const before = await page.evaluate(() => window.redDragon.presentation());
    await page.waitForFunction(time => window.redDragon.presentation().time > time + 0.4, before.time);
    const stable = await page.evaluate(() => window.redDragon.presentation());
    await page.waitForFunction(time => window.redDragon.presentation().time > time + 0.4, stable.time);
    expect(await page.evaluate(() => window.redDragon.presentation().camera)).toEqual(stable.camera);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });
  await selectWorker(page);
  await page.waitForFunction(() => window.redDragon.presentation().rigs >= 5);
  outcome = true;
  await expect(page.locator('#outcome')).toBeVisible();
  await expect(page.locator('#outcome-title')).toHaveText('Victory is yours');
  await expect(page.locator('#outcome-exit')).toBeVisible();
  expect(await page.evaluate(() => window.redDragon.presentation().mode)).toBe('outcome');
  await page.screenshot({ path: test.info().outputPath('victory-diorama.png') });
  await page.locator('#review-battle').click();
  await expect(page.locator('#outcome')).toBeHidden();
  await expect(page.locator('#hud')).toBeVisible();
  expect(await page.evaluate(() => window.redDragon.presentation().mode)).toBe('battle');
  expect(errors).toEqual([]);
});
test('outcome exit confirms before leaving the match', async ({ page }) => {
  test.setTimeout(75000);
  const errors = watchErrors(page);
  let outcome = false;
  await page.routeWebSocket('**/ws', route => {
    const server = route.connectToServer();
    server.onMessage(raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'hello') message.features = message.features.filter(feature => feature !== 'state-delta-v1');
      if (outcome && message.type === 'state') {
        message.state.winner = -1;
        message.room.status = 'finished';
      }
      route.send(JSON.stringify(message));
    });
  });
  await createSolo(page);
  outcome = true;
  await expect(page.locator('#outcome')).toBeVisible();
  await expect(page.locator('#outcome-title')).toContainText('rests');
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#outcome-exit').click();
  await expect(page.locator('#outcome')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#outcome-exit').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await expect(page.locator('#outcome')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('red-dragon-session-v1'))).toBeNull();
  expect(errors).toEqual([]);
});
test('desktop Chat does not obstruct Armory construction or Dawnshot training', async ({ page }) => {
  test.setTimeout(180000);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await createSolo(page);
  await expect(page.locator('#chat-toggle')).toBeVisible();
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    await expectChatClearOfHud(page);
    await page.locator('#chat-toggle').click();
    await expect(page.locator('#chat-panel')).toBeVisible();
    await expectChatClearOfHud(page);
    await page.locator('#chat-toggle').click();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await selectWorker(page);
  await page.locator('[data-worker-orders="build"]').click();
  await page.locator('#chat-toggle').click();
  await page.locator('[data-action="build:barracks"]').click();
  await expect(page.locator('#order-mode')).toContainText('Build Armory');
  await page.locator('#chat-toggle').click();
  const canvas = await page.locator('#world canvas').boundingBox();
  for (const y of [0.55, 0.4, 0.7, 0.25, 0.8]) {
    for (const x of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      await page.mouse.click(canvas.x + canvas.width * x, canvas.y + canvas.height * y);
      await page.waitForTimeout(200);
      if (await page.locator('#order-mode').isHidden()) break;
    }
    if (await page.locator('#order-mode').isHidden()) break;
  }
  await expect(page.locator('#order-mode')).toBeHidden();
  await page.waitForFunction(() => window.redDragon.state.entities.some(entity =>
    entity.owner === window.redDragon.state.you && entity.kind === 'barracks'));
  const site = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    const building = state.entities.find(entity => entity.owner === state.you && entity.kind === 'barracks');
    return screenPoint(building.id);
  });
  expect(site.visible).toBe(true);
  await page.locator('#desktop-controls [data-quick="workers"]').click();
  await page.mouse.click(site.x, site.y, { button: 'right' });
  await page.waitForFunction(() => window.redDragon.state.entities.some(entity =>
    entity.owner === window.redDragon.state.you && entity.kind === 'barracks' && !entity.construction), null, { timeout: 120000 });
  const armory = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(entity => entity.owner === state.you && entity.kind === 'barracks').id);
  });
  await page.mouse.click(armory.x, armory.y);
  await expect(page.locator('#selection-summary h3')).toContainText('Armory');
  await page.locator('#chat-toggle').click();
  await page.locator('[data-action="train:ranger"]').click();
  await page.waitForFunction(() => window.redDragon.state.entities.some(entity =>
    entity.owner === window.redDragon.state.you && entity.kind === 'barracks' && entity.queue.some(item => item.kind === 'ranger')), null, { timeout: 10000 });
  for (let i = 0; i < 3; i++) await page.locator('[data-action="train:ranger"]').click();
  await expect(page.locator('#toast')).toContainText('Not enough gold or lumber.');
  expect(errors).toEqual([]);
});
test('desktop playable economy, hero controls and solo refresh behavior', async ({ page }) => {
  test.setTimeout(75000);
  const errors = watchErrors(page);
  let compactSnapshots = 0;
  page.on('websocket', socket => socket.on('framereceived', frame => {
    const message = JSON.parse(frame.payload.toString());
    if (message.type === 'state' && (message.delta || message.state?.fogPacked?.startsWith('~'))) compactSnapshots++;
  }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await createSolo(page);
  await expect.poll(() => compactSnapshots).toBeGreaterThan(0);
  await expectHeaderFits(page);
  await expectLowGraphicsBudget(page);
  await selectWorker(page);
  await page.locator('[data-worker-orders="build"]').click();
  await expect(page.locator('[data-action="build:barracks"]')).toBeVisible();
  for (const selector of ['#hud', '#selection-summary', '#selection-list', '#commands']) {
    expect(await page.locator(selector).evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  }
  await panToNearestGold(page, false);
  const mine = await resourcePoint(page);
  await page.mouse.move(mine.x, mine.y);
  await expect(page.locator('#resource-info strong')).toHaveText('Gold deposit');
  await expect(page.locator('#resource-info')).toContainText('gold remaining');
  const hoverCamera = await page.evaluate(() => window.redDragon.presentation().camera);
  const hoverTick = await page.evaluate(() => window.redDragon.state.tick);
  await page.waitForFunction(tick => window.redDragon.state.tick > tick + 10, hoverTick);
  expect(await page.evaluate(() => window.redDragon.presentation().camera)).toEqual(hoverCamera);
  await page.mouse.click(mine.x, mine.y, { button: 'right' });
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'worker' && e.order?.action === 'gather'));
  await expect(page.locator('#resource-info')).toContainText('Gold: 1 worker');
  await expect(page.locator('#resource-info')).toContainText('carrying');
  await page.screenshot({ path: test.info().outputPath('resource-assignment.png') });
  const tree = await resourcePoint(page, 'lumber');
  await page.mouse.move(tree.x, tree.y);
  await expect(page.locator('#resource-info strong')).toHaveText('Timber grove');
  await expect(page.locator('#resource-info')).toContainText('lumber remaining');
  await page.keyboard.press('Space');
  await expect(page.locator('#selection-summary h3')).toContainText('Ashwarden');
  await expect(page.locator('#resource-info')).toBeHidden();
  await page.locator('[data-action="learn:0"]').click();
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'hero' && e.skills[0] === 1));
  const heroX = await page.evaluate(() => window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.owner === 0 && e.kind === 'hero').id).x);
  await page.mouse.move(1438, 350);
  await page.waitForFunction(x => window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.owner === 0 && e.kind === 'hero').id).x < x - 20, heroX);
  await page.mouse.move(720, 350);
  const stopped = await page.evaluate(() => ({ tick: window.redDragon.state.tick, x: window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.owner === 0 && e.kind === 'hero').id).x }));
  await page.waitForFunction(tick => window.redDragon.state.tick > tick + 4, stopped.tick);
  expect(await page.evaluate(() => window.redDragon.screenPoint(window.redDragon.state.entities.find(e => e.owner === 0 && e.kind === 'hero').id).x)).toBeCloseTo(stopped.x, 1);
  await page.locator('#menu-button').click();
  await expect(page.locator('#sound-button')).toHaveText('Mute music, sound and ambience');
  await page.locator('#sound-button').click();
  await expect(page.locator('#sound-button')).toHaveText('Enable music, sound and ambience');
  await page.locator('#close-menu').click();
  const code = await page.locator('#menu-room').textContent();
  await page.reload();
  await expect(page.locator('#quality')).toHaveValue('low');
  await page.locator('#menu-button').click();
  await expect(page.locator('#sound-button')).toHaveText('Enable music, sound and ambience');
  await page.locator('#close-menu').click();
  await expect(page.locator('#player-name')).toHaveValue('Playtester');
  await page.locator('#player-name').fill('');
  await page.locator('#resume-button').click();
  await expect(page.locator('#setup-error')).toContainText('Room not found', { timeout: 30000 });
  await expect(page.locator('#hud')).toBeHidden();
  expect(errors).toEqual([]);
  expect(code).toBeDefined();
  await page.screenshot({ path: 'test-results/desktop-playable.png' });
  console.log('Desktop frame sample:', await page.evaluate(() => window.redDragon.performance()));
});

test('default audio retries blocked autoplay, Easy AI and remembered contextual guide controls', async ({ page }) => {
  test.setTimeout(90000);
  const errors = watchErrors(page);
  await page.addInitScript(() => {
    const NativeAudio = window.AudioContext;
    window.testAudioContexts = [];
    window.testAudioSources = [];
    window.testAudioResumes = 0;
    window.AudioContext = class extends NativeAudio {
      constructor(...args) { super(...args); window.testAudioContexts.push(this); }
      createBufferSource() { const source = super.createBufferSource(); window.testAudioSources.push(source); return source; }
      resume() {
        if (++window.testAudioResumes === 1) return Promise.reject(new Error('Autoplay blocked'));
        return super.resume();
      }
    };
  });
  await createSolo(page, 'ffa', true);
  expect(await page.evaluate(() => window.redDragon.room.slots.slice(1).map(slot => slot.difficulty))).toEqual(['easy', 'easy']);
  await expect.poll(() => page.evaluate(() => window.testAudioContexts.map(context => context.state))).toEqual(['running']);
  expect(await page.evaluate(() => window.testAudioResumes)).toBeGreaterThan(1);
  await expect.poll(() => page.evaluate(() => window.testAudioSources.filter(source => source.loop).length)).toBe(5);
  const loops = await page.evaluate(() => window.testAudioSources.filter(source => source.loop).map(source => source.buffer.duration));
  expect(loops.filter(duration => duration > 20)).toHaveLength(2);
  expect(loops.filter(duration => duration >= 15.9 && duration <= 16.1)).toHaveLength(2);
  await expect(page.locator('#beginner-tip')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('#tip-text')).toContainText('Select one of your workers');
  expect(await page.locator('#tip-text').evaluate(element => {
    const rect = element.getBoundingClientRect();
    return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === document.querySelector('#world canvas');
  })).toBe(true);
  await page.screenshot({ path: test.info().outputPath('beginner-guide-desktop.png') });
  await page.locator('#tip-dismiss').click();
  await expect(page.locator('#beginner-tip')).toBeHidden();
  await selectWorker(page);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => {
    const guide = JSON.parse(localStorage.getItem('red-dragon-guide-v1'));
    return guide.done.includes('select') && guide.done.includes('camera');
  });
  await page.locator('#menu-button').click();
  await page.locator('#tips-button').click();
  await expect(page.locator('#tips-button')).toHaveText('Show beginner tips');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#abandon-button').click();
  await expect(page.locator('#welcome')).toBeVisible();
  await page.reload();
  await expect(page.locator('#quality')).toHaveValue('low');
  await page.locator('#menu-button').click();
  await expect(page.locator('#tips-button')).toHaveText('Show beginner tips');
  await expect(page.locator('#tips-progress')).not.toHaveText('0/18 actions explored');
  await page.locator('#close-menu').click();
  await createSolo(page);
  await page.locator('#menu-button').click();
  await page.locator('#tips-reset').click();
  await expect(page.locator('#tips-progress')).toHaveText('0/18 actions explored');
  await expect(page.locator('#tips-button')).toHaveText('Hide beginner tips');
  await page.locator('#close-menu').click();
  await page.bringToFront();
  await expect(page.locator('#beginner-tip')).toBeVisible({ timeout: 15000 });
  expect(errors).toEqual([]);
});

test('requires a new commander name, remembers it, and offers GitHub issue reporting', async ({ page }) => {
  const errors = watchErrors(page);
  const sockets = [];
  page.on('websocket', socket => { if (new URL(socket.url()).pathname === '/ws') sockets.push(socket.url()); });
  await openGame(page);
  await expectHeaderFits(page);
  await expect(page.locator('#author-credit')).toHaveText('Built by Richard Harris');
  await expect(page.locator('#author-credit')).toHaveAttribute('href', 'https://github.com/richardharris84');
  await expect(page.locator('#author-credit')).toHaveAttribute('target', '_blank');
  await expect(page.locator('#author-credit')).toHaveAttribute('rel', 'noopener noreferrer');
  await page.locator('.brand').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#author-credit')).toBeFocused();
  await expect(page.locator('#player-name')).toHaveValue('');
  await page.locator('#create-button').click();
  await expect(page.locator('#setup-error')).toHaveText('Enter a commander name.');
  await expect(page.locator('#join-button')).toBeDisabled();
  expect(sockets).toEqual([]);
  await page.locator('#player-name').fill('Captain Rowan');
  await page.locator('#player-name').press('Tab');
  await page.reload();
  await expect(page.locator('#quality')).toHaveValue('low');
  await expect(page.locator('#player-name')).toHaveValue('Captain Rowan');
  await expect(page.locator('#report-issue')).toHaveAttribute('href', 'https://github.com/richardharris84/red-dragon/issues/new');
  await page.locator('#menu-button').click();
  await expect(page.locator('#menu-report-issue')).toBeVisible();
  await expect(page.locator('#menu-report-issue')).toHaveAttribute('href', 'https://github.com/richardharris84/red-dragon/issues/new');
  expect(errors).toEqual([]);
});
test('tablet shortcuts stay at the top and keep Army and Workers accessible', async ({ browser }) => {
  test.setTimeout(90000);
  const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = watchErrors(page);
  const controls = page.locator('#touch-controls');
  await createSolo(page, 'ffa', false, async () => { await expect(controls).toBeHidden(); });
  const assertControls = async () => {
    const layout = await controls.evaluate(bar => {
      const world = document.querySelector('#world').getBoundingClientRect();
      const box = bar.getBoundingClientRect();
      const buttons = ['army', 'workers'].map(name => {
        const button = bar.querySelector(`[data-quick="${name}"]`), rect = button.getBoundingClientRect();
        return { width: rect.width, height: rect.height, visible: rect.left >= box.left && rect.right <= box.right &&
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === button };
      });
      return { top: box.top, worldTop: world.top, buttons };
    });
    expect(layout.top).toBeGreaterThanOrEqual(layout.worldTop);
    expect(layout.top - layout.worldTop).toBeLessThanOrEqual(10);
    expect(layout.buttons.every(button => button.visible && button.width >= 44 && button.height >= 44)).toBe(true);
  };
  await assertControls();
  await controls.locator('[data-quick="workers"]').tap();
  await expect(page.locator('#selection-summary h3')).toContainText('Peasant');
  const expectedWorkers = await page.evaluate(() => window.redDragon.state.entities
    .filter(entity => entity.owner === window.redDragon.state.you && entity.type === 'unit' && entity.kind === 'worker')
    .map(entity => String(entity.id)));
  await expect.poll(() => page.locator('#selection-list [data-select]').evaluateAll(buttons => buttons.map(button => button.dataset.select))).toEqual(expectedWorkers);
  await panToNearestGold(page);
  await assertControls();
  await controls.locator('#touch-controls-scroll').evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await assertControls();
  await controls.locator('[data-quick="cancel"]').tap();
  await page.locator('#menu-button').tap();
  await expect(page.locator('#menu')).toBeVisible();
  await page.locator('#close-menu').tap();
  await page.evaluate(() => document.body.classList.add('show-outcome'));
  await expect(controls).toBeHidden();
  await page.evaluate(() => document.body.classList.remove('show-outcome'));
  await page.locator('#hud-collapse').tap();
  await assertControls();
  await page.setViewportSize({ width: 1024, height: 768 });
  await assertControls();
  await controls.locator('[data-quick="army"]').tap();
  const expectedArmy = await page.evaluate(() => window.redDragon.state.entities
    .filter(entity => entity.owner === window.redDragon.state.you && entity.type === 'unit' && entity.kind !== 'worker')
    .map(entity => String(entity.id)));
  expect(expectedArmy.length).toBeGreaterThan(0);
  await expect.poll(() => page.locator('#selection-list [data-select]').evaluateAll(buttons => buttons.map(button => button.dataset.select))).toEqual(expectedArmy);
  await page.screenshot({ path: test.info().outputPath('tablet-landscape.png') });
  expect(errors).toEqual([]);
  await context.close();
});

test('portrait touch selection, commands, minimap and landscape parity', async ({ browser }) => {
  test.setTimeout(90000);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage(), errors = watchErrors(page);
  await createSolo(page, 'teams');
  await expectHeaderFits(page);
  await expectLowGraphicsBudget(page);
  await expectChatClearOfHud(page);
  await page.locator('#chat-toggle').tap();
  await expectChatClearOfHud(page);
  await page.locator('#chat-toggle').tap();
  await selectWorker(page, true);
  await expect(page.locator('[data-action="command"]')).toBeVisible();
  await page.locator('[data-worker-orders="build"]').tap();
  await expect(page.locator('[data-action="command"]')).toHaveCount(0);
  await expect(page.locator('[data-action="build:tower"]')).toBeVisible();
  await page.locator('[data-action="build:tower"]').tap();
  const workerPoint = await page.evaluate(() => {
    const { state, screenPoint } = window.redDragon;
    return screenPoint(state.entities.find(e => e.owner === state.you && e.kind === 'worker').id);
  });
  await page.touchscreen.tap(workerPoint.x, workerPoint.y);
  await expect(page.locator('#toast')).toContainText(/Cannot build|Explore the construction site/);
  await expect(page.locator('#order-mode')).toContainText('Build Beacon Tower');
  const canvas = await page.locator('#world canvas').boundingBox();
  for (const [x, y] of [[0.3, 0.6], [0.7, 0.6], [0.5, 0.7], [0.2, 0.75], [0.8, 0.75], [0.4, 0.5], [0.6, 0.5]]) {
    await page.touchscreen.tap(canvas.x + canvas.width * x, canvas.y + canvas.height * y);
    await page.waitForTimeout(500);
    if (await page.locator('#order-mode').isHidden()) break;
  }
  await expect(page.locator('#order-mode')).toBeHidden();
  await page.waitForFunction(() => window.redDragon.state.entities.some(e =>
    e.owner === window.redDragon.state.you && e.kind === 'tower'));
  await page.locator('[data-worker-orders="move"]').tap();
  await expect(page.locator('[data-action="command"]')).toBeVisible();
  await panToNearestGold(page);
  const mine = await resourcePoint(page);
  await page.locator('[data-action="move"]').tap();
  await page.touchscreen.tap(mine.x, mine.y);
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'worker' && e.order?.action === 'move'));
  await page.locator('[data-action="command"]').tap();
  await page.touchscreen.tap(mine.x, mine.y);
  await page.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 0 && e.kind === 'worker' && e.order?.action === 'gather'));
  await page.locator('[data-quick="map"]').tap();
  await expect(page.locator('#minimap')).toBeVisible();
  await page.locator('[data-quick="map"]').tap();
  await page.locator('#hud-tabs [data-tab="hero"]').tap();
  await expect(page.locator('[data-action="learn:0"]')).toBeVisible();
  await page.locator('#menu-button').tap();
  await page.locator('#tips-reset').tap();
  await page.locator('#close-menu').tap();
  await page.bringToFront();
  await expect(page.locator('#beginner-tip')).toBeVisible({ timeout: 30000 });
  const tipFits = () => page.locator('#beginner-tip').evaluate(tip => {
    const box = tip.getBoundingClientRect(), hud = document.getElementById('hud').getBoundingClientRect();
    const controls = document.getElementById('touch-controls').getBoundingClientRect();
    const overlaps = other => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top;
    return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && !overlaps(hud) && !overlaps(controls);
  });
  expect(await tipFits()).toBe(true);
  await page.screenshot({ path: 'test-results/mobile-portrait.png' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const controls = await page.locator('#touch-controls button').evaluateAll(buttons => buttons.map(button => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height })));
  expect(controls.every(rect => rect.width >= 44 && rect.height >= 44)).toBe(true);
  await page.setViewportSize({ width: 844, height: 390 });
  await expectHeaderFits(page);
  await expectLowGraphicsBudget(page);
  await expect(page.locator('#hud')).toBeVisible();
  await expectChatClearOfHud(page);
  await page.locator('#chat-toggle').tap();
  await expectChatClearOfHud(page);
  await page.locator('#chat-toggle').tap();
  expect(await tipFits()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'test-results/mobile-landscape.png' });
  expect(errors).toEqual([]);
  await context.close();
});

test('three human commanders reconnect across desktop and touch with alliances', async ({ page: host, browser }) => {
  test.setTimeout(360000);
  host.setDefaultTimeout(30000);
  await host.setViewportSize({ width: 960, height: 640 });
  await host.emulateMedia({ reducedMotion: 'reduce' });
  const mobileOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, reducedMotion: 'reduce' };
  const mobile = await browser.newContext(mobileOptions), allyContext = await browser.newContext({ viewport: { width: 640, height: 480 }, reducedMotion: 'reduce' });
  const guest = await mobile.newPage(), ally = await allyContext.newPage();
  guest.setDefaultTimeout(30000); ally.setDefaultTimeout(30000);
  const errors = [watchErrors(host), watchErrors(guest), watchErrors(ally)];
  await openGame(host);
  await host.locator('#player-name').fill('Host');
  await host.locator('#room-name').fill('Three commanders');
  await host.locator('#create-button').click();
  await expect(host.locator('#lobby')).toBeVisible();
  for (const [page, name] of [[guest, 'Touch commander'], [ally, 'Ally']]) {
    await openGame(page);
    await expect(page.locator('#welcome')).toBeVisible({ timeout: 30000 });
    await page.locator('#player-name').fill(name, { timeout: 30000 });
    await page.locator('#refresh-rooms').click({ timeout: 30000 });
    await page.locator('.room-choice', { hasText: 'Three commanders' }).click();
    await page.locator('#join-button').click();
    await expect(page.locator('#lobby')).toBeVisible();
  }
  for (const slot of [1, 2]) {
    await host.locator(`[data-slot="${slot}"][data-field="team"]`).selectOption('1');
    await host.waitForFunction(index => window.redDragon.room.slots[index].team === 1, slot);
  }
  for (const [index, page] of [guest, ally].entries()) {
    await page.locator('#ready-button').click();
    await page.waitForFunction(slot => window.redDragon.room.slots[slot].ready, index + 1);
    await expect(page.locator('#ready-button')).toHaveText('Unready');
  }
  await host.locator('#start-button').click({ timeout: 30000 });
  await Promise.all([host, guest, ally].map(async page => {
    await expect(page.locator('#hud')).toBeVisible({ timeout: 30000 });
    await page.waitForFunction(() => window.redDragon?.state?.tick > 0 && !window.redDragon.room.paused);
  }));
  expect(await guest.evaluate(() => window.redDragon.state.players.slice(0, 3).map(player => player.team))).toEqual([0, 1, 1]);
  await guest.locator('#touch-controls [data-quick="workers"]').tap();
  await expect(guest.locator('#selection-summary h3')).toContainText('Peasant');
  await panToNearestGold(guest);
  await guest.locator('[data-quick="command"]').tap();
  const mine = await resourcePoint(guest);
  await guest.touchscreen.tap(mine.x, mine.y);
  await guest.waitForFunction(() => window.redDragon.state.entities.some(e => e.owner === 1 && e.kind === 'worker' && e.order?.action === 'gather'));
  const storageState = await mobile.storageState();
  await mobile.close();
  await host.waitForFunction(() => !window.redDragon.room.slots[1].connected, null, { timeout: 30000 });
  const disconnectedTick = await host.evaluate(() => window.redDragon.state.tick);
  const returning = await browser.newContext({ ...mobileOptions, storageState });
  const rejoined = await returning.newPage();
  rejoined.setDefaultTimeout(30000);
  rejoined.setDefaultNavigationTimeout(60000);
  errors.push(watchErrors(rejoined));
  await openGame(rejoined);
  const resumeButton = rejoined.locator('#resume-button');
  await expect(resumeButton).toBeVisible({ timeout: 30000 });
  await resumeButton.tap({ timeout: 30000 });
  await expect(rejoined.locator('#hud')).toBeVisible({ timeout: 30000 });
  await host.waitForFunction(tick => !window.redDragon.room.paused && window.redDragon.state.tick > tick, disconnectedTick);
  expect(await rejoined.evaluate(() => window.redDragon.state.you)).toBe(1);
  await expect(host.locator('#battle-banner')).toBeHidden();
  expect(errors.flat()).toEqual([]);
  await Promise.all([returning.close(), allyContext.close()]);
});
