import { describe, expect, it } from 'vitest';
import { loadLocalArt } from '../client/local-art.js';

function glb(name, json) {
  const contents = new TextEncoder().encode(JSON.stringify(json));
  const bytes = new Uint8Array(20 + contents.length), header = new DataView(bytes.buffer);
  header.setUint32(0, 0x46546c67, true); header.setUint32(4, 2, true);
  header.setUint32(8, bytes.length, true); header.setUint32(12, contents.length, true);
  header.setUint32(16, 0x4e4f534a, true); bytes.set(contents, 20);
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer };
}

describe('local artwork', () => {
  it('requires both specifically named files', async () => {
    await expect(loadLocalArt([], material => material)).rejects.toThrow('Select exactly');
  });

  it('rejects external buffer and image references before loading', async () => {
    for (const json of [
      { buffers: [{ uri: 'https://example.com/data.bin' }] },
      { buffers: [{}], images: [{ uri: 'https://example.com/image.png' }] },
      { buffers: [{ uri: '' }] },
    ]) {
      const guard = glb('POLY_FantasyMale_Combat.glb', json);
      const tent = glb('SM_Tent_A.glb', { buffers: [{}] });
      await expect(loadLocalArt([guard, tent], material => material)).rejects.toThrow('must contain all assets internally');
    }
  });
});
