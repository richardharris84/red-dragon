import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

function fixtureGuard(studio = false) {
  const original = readFileSync(new URL('../../client/assets/characters/knight.glb', import.meta.url));
  const oldLength = original.readUInt32LE(12);
  const json = JSON.parse(original.subarray(20, 20 + oldLength).toString());
  const clip = json.animations[0];
  const names = ['fixture-relax-378947', ...(studio ? [] : ['Walk_N', 'Run_N', 'Attack', 'Work', 'Cast'])];
  json.animations = names.map(name => ({ ...clip, name }));
  const text = Buffer.from(JSON.stringify(json)), paddedLength = Math.ceil(text.length / 4) * 4;
  const output = Buffer.alloc(20 + paddedLength + original.length - 20 - oldLength, 0x20);
  original.copy(output, 0, 0, 12); output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(paddedLength, 12); original.copy(output, 16, 16, 20);
  text.copy(output, 20); original.copy(output, 20 + paddedLength, 20 + oldLength);
  return output;
}

test('loads local Heartlands artwork without uploading it and starts Heartlands', async ({ page }) => {
  test.setTimeout(180000);
  await page.addInitScript(() => localStorage.setItem('red-dragon-graphics-v1', 'low'));
  const errors = [], assetRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/POLY_Fantasy|SM_(Tent|Tree|Bush|Rock|Crate|Firewood|Log)/.test(request.url())) assetRequests.push(request.url());
  });
  await page.goto('/');
  const input = page.locator('#local-art');
  await input.setInputFiles([{ name: 'wrong.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('bad') }]);
  await expect(page.locator('#local-art-status')).toContainText('Unsupported');
  const directory = process.env.LOCAL_ART_DIRECTORY;
  const names = [
    ...['Male', 'Female'].flatMap(character => ['Combat', 'Locomotion', 'Studio'].map(variant => `POLY_Fantasy${character}_${variant}.glb`)),
    ...['SM_Tent_A', 'SM_Tree_A_Full', 'SM_Tree_B_Full', 'SM_Tree_C_Full', 'SM_Bush_A', 'SM_Bush_B',
      'SM_Rock_Medium_A', 'SM_Rock_Medium_B', 'SM_Rock_Medium_C', 'SM_Crate', 'SM_Firewood_A', 'SM_Log_A'].map(name => `${name}.glb`),
  ];
  await input.setInputFiles(names.map(name => ({
    name, mimeType: 'model/gltf-binary',
    buffer: directory ? readFileSync(path.join(directory, name)) : fixtureGuard(name.endsWith('_Studio.glb')),
  })));
  await expect(page.locator('#local-art-status')).toContainText('ready', { timeout: 90000 });
  expect(await page.evaluate(async () => {
    const { loadLocalArt, attachLocalGuard, attachLocalCamp, attachLocalProp } = await import('/local-art.js');
    const { animateCharacter } = await import('/characters.js');
    const art = await loadLocalArt(document.querySelector('#local-art').files, material => material);
    const makeGuard = () => {
      const group = new art.guards[0].gltf.scene.constructor();
      group.userData.placeholder = new art.guards[0].gltf.scene.constructor(); group.add(group.userData.placeholder);
      attachLocalGuard(group, art.guards[0]); return group;
    };
    const first = makeGuard(), second = makeGuard(), camp = new art.guards[0].gltf.scene.constructor();
    attachLocalCamp(camp, art); attachLocalProp(camp, art.props.SM_Tree_A_Full, { height: 5.2 });
    animateCharacter(first, 0.2, true, {});
    const studio = await loadLocalArt([document.querySelector('#local-art').files[5]], material => material);
    return {
      independent: first.userData.rig.root !== second.userData.rig.root && first.userData.rig.mixer !== second.userData.rig.mixer,
      firstState: first.userData.rig.state, secondState: second.userData.rig.state,
      props: Object.keys(art.props).length, guards: art.guards.length, campChildren: camp.children.length,
      studioFallback: studio.guards[0].clips.attack === studio.guards[0].idle,
    };
  })).toEqual({ independent: true, firstState: 'walk', secondState: 'idle', props: 12, guards: 2, campChildren: 10, studioFallback: true });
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
