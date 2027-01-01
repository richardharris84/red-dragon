import { describe, expect, it } from 'vitest';
import { diffSnapshot, mergeSnapshot } from '../shared/state-delta.js';

function snapshot(tick) {
  return {
    tick, winner: null, you: 0,
    map: { width: 96, height: 96 },
    players: [{ id: 0, name: 'Hero', gold: 450 }, { id: 1, name: 'Elf', gold: 300 }],
    entities: Array.from({ length: 100 }, (_, id) => ({ id, type: 'unit', kind: 'guard', x: tick + id, z: 20, hp: 100 })),
    items: [], projectiles: [], effects: [], fogPacked: tick % 2 ? '~A' : '~B',
  };
}

describe('state snapshots', () => {
  it('merges entity, player and scalar changes back to a complete view', () => {
    const before = snapshot(4);
    const after = snapshot(5);
    after.players[0].gold = 425;
    after.entities[0].hp = 75;
    after.entities.splice(50, 1);
    after.items.push({ id: 201, kind: 'salve', x: 12, z: 13 });

    const delta = diffSnapshot(before, after);
    expect(mergeSnapshot(before, delta)).toEqual(after);
  });

  it('removes fields that leave public state', () => {
    const before = snapshot(4);
    before.entities[0].order = { action: 'move', point: { x: 1, z: 2 } };
    const after = snapshot(5);
    after.entities[0].hp = 100;

    const delta = diffSnapshot(before, after);
    expect(mergeSnapshot(before, delta).entities[0].order).toBeUndefined();
  });

  it('reduces a stable battlefield snapshot by at least 50 percent', () => {
    const before = snapshot(4);
    const after = snapshot(5);
    for (const entity of after.entities) entity.x += 0.1;
    after.players[0].gold = 449;
    const fullBytes = Buffer.byteLength(JSON.stringify(after));
    const deltaBytes = Buffer.byteLength(JSON.stringify(diffSnapshot(before, after)));
    expect(deltaBytes).toBeLessThan(fullBytes * 0.5);
  });
});
