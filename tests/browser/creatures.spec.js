import { expect, test } from '@playwright/test';

test('renders computer creatures and replaces them when ownership changes', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /shader error|THREE.WebGLProgram/i.test(message.text())) errors.push(message.text());
  });
  await page.route('**/creature-preview', route => route.fulfill({
    contentType: 'text/html',
    body: `<html><body style="margin:0"><div id="preview" style="width:100vw;height:100vh"></div>
      <script type="module">
        import { Battlefield } from '/scene.js';
        window.errors = [];
        window.scene = new Battlefield(document.getElementById('preview'), error => window.errors.push(error), { quality: 'low' });
        const kinds = ['worker', 'ranger', 'mender', 'guard', 'hero'];
        const entities = kinds.map((kind, i) => ({
          id: i + 1, type: 'unit', kind, archetype: kind === 'hero' ? 'warden' : undefined,
          owner: 1, team: 0, x: 42 + i * 3, z: 42, radius: 0.7, hp: 100, maxHp: 100,
          order: kind === 'worker' ? { action: 'gather' } : null,
        }));
        entities.push({ ...entities[0], id: 6, owner: 0, x: 48, z: 38 });
        window.data = { you: 0, tick: 1, players: [
          { id: 0, team: 0, controller: 'human' }, { id: 1, team: 0, controller: 'ai' },
        ], entities, fog: Array(48 * 48).fill(2), items: [], effects: [], projectiles: [] };
        scene.setView(data); scene.target.set(48, 0, 41); scene.zoom = 18;
      </script></body></html>`,
  }));
  await page.goto('/creature-preview');
  await page.waitForFunction(() => window.scene?.models.get(6)?.userData.rig);
  expect(await page.evaluate(() => [1, 2, 3, 4, 5].map(id =>
    window.scene.models.get(id).userData.creature.root.name))).toEqual(['goblin', 'goblin', 'goblin', 'orc', 'orc']);
  await page.screenshot({ path: test.info().outputPath('computer-creatures.png') });
  const result = await page.evaluate(() => {
    const { scene, data } = window;
    const old = scene.models.get(1);
    scene.selected.add(1);
    scene.setView({ ...data, tick: 2, entities: data.entities.map(e => e.id === 1 ? { ...e, owner: 0 } : e) });
    const human = scene.models.get(1);
    const changed = old !== human && old.userData.disposed && !human.userData.creature && human.userData.ring.visible;
    scene.setView({ ...data, tick: 3 });
    const restored = scene.models.get(1).userData.creature.root.name;
    scene.setView({ ...data, tick: 4, players: data.players.map(p => p.id === 1 ? { ...p, controller: 'human' } : p) });
    return { changed, restored, controllerChanged: !scene.models.get(2).userData.creature, errors: window.errors };
  });
  expect(result).toEqual({ changed: true, restored: 'goblin', controllerChanged: true, errors: [] });
  expect(errors).toEqual([]);
});
