import { describe, expect, it } from 'vitest';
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
});
