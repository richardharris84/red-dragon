import { expect, test } from '@playwright/test';
import { createGame, snapshot } from '../../server/simulation.js';
import { unpackFog } from '../../shared/fog.js';

test('renders an eight-human island snapshot and restores the intro terrain', async ({ page }) => {
  const slots = Array.from({ length: 24 }, (_, i) => ({
    name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human', hero: 'warden',
    team: i, island: Math.floor(i / 3),
  }));
  const state = createGame(slots, 42, { multiIsland: true });
  const view = snapshot(state, 12);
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
      models: scene.models.size, errors,
    };
    scene.reset();
    const reset = { map: scene.map, fogWidth: scene.fogTexture.image.width };
    scene.renderer.setAnimationLoop(null); scene.renderer.dispose(); container.remove();
    return { before, reset };
  }, view);
  expect(result.before).toMatchObject({
    width: state.map.width, height: state.map.height,
    fogWidth: state.map.width / 2, fogHeight: state.map.height / 2, errors: [],
  });
  expect(result.before.cameraX).toBeCloseTo(state.starts[12].x);
  expect(result.before.cameraZ).toBeCloseTo(state.starts[12].z + 4);
  expect(result.before.models).toBeGreaterThan(0);
  expect(result.reset).toEqual({ map: null, fogWidth: 48 });
  expect(errors).toEqual([]);
});
