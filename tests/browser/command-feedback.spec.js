import { expect, test } from '@playwright/test';

test('draws selection and order feedback in the next frame before acknowledgement', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 960, height: 720 });
  await page.route('**/feedback-preview', route => route.fulfill({
    contentType: 'text/html',
    body: `<html><body style="margin:0"><div id="preview" style="width:100vw;height:100vh"></div>
      <script type="module">
        import { Battlefield } from '/scene.js';
        window.errors = [];
        window.scene = new Battlefield(document.getElementById('preview'), error => window.errors.push(error), { quality: 'low' });
        scene.setView({
          you: 0, tick: 1, players: [{ id: 0, team: 0, controller: 'human' }],
          entities: [{ id: 1, type: 'unit', kind: 'worker', owner: 0, team: 0,
            x: 48, z: 42, radius: 0.7, hp: 100, maxHp: 100 }],
          items: [{ id: 2, kind: 'salve', x: 51, z: 42 }],
          fog: Array(48 * 48).fill(2), effects: [], projectiles: [],
        });
        scene.target.set(48, 0, 42); scene.zoom = 18;
      </script></body></html>`,
  }));
  await page.goto('/feedback-preview');
  await page.waitForFunction(() => window.scene?.models.has(1));
  const result = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => {
    const { scene } = window;
    scene.setSelection([1]);
    scene.anticipateOrder(1, { action: 'move', point: { x: 45, z: 42 } });
    scene.anticipateOrder(2, { action: 'cast', point: { x: 48, z: 39 } });
    scene.anticipateOrder(3, { action: 'pickup', target: 2 });
    const selection = scene.models.get(1).userData.ring;
    const markers = [1, 2, 3].map(seq => scene.orderMarkers.get(seq));
    const drawn = [false, false, false, false];
    selection.onAfterRender = () => { drawn[0] = true; };
    markers.forEach((marker, index) => {
      if (marker) marker.ring.onAfterRender = () => { drawn[index + 1] = true; };
    });
    requestAnimationFrame(() => {
      const pickupPoint = markers[2] && { x: markers[2].ring.position.x, z: markers[2].ring.position.z };
      scene.acknowledgeOrder(1, true);
      scene.acknowledgeOrder(2, false);
      resolve({ drawn, pickupPoint, colors: markers.slice(0, 2).map(marker => marker.ring.material.color.getHexString()),
        errors: window.errors });
    });
  })));
  expect(result).toEqual({ drawn: [true, true, true, true], pickupPoint: { x: 51, z: 42 },
    colors: ['b2ecb6', 'f05b53'], errors: [] });
  expect(errors).toEqual([]);
});
