import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createGame, snapshot, updateVision } from '../../server/simulation.js';
import { unpackFog } from '../../shared/fog.js';

function fixtureGuard(tree = false) {
  const original = readFileSync(new URL('../../client/assets/characters/knight.glb', import.meta.url));
  const oldLength = original.readUInt32LE(12);
  const json = JSON.parse(original.subarray(20, 20 + oldLength).toString());
  if (tree) json.materials[0].name = 'M_Tree_Leaves_D';
  const clip = json.animations[0];
  const names = ['fixture-relax-378947', 'Walk_N', 'Run_N', 'Attack', 'Work', 'Cast'];
  json.animations = names.map(name => ({ ...clip, name }));
  const text = Buffer.from(JSON.stringify(json)), paddedLength = Math.ceil(text.length / 4) * 4;
  const output = Buffer.alloc(20 + paddedLength + original.length - 20 - oldLength, 0x20);
  original.copy(output, 0, 0, 12); output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(paddedLength, 12); original.copy(output, 16, 16, 20);
  text.copy(output, 20); original.copy(output, 20 + paddedLength, 20 + oldLength);
  return output;
}

async function startHeartlands(page) {
  await page.locator('#player-name').fill('Heartlands artwork');
  await page.locator('#room-name').fill('Heartlands artwork test');
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await page.locator('#map-choice').selectOption('fantasy');
  await page.locator('#start-button').click();
  await expect(page.locator('#hud')).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => window.redDragon.state?.tick > 0);
}

test('automatically loads Heartlands artwork and attaches animated guards and scenery', async ({ page }) => {
  test.setTimeout(180000);
  const assetRequests = [];
  await page.route('https://assets.dragonisles.app/**', async route => {
    assetRequests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'model/gltf-binary',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: fixtureGuard(/SM_Tree_[ABC]_Full\.glb$/.test(route.request().url())) });
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  expect(assetRequests).toEqual([]);
  await startHeartlands(page);
  await expect.poll(() => assetRequests.length, { timeout: 30000 }).toBe(14);
  const slots = Array.from({ length: 12 }, (_, i) => ({
    name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human', hero: 'warden',
    race: 'human', team: i, island: Math.floor(i / 3),
  }));
  const state = createGame(slots, 42, { multiIsland: true, mapKind: 'fantasy' });
  const guard = state.entities.find(entity => entity.camp != null && entity.kind !== 'building');
  const hero = state.entities.find(entity => entity.owner === 0 && entity.kind === 'hero');
  hero.x = guard.x + 3; hero.z = guard.z;
  updateVision(state);
  const view = snapshot(state, 0);
  view.fog = [...unpackFog(view.fogPacked, state.map.width * state.map.height / 4)];
  expect(await page.evaluate(async ({ view, guardId }) => {
    const { Battlefield } = await import('/scene.js');
    const container = document.createElement('div');
    Object.assign(container.style, { position: 'fixed', inset: '0' });
    document.body.append(container);
    const failures = [], scene = new Battlefield(container, error => failures.push(error), { quality: 'low' });
    scene.renderer.setAnimationLoop(null);
    scene.setView(view);
    const campChildrenBefore = scene.campDecorations[0].children.length;
    await scene.artLoading;
    scene.setView(view);
    const result = {
      guards: scene.localArt?.guards.length,
      props: Object.keys(scene.localArt?.props || {}).length,
      rig: Boolean(scene.models.get(guardId)?.userData.rig),
      camp: scene.campDecorations[0].children.length > campChildrenBefore,
      failures,
    };
    scene.renderer.dispose(); container.remove();
    return result;
  }, { view, guardId: guard.id })).toEqual({ guards: 2, props: 12, rig: true, camp: true, failures: [] });
  expect(await page.evaluate(async () => {
    const { loadHostedArt, attachLocalGuard, attachLocalCamp, attachLocalProp } = await import('/local-art.js');
    const { animateCharacter } = await import('/characters.js');
    const art = await loadHostedArt(material => material);
    const makeGuard = () => {
      const group = new art.guards[0].gltf.scene.constructor();
      group.userData.placeholder = new art.guards[0].gltf.scene.constructor(); group.add(group.userData.placeholder);
      attachLocalGuard(group, art.guards[0]); return group;
    };
    const first = makeGuard(), second = makeGuard(), camp = new art.guards[0].gltf.scene.constructor();
    attachLocalCamp(camp, art);
    const tree = art.props.SM_Tree_A_Full;
    const green = attachLocalProp(camp, tree, { height: 5.2, foliage: 0 });
    const pink = attachLocalProp(camp, tree, { height: 5.2, foliage: 3 });
    const leaf = root => {
      let found;
      root.traverse(node => { if (node.isMesh && node.material.name === 'M_Tree_Leaves_D') found = node.material; });
      return found;
    };
    animateCharacter(first, 0.2, true, {});
    return {
      independent: first.userData.rig.root !== second.userData.rig.root && first.userData.rig.mixer !== second.userData.rig.mixer,
      firstState: first.userData.rig.state, secondState: second.userData.rig.state,
      props: Object.keys(art.props).length, guards: art.guards.length, campChildren: camp.children.length,
      green: leaf(green).color.getHexString(), pink: leaf(pink).color.getHexString(),
      original: leaf(tree.gltf.scene).color.getHexString(),
    };
  })).toEqual({ independent: true, firstState: 'walk', secondState: 'idle', props: 12, guards: 2,
    campChildren: 15, green: '57934f', pink: 'ca80a0', original: 'ffffff' });
  expect(new Set(assetRequests).size).toBe(14);
  await expect(page.locator('#local-art')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reports hosted artwork failures and continues with original artwork', async ({ page }) => {
  await page.route('https://assets.dragonisles.app/**', route =>
    route.fulfill({ status: 404, headers: { 'Access-Control-Allow-Origin': '*' } }));
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await startHeartlands(page);
  await expect(page.locator('#toast')).toContainText('Heartlands artwork could not load');
  await expect(page.locator('#hud')).toBeVisible();
});
