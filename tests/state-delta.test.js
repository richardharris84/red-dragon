import { describe, expect, it } from 'vitest';
import { diffSnapshot, mergeSnapshot } from '../shared/state-delta.js';
import { createGame, snapshot, updateVision } from '../server/simulation.js';

function makeSnapshot(tick) {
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
    const before = makeSnapshot(4);
    const after = makeSnapshot(5);
    after.players[0].gold = 425;
    after.entities[0].hp = 75;
    after.entities.splice(50, 1);
    after.items.push({ id: 201, kind: 'salve', x: 12, z: 13 });

    const delta = diffSnapshot(before, after);
    expect(mergeSnapshot(before, delta)).toEqual(after);
  });

  it('removes fields that leave public state', () => {
    const before = makeSnapshot(4);
    before.entities[0].order = { action: 'move', point: { x: 1, z: 2 } };
    const after = makeSnapshot(5);
    after.entities[0].hp = 100;

    const delta = diffSnapshot(before, after);
    expect(mergeSnapshot(before, delta).entities[0].order).toBeUndefined();
  });

  it('merges nested production queues and construction changes', () => {
    const before = makeSnapshot(4);
    before.entities[0].type = 'building';
    before.entities[0].construction = 10;
    before.entities[0].queue = [];
    const after = makeSnapshot(5);
    after.entities[0].type = 'building';
    after.entities[0].construction = 0;
    after.entities[0].queue = [{ kind: 'ranger', remaining: 20, time: 20 }];

    const merged = mergeSnapshot(before, diffSnapshot(before, after));
    expect(merged.entities[0].construction).toBe(0);
    expect(merged.entities[0].queue).toEqual([{ kind: 'ranger', remaining: 20, time: 20 }]);
  });

  it('removes units leaving vision and never sends changes to hidden units', () => {
    const slots = [0, 1].map(id => ({
      name: `Player ${id}`, controller: 'human', hero: 'warden', team: id, island: id,
    }));
    const game = createGame(slots, 42, { multiIsland: true });
    const observer = game.entities.find(entity => entity.owner === 0 && entity.kind === 'worker');
    const enemies = game.entities.filter(entity => entity.owner === 1 && entity.kind === 'worker');
    const [seen, hidden] = enemies;
    const home = { x: seen.x, z: seen.z };
    Object.assign(seen, { x: observer.x, z: observer.z });
    const item = { id: game.nextId++, kind: 'salve', x: observer.x, z: observer.z };
    game.items.push(item);
    updateVision(game);
    const before = JSON.parse(JSON.stringify(snapshot(game, 0, true)));
    expect(before.entities.some(entity => entity.id === seen.id)).toBe(true);
    expect(before.entities.some(entity => entity.id === hidden.id)).toBe(false);
    expect(before.items.some(value => value.id === item.id)).toBe(true);

    Object.assign(seen, home, { hp: seen.hp - 1 });
    Object.assign(item, home);
    hidden.hp -= 1;
    updateVision(game);
    const after = JSON.parse(JSON.stringify(snapshot(game, 0, true)));
    const delta = diffSnapshot(before, after);
    expect(delta.entities.removed).toContain(seen.id);
    expect(delta.items.removed).toContain(item.id);
    expect(delta.entities.changed?.some(entity => entity.id === seen.id || entity.id === hidden.id)).not.toBe(true);
    expect(mergeSnapshot(before, delta)).toEqual(after);

    seen.hp -= 1; hidden.hp -= 1; item.x += 1;
    const stillHidden = JSON.parse(JSON.stringify(snapshot(game, 0, true)));
    const next = diffSnapshot(after, stillHidden);
    expect(next.entities?.changed?.some(entity => entity.id === seen.id || entity.id === hidden.id)).not.toBe(true);
    expect(next.items?.changed?.some(value => value.id === item.id)).not.toBe(true);
    expect(mergeSnapshot(after, next)).toEqual(stillHidden);

    Object.assign(seen, { x: observer.x, z: observer.z });
    updateVision(game);
    const revealed = JSON.parse(JSON.stringify(snapshot(game, 0, true)));
    const reveal = diffSnapshot(stillHidden, revealed);
    const reappeared = reveal.entities.changed.find(entity => entity.id === seen.id);
    expect(reappeared).toMatchObject({ id: seen.id });
    expect(reappeared).not.toHaveProperty('order');
    expect(mergeSnapshot(stillHidden, reveal)).toEqual(revealed);
  });

  it('reduces a stable battlefield snapshot by at least 50 percent', () => {
    const before = makeSnapshot(4);
    const after = makeSnapshot(5);
    for (const entity of after.entities) entity.x += 0.1;
    after.players[0].gold = 449;
    const fullBytes = Buffer.byteLength(JSON.stringify(after));
    const deltaBytes = Buffer.byteLength(JSON.stringify(diffSnapshot(before, after)));
    expect(deltaBytes).toBeLessThan(fullBytes * 0.5);
  });
});
