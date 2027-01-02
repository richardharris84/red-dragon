import { expect, test } from '@playwright/test';
import { createGame, snapshot, updateVision } from '../../server/simulation.js';
import { unpackFog } from '../../shared/fog.js';
import { BUILDINGS } from '../../shared/content.js';

test('renders Heartlands with Elf units and neutral camp guardians', async ({ page }) => {
  const slots = Array.from({ length: 12 }, (_, i) => ({
    name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human', hero: 'warden',
    race: i === 9 ? 'elf' : 'human', team: i, island: Math.floor(i / 3),
  }));
  const state = createGame(slots, 42, { multiIsland: true, mapKind: 'fantasy' });
  const hero = state.entities.find(entity => entity.owner === 9 && entity.kind === 'hero');
  const guard = state.entities.find(entity => entity.camp === 3);
  hero.x = guard.x + 3; hero.z = guard.z;
  updateVision(state);
  const view = snapshot(state, 9);
  view.fog = [...unpackFog(view.fogPacked, state.map.width * state.map.height / 4)];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /shader error|THREE.WebGLProgram/i.test(message.text())) errors.push(message.text());
  });
  await page.goto('/');
  const result = await page.evaluate(async ({ view, heroId, guardId }) => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const errors = [], scene = new Battlefield(container, error => errors.push(error), { quality: 'low' });
    scene.renderer.setAnimationLoop(null);
    scene.setView(view); scene.render();
    const result = {
      kind: scene.map.kind,
      hero: scene.models.get(heroId)?.userData.creature?.root.name,
      guard: scene.models.get(guardId)?.userData.creature?.root.name,
      visibleCamps: scene.campDecorations.filter(camp => camp.visible).length,
      cottages: scene.campDecorations.map(camp => camp.children.filter(child => child.name === 'heartlands-cottage').length),
      errors,
    };
    scene.setView({ ...view, fog: view.fog.map(() => 0) });
    result.hiddenCamps = scene.campDecorations.filter(camp => camp.visible).length;
    scene.renderer.dispose(); container.remove();
    return result;
  }, { view, heroId: hero.id, guardId: guard.id });
  expect(result).toEqual({ kind: 'fantasy', hero: 'elf', guard: 'bandit', visibleCamps: 1,
    cottages: [2, 2, 2, 2], hiddenCamps: 0, errors: [] });
  expect(errors).toEqual([]);
});

test('renders a four-human island snapshot and restores the intro terrain', async ({ page }) => {
  const slots = Array.from({ length: 12 }, (_, i) => ({
    name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human', hero: 'warden',
    team: i, island: Math.floor(i / 3),
  }));
  const state = createGame(slots, 42, { multiIsland: true });
  const view = snapshot(state, 9);
  view.fog = [...unpackFog(view.fogPacked, state.map.width * state.map.height / 4)];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /shader error|THREE.WebGLProgram/i.test(message.text())) errors.push(message.text());
  });
  await page.goto('/');
  const result = await page.evaluate(async data => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const errors = [];
    const scene = new Battlefield(container, error => errors.push(error), { quality: 'low' });
    scene.setView(data);
    scene.render();
    const before = {
      width: scene.map.width, height: scene.map.height,
      fogWidth: scene.fogTexture.image.width, fogHeight: scene.fogTexture.image.height,
      cameraX: scene.target.x, cameraZ: scene.target.z,
      models: scene.models.size, camps: scene.campDecorations.length, errors,
    };
    scene.reset();
    const reset = { map: scene.map, fogWidth: scene.fogTexture.image.width };
    scene.renderer.setAnimationLoop(null); scene.renderer.dispose(); container.remove();
    return { before, reset };
  }, view);
  expect(result.before).toMatchObject({
    width: state.map.width, height: state.map.height,
    fogWidth: state.map.width / 2, fogHeight: state.map.height / 2, camps: 0, errors: [],
  });
  expect(result.before.cameraX).toBeCloseTo(state.starts[9].x);
  expect(result.before.cameraZ).toBeCloseTo(state.starts[9].z + 4);
  expect(result.before.models).toBeGreaterThan(0);
  expect(result.reset).toEqual({ map: null, fogWidth: 48 });
  expect(errors).toEqual([]);
});

test('instances procedural resources without breaking picking, fog removal or reset', async ({ page }) => {
  const slots = [0, 1, 2].map(team => ({ name: `Player ${team}`, controller: team ? 'ai' : 'human', hero: 'warden', team }));
  const game = createGame(slots, 42), view = snapshot(game, 0);
  const first = view.entities.find(entity => entity.type === 'resource' && entity.kind === 'lumber');
  const second = view.entities.find(entity => entity.type === 'resource' && entity.id !== first.id &&
    Math.hypot(entity.x - first.x, entity.z - first.z) > 10);
  expect(second).toBeTruthy();
  view.entities = [first, second];
  await page.goto('/');
  const result = await page.evaluate(async ({ view, first }) => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const scene = new Battlefield(container, error => { throw new Error(error); }, { quality: 'low' });
    scene.renderer.setAnimationLoop(null);
    scene.setView(view);
    const model = scene.models.get(first.id);
    scene.setSelection([first.id]);
    scene.center(first); scene.zoom = 19; scene.render();
    const point = scene.screenPoint(first);
    const picked = scene.hit(scene.point({ clientX: point.x, clientY: point.y }))?.id;
    const instances = [...scene.resourceBatches.values()].flatMap(batch => batch.userData.resources || []);
    const versions = model.userData.resourceParts.map(part => part.batch.instanceMatrix.version);
    scene.setView(view);
    const unchanged = model.userData.resourceParts.every((part, index) => part.batch.instanceMatrix.version === versions[index]);
    model.position.x -= 1;
    scene.render();
    const part = model.userData.resourceParts[0], matrix = new scene.resourceMatrix.constructor();
    part.batch.getMatrixAt(part.index, matrix);
    const expected = new scene.resourceMatrix.constructor().multiplyMatrices(model.matrix, part.mesh.matrix);
    const before = {
      picked, selected: model.userData.ring.visible,
      partCount: model.userData.resourceParts.length,
      hiddenParts: model.userData.resourceParts.every(part => !part.mesh.visible),
      instanced: instances.some(resource => resource === model),
      unchanged, moved: matrix.elements.every((value, index) => Math.abs(value - expected.elements[index]) < 0.0001),
    };
    scene.setView({ ...view, entities: view.entities.filter(entity => entity.id !== first.id) });
    const removed = !scene.models.has(first.id) && [...scene.resourceBatches.values()]
      .every(batch => !batch.userData.resources?.slice(0, batch.count).some(resource => resource.userData.entity.id === first.id));
    scene.reset();
    const reset = scene.resourceBatches.size;
    scene.renderer.dispose(); container.remove();
    return { before, removed, reset };
  }, { view, first });
  expect(result).toEqual({ before: { picked: first.id, selected: true, partCount: first.id % 3 ? 3 : 4, hiddenParts: true,
    instanced: true, unchanged: true, moved: true }, removed: true, reset: 0 });
});

test('applies distinct graphics budgets and remembers High', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    if (localStorage.getItem('red-dragon-graphics-v1') === null)
      localStorage.setItem('red-dragon-graphics-v1', 'low');
  });
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const scene = new Battlefield(container, error => { throw new Error(error); }, { quality: 'high' });
    scene.renderer.setAnimationLoop(null);
    const stats = () => ({
      pixels: scene.renderer.domElement.width * scene.renderer.domElement.height,
      shadows: scene.renderer.shadowMap.enabled,
      shadowSize: scene.sun.shadow.mapSize.x,
      ratio: scene.renderer.getPixelRatio(),
    });
    scene.render();
    const high = stats(), oldMap = scene.sun.shadow.map;
    let disposed = false;
    oldMap.addEventListener('dispose', () => { disposed = true; });
    scene.quality('medium');
    const medium = stats(), cleared = scene.sun.shadow.map === null;
    scene.render();
    const actualMediumShadow = scene.sun.shadow.map.width;
    scene.quality('low');
    const low = stats();
    scene.renderer.dispose(); container.remove();
    return { high, medium, low, disposed, cleared, actualMediumShadow, dpr: devicePixelRatio };
  });
  expect(result.high).toMatchObject({ shadows: true, shadowSize: 2048, ratio: Math.min(result.dpr, 1.5) });
  expect(result.medium).toMatchObject({ shadows: true, shadowSize: 1024 });
  expect(result.medium.pixels).toBeLessThanOrEqual(960 * 540);
  expect(result.low.shadows).toBe(false);
  expect(result.low.pixels).toBeLessThanOrEqual(512 * 288);
  expect(result).toMatchObject({ disposed: true, cleared: true, actualMediumShadow: 1024 });
  await page.locator('#quality').selectOption('high');
  expect(await page.evaluate(() => localStorage.getItem('red-dragon-graphics-v1'))).toBe('high');
  await page.reload();
  await expect(page.locator('#quality')).toHaveValue('high');
});

test('damaged buildings show bounded, noninteractive fire and release it', async ({ page }) => {
    test.setTimeout(90000);
    const slots = Array.from({ length: 3 }, (_, i) => ({
      name: `Player ${i}`, controller: i ? 'ai' : 'human', hero: 'warden', team: i,
    }));
    const state = createGame(slots, 42);
    const view = snapshot(state, 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const initial = await page.evaluate(async data => {
      const { Battlefield } = await import('/scene.js');
      const container = document.createElement('div');
      Object.assign(container.style, { position: 'fixed', inset: '0', zIndex: '20' });
      document.body.append(container);
      const errors = [], scene = new Battlefield(container, error => errors.push(error), { quality: 'low' });
      scene.renderer.setAnimationLoop(null);
      scene.setView(data);
      const building = data.entities.find(entity => entity.kind === 'keep' && entity.owner === data.you);
      scene.target.set(building.x, 3, building.z); scene.zoom = 28; scene.render();
      const pixels = () => {
        const gl = scene.renderer.getContext();
        const values = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, values);
        return values;
      };
      window.fireTest = { scene, view: data, building, container, pixels, before: pixels() };
      return { noFire: !scene.models.get(building.id).userData.fire, errors };
    }, view);
    expect(initial).toEqual({ noFire: true, errors: [] });
    const result = await page.evaluate(() => {
      const { scene, view, building, pixels, before } = window.fireTest;
      const model = scene.models.get(building.id);
      const set = values => {
        const next = { ...building, ...values };
        scene.setView({ ...view, entities: view.entities.map(entity => entity.id === building.id ? next : entity) });
        return model.userData.fire;
      };
      const fire = set({ hp: building.maxHp * 0.9 });
      scene.render();
      const slight = {
        level: fire.level, visible: fire.group.visible, scale: fire.group.scale.y,
        pixelsChanged: pixels().some((value, i) => value !== before[i]),
      };
      scene.ray.set(scene.camera.position, scene.camera.getWorldDirection(scene.camera.position.clone()));
      const intersections = scene.ray.intersectObjects(fire.group.children, true).length;
      scene.render();
      const stable = fire.group.scale.y === slight.scale;
      window.fireTest.fire = fire;
      return { slight, stable, intersections };
    });
    const severe = await page.evaluate(() => {
      const { scene, view, building, pixels, before } = window.fireTest;
      scene.setView({ ...view, entities: view.entities.map(entity =>
        entity.id === building.id ? { ...building, hp: building.maxHp * 0.2 } : entity) });
      scene.render();
      const fire = scene.models.get(building.id).userData.fire;
      return { level: fire.level, scale: fire.group.scale.y, pixelsChanged: pixels().some((value, i) => value !== before[i]) };
    });
    expect(result.slight.pixelsChanged).toBe(true);
    expect(severe.pixelsChanged).toBe(true);
    expect(result.slight.visible).toBe(true);
    expect(result.slight.level).toBeCloseTo(0.1);
    expect(severe.level).toBeGreaterThan(result.slight.level);
    expect(severe.scale).toBeGreaterThan(result.slight.scale);
    expect(result.stable).toBe(true);
    expect(result.intersections).toBe(0);

    const performance = await page.evaluate(() => {
      const { scene, view, building } = window.fireTest;
      const sites = Array.from({ length: 20 }, (_, i) => ({
        ...building, id: 100000 + i, x: building.x + (i % 5 - 2) * 2, z: building.z + (Math.floor(i / 5) - 2) * 2,
      }));
      const measure = hp => {
        scene.setView({ ...view, entities: [...view.entities, ...sites.map(site => ({ ...site, hp }))] });
        scene.render();
        const calls = scene.renderer.info.render.calls, start = performance.now();
        for (let i = 0; i < 10; i++) scene.render();
        return { calls, averageMs: (performance.now() - start) / 10 };
      };
      return { intact: measure(building.maxHp), burning: measure(building.maxHp * 0.2) };
    });
    console.log('Low-graphics 20-building fire sample:', performance);
    expect(performance.burning.calls - performance.intact.calls).toBeGreaterThan(0);
    expect(performance.burning.calls - performance.intact.calls).toBeLessThanOrEqual(40);

    const lifecycle = await page.evaluate(duration => {
      const { scene, view, building, fire, container } = window.fireTest;
      const set = values => scene.setView({ ...view, entities: view.entities.map(entity =>
        entity.id === building.id ? { ...building, ...values } : entity) });
      set({ hp: building.maxHp });
      const healed = !fire.group.visible;
      set({ hp: building.maxHp * 0.2, remembered: true });
      const fogged = !fire.group.visible;
      const construction = duration / 2, expected = building.maxHp * (1 - 0.9 * construction / duration);
      set({ hp: expected, construction });
      const undamagedSite = !fire.group.visible;
      set({ hp: expected - 1, construction });
      const damagedSite = fire.group.visible;
      let disposed = 0;
      fire.group.children.forEach(flame => flame.addEventListener('dispose', () => disposed++));
      scene.setView({ ...view, entities: view.entities.filter(entity => entity.id !== building.id) });
      const removed = !scene.models.has(building.id) && fire.group.parent === null;
      set({ hp: building.maxHp * 0.2 });
      const oldFire = scene.models.get(building.id).userData.fire;
      let replacedDisposed = 0;
      oldFire.group.children.forEach(flame => flame.addEventListener('dispose', () => replacedDisposed++));
      set({ kind: 'tower', hp: building.maxHp * 0.2 });
      const newFire = scene.models.get(building.id).userData.fire;
      let resetDisposed = 0;
      newFire.group.children.forEach(flame => flame.addEventListener('dispose', () => resetDisposed++));
      scene.reset();
      scene.renderer.dispose(); container.remove();
      delete window.fireTest;
      return { healed, fogged, undamagedSite, damagedSite, removed, disposed, replacedDisposed, resetDisposed };
    }, BUILDINGS.keep.time);
    expect(lifecycle).toEqual({
      healed: true, fogged: true, undamagedSite: true, damagedSite: true,
      removed: true, disposed: 2, replacedDisposed: 2, resetDisposed: 2,
    });
});

test('batches transient effects and reuses projectile instances across snapshots', async ({ page }) => {
  const slots = Array.from({ length: 3 }, (_, i) => ({
    name: `Player ${i}`, controller: i ? 'ai' : 'human', hero: 'warden', team: i,
  }));
  const state = createGame(slots, 42);
  const view = snapshot(state, 0);
  view.effects = Array.from({ length: 20 }, (_, i) => ({
    x: 20 + i, z: 30, kind: i % 2 ? 'heal' : 'blast', radius: i % 4 < 2 ? 1 : 4.5,
  }));
  view.projectiles = Array.from({ length: 60 }, (_, i) => ({
    id: i, x: 20 + i, z: 40, kind: 'ranger', color: 'red',
  }));
  await page.goto('/');
  const result = await page.evaluate(async data => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const scene = new Battlefield(container, () => {}, { quality: 'low' });
    scene.renderer.setAnimationLoop(null);
    scene.setView(data);
    const initial = [...scene.effectBatches.values()];
    const initialGeometry = initial.map(batch => batch.geometry);
    const initialMaterial = initial.map(batch => batch.material);
    const initialCounts = initial.map(batch => batch.count).sort((a, b) => a - b);
    scene.setView({
      ...data,
      tick: data.tick + 1,
      effects: data.effects.map(effect => ({ ...effect, x: effect.x + 1 })),
      projectiles: data.projectiles.map(projectile => ({ ...projectile, x: projectile.x + 1 })),
    });
    const reused = initial.every((batch, i) => batch === [...scene.effectBatches.values()][i] &&
      batch.geometry === initialGeometry[i] && batch.material === initialMaterial[i]);
    const empty = { ...data, effects: [], projectiles: [] };
    scene.setView(empty);
    const cleared = initial.every(batch => batch.count === 0);
    scene.renderer.dispose(); container.remove();
    return { batches: scene.effectRoot.children.length, counts: initialCounts, reused, cleared };
  }, view);
  expect(result).toEqual({ batches: 5, counts: [5, 5, 5, 5, 60], reused: true, cleared: true });
});
