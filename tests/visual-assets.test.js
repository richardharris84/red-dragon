import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { surfaceHeight } from '../client/terrain.js';
import { STARTS, land } from '../shared/content.js';

describe('compact animated character artwork', () => {
  it('keeps the combined download below 2.1 MB and preserves valid embedded buffer and animation references', () => {
    let bytes = 0;
    for (const name of ['knight', 'mage', 'rogue']) {
      const file = readFileSync(new URL(`../client/assets/characters/${name}.glb`, import.meta.url));
      bytes += file.length;
      expect(file.readUInt32LE(8)).toBe(file.length);
      const jsonLength = file.readUInt32LE(12), model = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
      const binLength = file.readUInt32LE(20 + jsonLength);
      expect(model.buffers[0].byteLength).toBe(binLength);
      for (const view of model.bufferViews) expect((view.byteOffset || 0) + view.byteLength).toBeLessThanOrEqual(binLength);
      for (const accessor of model.accessors) expect(model.bufferViews[accessor.bufferView]).toBeDefined();
      for (const animation of model.animations) for (const sampler of animation.samplers) {
        expect(model.accessors[sampler.input]).toBeDefined();
        expect(model.accessors[sampler.output]).toBeDefined();
      }
      for (const mesh of model.meshes) for (const primitive of mesh.primitives) {
        for (const accessor of Object.values(primitive.attributes)) expect(model.accessors[accessor]).toBeDefined();
        if (primitive.indices !== undefined) expect(model.accessors[primitive.indices]).toBeDefined();
      }
      for (const skin of model.skins) expect(model.accessors[skin.inverseBindMatrices]).toBeDefined();
      for (const image of model.images) expect(model.bufferViews[image.bufferView]).toBeDefined();
    }
    expect(bytes).toBeLessThan(2100000);
  });
  it('keeps starting economies level while adding bounded inland relief without changing navigable land', () => {
    for (const start of STARTS) expect(surfaceHeight(start.x, start.z)).toBe(0.15);
    const heights = [];
    for (let x = 0; x <= 96; x += 2) for (let z = 0; z <= 96; z += 2) {
      const height = surfaceHeight(x, z);
      if (!land(x, z)) expect(height).toBe(-0.3);
      else { expect(height).toBeGreaterThanOrEqual(0.15); expect(height).toBeLessThanOrEqual(1.75); heights.push(height); }
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.5);
  });
});
