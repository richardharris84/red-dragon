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
  it('compresses sparse visibility and falls back when run lengths do not help', () => {
    const visible = new Uint8Array(65536), explored = new Uint8Array(65536);
    visible.fill(1, 2000, 2040);
    explored.fill(1, 4000, 4100);
    const raw = packFog(visible, explored), compact = packFog(visible, explored, true);
    expect(compact.startsWith('~')).toBe(true);
    expect(compact.length).toBeLessThan(raw.length / 10);
    expect([...unpackFog(compact, visible.length)]).toEqual([...unpackFog(raw, visible.length)]);
    const alternating = Uint8Array.from({ length: 256 }, (_, i) => Number(Math.floor(i / 4) % 2 === 0));
    expect(packFog(alternating, alternating, true)).toBe(packFog(alternating, alternating));
  });
  it('rejects malformed or overlong compressed runs', () => {
    const encoded = bytes => `~${Buffer.from(bytes).toString('base64')}`;
    expect(() => unpackFog(encoded([1]), 8)).toThrow();
    expect(() => unpackFog(encoded([0, 0]), 8)).toThrow();
    expect(() => unpackFog(encoded([3, 0]), 8)).toThrow();
    expect(() => unpackFog(encoded([1, 0]), 8)).toThrow();
    expect(() => unpackFog(encoded([2, 3]), 8)).toThrow();
  });
  it('encodes identical bytes in Node and browsers for all partial-byte lengths', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 127, 128, 129, 65536]) {
      const visible = Uint8Array.from({ length }, (_, i) => Number(i % 7 === 0));
      const explored = Array.from({ length }, (_, i) => Number(i % 3 === 0));
      const expected = Array.from(visible, (value, i) => value ? 2 : explored[i] ? 1 : 0);
      const node = packFog(visible, explored);
      const compactNode = packFog(visible, explored, true);
      try {
        vi.stubGlobal('Buffer', undefined);
        const browser = packFog(visible, explored);
        expect(browser).toBe(node);
        expect([...unpackFog(browser, length)]).toEqual(expected);
        const compact = packFog(visible, explored, true);
        expect(compact).toBe(compactNode);
        expect([...unpackFog(compact, length)]).toEqual(expected);
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });
});
