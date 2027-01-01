import { describe, expect, it } from 'vitest';
import { commandPoint, feedbackLifetime } from '../client/command-feedback.js';

describe('instant command feedback', () => {
  it('finds a local point from ground and cast orders', () => {
    expect(commandPoint({ action: 'move', point: { x: 12, z: 34 } })).toEqual({ x: 12, z: 34 });
    expect(commandPoint({ action: 'cast', point: { x: 8, z: 9 } })).toEqual({ x: 8, z: 9 });
  });

  it('uses the latest snapshot for target feedback', () => {
    const entities = [{ id: 7, x: 21, z: 18 }, { id: 8, x: 30, z: 40 }];
    expect(commandPoint({ action: 'attack', target: 8 }, entities)).toEqual({ x: 30, z: 40 });
  });

  it('uses visible items rather than entities for pickup feedback', () => {
    const entities = [{ id: 7, x: 1, z: 2 }];
    const items = [{ id: 7, x: 21, z: 18 }];
    expect(commandPoint({ action: 'pickup', target: 7 }, entities, items)).toEqual({ x: 21, z: 18 });
    expect(commandPoint({ action: 'pickup', target: 7 }, entities, [])).toBeNull();
  });

  it('does not invent a point for stop or absent targets', () => {
    expect(commandPoint({ action: 'stop' }, [])).toBeNull();
    expect(commandPoint({ action: 'gather', target: 99 }, [])).toBeNull();
  });

  it('keeps success and failure feedback briefly distinguishable', () => {
    expect(feedbackLifetime()).toBe(1);
    expect(feedbackLifetime(true)).toBe(0.35);
    expect(feedbackLifetime(false)).toBe(0.8);
  });
});
