import { describe, expect, it } from 'vitest';
import { SnapshotBuffer } from '../client/interpolation.js';

const snapshot = (tick, x, z = 10) => ({
  tick,
  entities: [{ id: 1, type: 'unit', kind: 'worker', x, z }],
  items: [],
});

describe('snapshot interpolation', () => {
  it('renders 150 ms in the past and interpolates entity positions', () => {
    const buffer = new SnapshotBuffer(150);
    buffer.push(snapshot(4, 10), 1000);
    buffer.push(snapshot(8, 20), 1200);

    expect(buffer.sample(1150).entities[0].x).toBe(10);
    expect(buffer.sample(1250).entities[0].x).toBe(15);
    expect(buffer.sample(1300).entities[0].x).toBe(17.5);
  });

  it('holds the oldest or newest snapshot outside the buffered window', () => {
    const buffer = new SnapshotBuffer(150);
    buffer.push(snapshot(4, 10), 1000);
    buffer.push(snapshot(8, 20), 1200);

    expect(buffer.sample(1100).entities[0].x).toBe(10);
    expect(buffer.sample(1400).entities[0].x).toBe(20);
  });

  it('keeps moving at 5 Hz with 150 ms latency and alternating 50 ms jitter', () => {
    const buffer = new SnapshotBuffer();
    let next = 0, previous = null, measured = 0;
    for (let frame = 0; frame <= 300; frame++) {
      const now = frame * 1000 / 60;
      while (next * 200 + 150 + (next % 2 ? 50 : -50) <= now) {
        const receivedAt = next * 200 + 150 + (next % 2 ? 50 : -50);
        buffer.push(snapshot(next * 4, next), receivedAt);
        next++;
      }
      const position = buffer.sample(now)?.entities[0].x;
      if (now >= 1000 && previous !== null) {
        expect(position).toBeGreaterThan(previous);
        measured++;
      }
      if (position !== undefined) previous = position;
    }
    expect(measured).toBeGreaterThan(200);
  });

  it('accepts no entity from a snapshot that did not contain it', () => {
    const buffer = new SnapshotBuffer(150);
    buffer.push(snapshot(4, 10), 1000);
    buffer.push({ tick: 8, entities: [{ id: 2, type: 'unit', kind: 'worker', x: 30, z: 10 }], items: [] }, 1200);

    const sampled = buffer.sample(1300);
    expect(sampled.entities.map(entity => entity.id)).toEqual([2]);
  });

  it('replaces duplicate ticks and bounds retained snapshots', () => {
    const buffer = new SnapshotBuffer(150, 3);
    buffer.push(snapshot(4, 10), 1000);
    buffer.push(snapshot(4, 11), 1100);
    buffer.push(snapshot(8, 20), 1200);
    buffer.push(snapshot(12, 30), 1300);

    expect(buffer.snapshots).toHaveLength(3);
    expect(buffer.snapshots.at(-1).view.entities[0].x).toBe(30);
    expect(buffer.snapshots[0].view.entities[0].x).toBe(11);
  });
});
