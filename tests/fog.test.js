import { describe, expect, it, vi } from 'vitest';
import { packFog, unpackFog } from '../shared/fog.js';

describe('packed match visibility', () => {
  it('round-trips visible, explored and unexplored cells including incomplete bytes', () => {
    const visible = Uint8Array.from([1, 0, 0, 1, 0, 1, 0]);
    const explored = [1, 1, 0, 0, 0, 1, 1];
    expect([...unpackFog(packFog(visible, explored), visible.length)]).toEqual([2, 1, 0, 2, 0, 2, 1]);
  });
  it('rejects invalid lengths and fog values', () => {
    expect(() => unpackFog('AA==', 8)).toThrow();
    expect(() => unpackFog('Aw==', 1)).toThrow();
  });
  it('encodes identical bytes in Node and browsers for all partial-byte lengths', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 127, 128, 129, 65536]) {
      const visible = Uint8Array.from({ length }, (_, i) => Number(i % 7 === 0));
      const explored = Array.from({ length }, (_, i) => Number(i % 3 === 0));
      const expected = Array.from(visible, (value, i) => value ? 2 : explored[i] ? 1 : 0);
      const node = packFog(visible, explored);
      try {
        vi.stubGlobal('Buffer', undefined);
        const browser = packFog(visible, explored);
        expect(browser).toBe(node);
        expect([...unpackFog(browser, length)]).toEqual(expected);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });
});
