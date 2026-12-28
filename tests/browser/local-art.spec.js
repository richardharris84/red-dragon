import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

function fixtureGuard() {
  const original = readFileSync(new URL('../../client/assets/characters/knight.glb', import.meta.url));
  const oldLength = original.readUInt32LE(12);
  const json = JSON.parse(original.subarray(20, 20 + oldLength).toString());
  const clip = json.animations[0];
  json.animations = ['fixture-relax-378947', 'Walk_N', 'Run_N', 'Attack', 'Work', 'Cast'].map(name => ({ ...clip, name }));
  const text = Buffer.from(JSON.stringify(json)), paddedLength = Math.ceil(text.length / 4) * 4;
  const output = Buffer.alloc(20 + paddedLength + original.length - 20 - oldLength, 0x20);
  original.copy(output, 0, 0, 12); output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(paddedLength, 12); original.copy(output, 16, 16, 20);
  text.copy(output, 20); original.copy(output, 20 + paddedLength, 20 + oldLength);
  return output;
}

test('loads local camp artwork without uploading it and starts Heartlands', async ({ page }) => {
  test.setTimeout(120000);
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const errors = [], assetRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/POLY_FantasyMale_Combat|SM_Tent_A/.test(request.url())) assetRequests.push(request.url());
  });
  await page.goto('/');
  const input = page.locator('#local-art');
  await input.setInputFiles([{ name: 'wrong.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('bad') }]);
  await expect(page.locator('#local-art-status')).toContainText('Select exactly');
  const directory = process.env.LOCAL_ART_DIRECTORY;
  const guard = directory ? readFileSync(path.join(directory, 'POLY_FantasyMale_Combat.glb')) : fixtureGuard();
  const tent = directory ? readFileSync(path.join(directory, 'SM_Tent_A.glb')) : fixtureGuard();
  await input.setInputFiles([
    { name: 'POLY_FantasyMale_Combat.glb', mimeType: 'model/gltf-binary', buffer: guard },
    { name: 'SM_Tent_A.glb', mimeType: 'model/gltf-binary', buffer: tent },
  ]);
  await expect(page.locator('#local-art-status')).toContainText('ready', { timeout: 30000 });
  expect(await page.evaluate(async () => {
    const { loadLocalArt, attachLocalGuard, attachLocalTent } = await import('/local-art.js');
    const { animateCharacter } = await import('/characters.js');
    const art = await loadLocalArt(document.querySelector('#local-art').files, material => material);
    const makeGuard = () => {
      const group = new art.guard.gltf.scene.constructor();
      group.userData.placeholder = new art.guard.gltf.scene.constructor(); group.add(group.userData.placeholder);
      attachLocalGuard(group, art.guard); return group;
    };
    const first = makeGuard(), second = makeGuard(), camp = new art.guard.gltf.scene.constructor();
    attachLocalTent(camp, art.tent); animateCharacter(first, 0.2, true, {});
    return {
      independent: first.userData.rig.root !== second.userData.rig.root && first.userData.rig.mixer !== second.userData.rig.mixer,
      firstState: first.userData.rig.state, secondState: second.userData.rig.state,
      tentChildren: camp.children.length,
    };
  })).toEqual({ independent: true, firstState: 'walk', secondState: 'idle', tentChildren: 1 });
  await page.locator('#player-name').fill('Local artwork');
  await page.locator('#room-name').fill('Local artwork test');
  await page.locator('#create-button').click();
  await expect(page.locator('#lobby')).toBeVisible();
  await page.locator('#map-choice').selectOption('fantasy');
  await page.locator('#start-button').click();
  await expect(page.locator('#hud')).toBeVisible({ timeout: 30000 });
  await page.waitForFunction(() => window.redDragon.state?.tick > 0);
  expect(assetRequests).toEqual([]);
  expect(errors).toEqual([]);
});
