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
  it('rejects empty, unsupported, or duplicate selections', async () => {
    await expect(loadLocalArt([], material => material)).rejects.toThrow('Select at least one');
    await expect(loadLocalArt([{ name: 'other.glb' }], material => material)).rejects.toThrow('Unsupported');
    await expect(loadLocalArt([{ name: 'SM_Tent_A.glb' }, { name: 'SM_Tent_A.glb' }], material => material)).rejects.toThrow('unique');
  });

  it('rejects external buffer and image references before loading', async () => {
    for (const json of [
      { buffers: [{ uri: 'https://example.com/data.bin' }] },
      { buffers: [{}], images: [{ uri: 'https://example.com/image.png' }] },
      { buffers: [{ uri: '' }] },
    ]) {
      const tent = glb('SM_Tent_A.glb', json);
      await expect(loadLocalArt([tent], material => material)).rejects.toThrow('must contain all assets internally');
    }
  });
});
