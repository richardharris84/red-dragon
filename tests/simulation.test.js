import { describe, expect, it } from 'vitest';
import { createGame, applyCommand, stepGame, snapshot, stats, placement, updateVision, spawnUnit, spawnBuilding } from '../server/simulation.js';
import { hurt } from '../server/systems/combat.js';
import { BUILDINGS, STARTS, cellIndex, distance } from '../shared/content.js';
import { findPath, blockedCells } from '../server/navigation.js';
import { placementPreview } from '../shared/placement.js';
import { unpackFog } from '../shared/fog.js';
import { messageSchema } from '../shared/protocol.js';
import { mapLand } from '../shared/islands.js';

const slots = (mode = 'ffa', ai = false) => [0, 1, 2].map(i => ({ name: `Player ${i}`, controller: ai ? 'ai' : 'human', hero: ['warden', 'mage', 'tide'][i], team: mode === 'teams' ? (i ? 1 : 0) : i }));
const own = (s, kind, owner = 0) => s.entities.find(e => e.owner === owner && e.kind === kind);
function run(s, ticks) { for (let i = 0; i < ticks; i++) stepGame(s); }

describe('authoritative RTS', () => {
  it('preserves selected race in player snapshots and defaults older slots to Human', () => {
    const participants = slots();
    participants[0].race = 'elf';
    const game = createGame(participants);
    expect(snapshot(game, 0).players.map(player => player.race)).toEqual(['elf', 'human', 'human']);
    delete game.players[1].race;
    expect(snapshot(game, 0).players[1].race).toBe('human');
    expect(messageSchema.safeParse({ type: 'profile', name: 'Player', hero: 'warden', race: 'dwarf' }).success).toBe(false);
  });
  it('creates reachable connected Heartlands starts and camps for each supported roster size', () => {
    for (const humans of [1, 2, 3, 4]) for (const seed of [1, 42]) {
      const participants = Array.from({ length: humans * 3 }, (_, i) => ({
        name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human', hero: 'warden', team: i, island: Math.floor(i / 3),
      }));
      const game = createGame(participants, seed, { multiIsland: true, mapKind: 'fantasy' });
      expect(game.map.kind).toBe('fantasy');
      expect(game.entities.filter(entity => entity.camp !== undefined)).toHaveLength(humans * 4);
      for (const [index, region] of game.map.islands.entries()) {
        expect(game.entities.filter(entity => entity.camp === index)).toHaveLength(4);
        for (const [x, z, halfWidth, halfDepth] of [
          [-7, -2, 1.9, 1.9], [7, -2, 1.9, 1.9], [0, -6, 1.6, 1.6],
          [-12, 7, 2.25, 2.25], [12, 7, 2.25, 2.25],
        ]) {
          for (const entity of game.entities) {
            const dx = Math.max(0, Math.abs(entity.x - region.x - x) - halfWidth);
            const dz = Math.max(0, Math.abs(entity.z - (region.z - 13) - z) - halfDepth);
            expect(Math.hypot(dx, dz)).toBeGreaterThanOrEqual(entity.radius);
          }
        }
      }
      const overlaps = [];
      for (const [index, entity] of game.entities.entries()) {
        expect(mapLand(game.map, entity.x, entity.z)).toBe(true);
        for (const other of game.entities.slice(index + 1))
          if (distance(entity, other) < entity.radius + other.radius) overlaps.push([entity.id, other.id]);
      }
      expect(overlaps).toEqual([]);
      const start = game.starts[0], end = game.starts.at(-1);
      if (humans > 1) {
        const path = findPath(start, end, new Set(), 2, game.map);
        expect(path.length).toBeGreaterThan(0);
        expect(distance(path.at(-1), end)).toBeLessThanOrEqual(2);
      }
      expect(mapLand(game.map, 0, 0)).toBe(false);
    }
  });
  it('pays a Heartlands camp reward only to the final guard defeating unit owner', () => {
    const participants = [0, 1].map(i => ({ name: `Player ${i}`, controller: 'human', hero: 'warden', team: i, island: i }));
    const make = () => createGame(participants, 42, { multiIsland: true, mapKind: 'fantasy' });
    const strike = (game, guard, source) => {
      game.projectiles.push({ id: game.nextId++, source, kind: 'ranger', target: guard.id,
        x: guard.x, z: guard.z, targetPoint: { x: guard.x, z: guard.z }, damage: 1000, ttl: 3 });
      stepGame(game);
    };
    let game = make();
    const guards = game.entities.filter(entity => entity.camp === 0);
    for (const guard of guards.slice(0, -1)) {
      strike(game, guard, { owner: 0, team: 0, type: 'unit' });
      expect(game.players[0].gold).toBe(450);
    }
    game = JSON.parse(JSON.stringify(game));
    expect(Array.isArray(game.explored[0])).toBe(true);
    expect(game.explored[0]).toHaveLength(game.map.width * game.map.height / 4);
    strike(game, game.entities.find(entity => entity.id === guards.at(-1).id), { owner: 1, team: 1, type: 'unit' });
    expect(game.players.map(player => player.gold)).toEqual([450, 650]);
    expect(game.items).toEqual([]);
    stepGame(game);
    expect(game.players[1].gold).toBe(650);

    for (const source of [{ owner: -1, team: -1, type: 'unit' }, { owner: 0, team: 0, type: 'building' }]) {
      const other = make(), guards = other.entities.filter(entity => entity.camp === 0);
      for (const guard of guards.slice(0, -1)) strike(other, guard, { owner: 0, team: 0, type: 'unit' });
      strike(other, guards.at(-1), source);
      expect(other.players.map(player => player.gold)).toEqual([450, 450]);
    }
  });
  it('credits a camp cleared by a ranged unit projectile', () => {
    const participants = [0, 1].map(i => ({ name: `Player ${i}`, controller: 'human', hero: 'warden', team: i, island: i }));
    const game = createGame(participants, 42, { multiIsland: true, mapKind: 'fantasy' });
    const guards = game.entities.filter(entity => entity.camp === 0), last = guards.at(-1);
    game.entities = game.entities.filter(entity => entity.camp !== 0 || entity.id === last.id);
    last.hp = 1;
    const ranger = spawnUnit(game, 0, 'ranger', { x: last.x + 5, z: last.z });
    updateVision(game);
    expect(applyCommand(game, 0, { action: 'attack', ids: [ranger.id], target: last.id }).ok).toBe(true);
    for (let i = 0; i < 20 && game.players[0].gold === 450; i++) stepGame(game);
    expect(game.players[0].gold).toBe(650);
    expect(game.entities.some(entity => entity.id === last.id)).toBe(false);
  });
  it('settlement guards attack approaching player units', () => {
    const participants = [{ name: 'Player', controller: 'human', hero: 'warden', team: 0, island: 0 }];
    const game = createGame(participants, 42, { multiIsland: true, mapKind: 'fantasy' });
    const guard = game.entities.find(entity => entity.camp === 0);
    const worker = spawnUnit(game, 0, 'worker', { x: guard.x, z: guard.z + 2.5 });
    const hp = worker.hp;
    run(game, 10);
    expect(guard.attackTick).toBeDefined();
    expect(worker.hp).toBeLessThan(hp);
  });
  it('starts full island rosters on land without overlapping entities', () => {
    for (const humans of [1, 2, 3, 4, 5, 6, 7, 8]) for (const seed of [1, 42]) {
      const participants = Array.from({ length: humans * 3 }, (_, i) => ({
        name: `Player ${i}`, controller: i % 3 ? 'ai' : 'human',
        hero: 'warden', team: i, island: Math.floor(i / 3),
      }));
      const s = createGame(participants, seed, { multiIsland: true });
      const overlaps = [];
      for (const [i, entity] of s.entities.entries()) {
        if (entity.owner >= 0) {
          expect(mapLand(s.map, entity.x, entity.z)).toBe(true);
          if (entity.type === 'building') {
            for (const [dx, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]])
              expect(mapLand(s.map, entity.x + dx * entity.radius, entity.z + dz * entity.radius)).toBe(true);
          }
        }
        for (const other of s.entities.slice(i + 1))
          if (distance(entity, other) < entity.radius + other.radius) overlaps.push([entity.id, other.id]);
      }
      expect(overlaps).toEqual([]);
      const blocked = blockedCells(s);
      for (let owner = 0; owner < participants.length; owner++) {
        const worker = own(s, 'worker', owner);
        for (const kind of ['gold', 'lumber']) {
          const resource = s.entities.filter(entity => entity.kind === kind)
            .sort((a, b) => distance(a, worker) - distance(b, worker))[0];
          expect(resource).toBeDefined();
          const stop = resource.radius + 3.5;
          if (distance(worker, resource) <= stop) continue;
          const path = findPath(worker, resource, blocked, stop, s.map);
          expect(path.length, `${humans} humans, seed ${seed}, owner ${owner}, ${kind}`).toBeGreaterThan(0);
          expect(distance(path.at(-1), resource)).toBeLessThanOrEqual(stop);
        }
      }
    }
  }, 30000);
  it('initializes multi-island matches with separate vision and map-aware commands', () => {
    const participants = Array.from({ length: 6 }, (_, i) => ({
      name: `Player ${i}`, controller: i % 3 === 0 ? 'human' : 'ai',
      hero: 'warden', team: i, island: Math.floor(i / 3),
    }));
    const s = createGame(participants, 42, { multiIsland: true });
    expect(s.players).toHaveLength(6);
    expect(s.map.islands).toHaveLength(2);
    expect(s.starts[0]).not.toEqual(s.starts[3]);
    expect(s.explored[0]).toHaveLength(s.map.width * s.map.height / 4);
    expect(snapshot(s, 0).entities.some(e => e.owner === 3)).toBe(false);
    expect(snapshot(s, 0).starts).toBeUndefined();
    expect(snapshot(s, 0).map.islands[0].sites).toBeUndefined();
    const worker = own(s, 'worker', 3);
    expect(worker.x).toBeGreaterThan(96);
    expect(applyCommand(s, 3, { action: 'move', ids: [worker.id], point: s.starts[3] }).ok).toBe(true);
    expect(messageSchema.safeParse({ type: 'command', seq: 1, command: { action: 'move', ids: [worker.id], point: s.starts[3] } }).success).toBe(true);
    expect(applyCommand(s, 3, { action: 'move', ids: [worker.id], point: { x: s.map.width + 1, z: 0 } }).ok).toBe(false);
    expect(placement(s, 'tower', { x: 0, z: 0 })).toBe(false);
    const view = snapshot(s, 3);
    view.fog = unpackFog(view.fogPacked, s.map.width * s.map.height / 4);
    expect(placementPreview('tower', { x: 0, z: 0 }, view)).toBe('invalid');
    expect(() => stepGame(s)).not.toThrow();
  });
  it('holds the Red Dragon shrine, rewards the controlling team, and dispatches AI armies', () => {
    const participants = [
      { name: 'Human', controller: 'human', hero: 'warden', team: 0, island: 0 },
      { name: 'AI', controller: 'ai', hero: 'warden', team: 1, island: 0, difficulty: 'normal' },
    ];
    const s = createGame(participants, 42, { multiIsland: true });
    expect(s.shrine.active).toBe(false);
    s.tick = 0;
    stepGame(s);
    expect(s.shrine.active).toBe(true);
    const human = own(s, 'hero', 0), ai = own(s, 'hero', 1);
    human.x = s.shrine.x; human.z = s.shrine.z;
    ai.x = s.shrine.x + 15; ai.z = s.shrine.z;
    s.ai[1].next = 0;
    for (let i = 0; i < 3; i++) spawnUnit(s, 1, 'guard', { x: ai.x + i * 0.1, z: ai.z });
    stepGame(s);
    expect(s.shrine.controllerTeam).toBe(0);
    expect(s.entities.some(entity => entity.owner === 1 && entity.type === 'unit' && entity.order?.action === 'attackMove')).toBe(true);
    s.tick = 1199;
    const gold = s.players[0].gold, lumber = s.players[0].lumber;
    stepGame(s);
    expect(s.players[0].gold).toBe(gold + 300);
    expect(s.players[0].lumber).toBe(lumber + 120);
  });
  it('explains closed causeway build failures with a reopening timer', () => {
    const participants = [
      { name: 'Human', controller: 'human', hero: 'warden', team: 0, island: 0 },
      { name: 'Guest', controller: 'human', hero: 'mage', team: 1, island: 1 },
    ];
    const s = createGame(participants, 42, { multiIsland: true });
    const worker = own(s, 'worker', 0), bridge = s.map.bridges[0];
    const a = s.map.islands[bridge.from - 1], b = s.map.islands[bridge.to - 1];
    const point = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    worker.x = point.x; worker.z = point.z;
    updateVision(s);
    s.tick = 900;
    const result = applyCommand(s, 0, { action: 'build', ids: [worker.id], kind: 'tower', point });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/causeway is closed.*reopens in 30s/i);
  });
  it('moves a ground unit across two bridges in the four-island grid', () => {
    const participants = Array.from({ length: 4 }, (_, i) => ({
      name: `Player ${i}`, controller: 'human', hero: 'warden', team: i, island: i,
    }));
    const s = createGame(participants, 42, { multiIsland: true });
    const worker = own(s, 'worker'), start = s.map.islands[0], destination = s.map.islands[2];
    s.entities = s.entities.filter(e => e.id === worker.id || e.kind === 'keep');
    Object.assign(worker, { x: start.x, z: start.z });
    const order = applyCommand(s, 0, { action: 'move', ids: [worker.id], point: { x: destination.x, z: destination.z } });
    expect(order.ok).toBe(true);
    for (let i = 0; i < 1800 && worker.order; i++) stepGame(s);
    expect(worker.order).toBeNull();
    expect(distance(worker, destination)).toBeLessThan(3);
  }, 30000);
  it('leaves unassigned grid islands neutral when five humans use the 3x3 layout', () => {
    const participants = Array.from({ length: 10 }, (_, i) => ({
      name: `Player ${i}`, controller: i % 2 ? 'ai' : 'human',
      hero: 'warden', team: i, island: Math.floor(i / 2),
    }));
    const s = createGame(participants, 42, { multiIsland: true });
    expect(s.map.islands).toHaveLength(9);
    expect(s.map.islands[4]).toMatchObject({ id: 5, empty: true, sites: [] });
    expect(new Set(s.starts.map(start => JSON.stringify(start))).size).toBe(10);
  });
  it('rejects invalid multi-island participant groupings', () => {
    const participants = [
      { name: 'One', controller: 'human', hero: 'warden', team: 0, island: 0 },
      { name: 'Two', controller: 'human', hero: 'warden', team: 1, island: 0 },
    ];
    expect(() => createGame(participants, 42, { multiIsland: true })).toThrow();
  });
  it('rejects another slot, insufficient funds, unseen placement and impassable terrain', () => {
    const s = createGame(slots()), worker = own(s, 'worker');
    expect(applyCommand(s, 1, { action: 'move', ids: [worker.id], point: { x: 48, z: 30 } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'build', ids: [worker.id], kind: 'tower', point: STARTS[2] }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'move', ids: [worker.id], point: { x: 0, z: 0 } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'move', ids: [worker.id], point: { x: 97, z: 20 } }).ok).toBe(false);
    s.players[0].gold = 0;
    expect(applyCommand(s, 0, { action: 'train', building: own(s, 'keep').id, kind: 'worker' }).ok).toBe(false);
    expect(placement(s, 'tower', STARTS[0])).toBe(false);
    expect(placement(s, 'tower', { x: worker.x, z: worker.z })).toBe(false);
  });
  it('previews clear, blocked and uncertain building sites without revealing hidden entities', () => {
    const s = createGame(slots()), point = { x: 42, z: 30 };
    const view = { fog: Array(48 * 48).fill(2), entities: [] };
    expect(placement(s, 'barracks', point)).toBe(true);
    expect(placementPreview('barracks', point, view)).toBe('valid');
    view.entities.push({ type: 'unit', x: point.x, z: point.z, radius: 0.6 });
    expect(placementPreview('barracks', point, view)).toBe('invalid');
    view.entities[0].remembered = true;
    view.fog[cellIndex(point.x + 4, point.z)] = 1;
    expect(placementPreview('barracks', point, view)).toBe('unknown');
    view.fog[cellIndex(point.x, point.z)] = 0;
    expect(placementPreview('barracks', point, view)).toBe('invalid');
  });
  it('rejects a building when a unit is outside the footprint but within its clearance', () => {
    const s = createGame(slots()), point = { x: 42, z: 30 };
    const unit = spawnUnit(s, 0, 'worker', { x: point.x + 6, z: point.z });
    unit.x = point.x + BUILDINGS.barracks.radius + unit.radius + 0.24;
    const view = { fog: Array(48 * 48).fill(2), entities: [unit] };
    expect(placement(s, 'barracks', point)).toBe(false);
    expect(placementPreview('barracks', point, view)).toBe('invalid');
    unit.x += 0.02;
    expect(placement(s, 'barracks', point)).toBe(true);
    expect(placementPreview('barracks', point, view)).toBe('valid');
  });
  it('marks a site uncertain when fog can hide a large blocking building', () => {
    const s = createGame(slots()), point = { x: 42, z: 30 };
    const hidden = spawnBuilding(s, 1, 'keep', { x: point.x + 11.5, z: point.z });
    const view = { fog: Array(48 * 48).fill(2), entities: [] };
    view.fog[cellIndex(hidden.x, hidden.z)] = 1;
    expect(placement(s, 'barracks', point)).toBe(false);
    expect(placementPreview('barracks', point, view)).toBe('unknown');
  });
  it('accepts a building order with more than ten selected workers', () => {
    const s = createGame(slots()), worker = own(s, 'worker');
    const workers = Array.from({ length: 11 }, (_, i) =>
      spawnUnit(s, 0, 'worker', { x: worker.x + i * 0.1, z: worker.z }));
    const command = { action: 'build', ids: workers.map(e => e.id), kind: 'tower', point: { x: 42, z: 30 } };
    expect(messageSchema.safeParse({ type: 'command', seq: 1, command }).success).toBe(true);
    expect(applyCommand(s, 0, command).ok).toBe(true);
    expect(workers[0].order).toMatchObject({ action: 'construct', target: own(s, 'tower').id });
    expect(workers.slice(1).every(e => e.order === null)).toBe(true);
  });
  it('gathers and drops off resources, constructs and completes production', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), mine = s.entities.find(e => e.kind === 'gold');
    s.entities = s.entities.filter(e => e.owner >= 0 || e.type === 'resource');
    const before = s.players[0].gold;
    expect(applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: mine.id }).ok).toBe(true);
    run(s, 700);
    expect(s.players[0].gold).toBeGreaterThan(before);
    expect(s.players[0].milestones.walkthroughGold).toBeCloseTo(s.players[0].gold - before);
    expect(applyCommand(s, 0, { action: 'build', ids: [worker.id], kind: 'barracks', point: { x: 42, z: 30 } }).ok).toBe(true);
    const site = own(s, 'barracks');
    applyCommand(s, 0, { action: 'stop', ids: [worker.id] });
    expect(applyCommand(s, 0, { action: 'construct', ids: [worker.id], target: site.id }).ok).toBe(true);
    run(s, 600);
    const barracks = own(s, 'barracks');
    expect(barracks.construction).toBe(0);
    expect(applyCommand(s, 0, { action: 'train', building: barracks.id, kind: 'ranger' }).ok).toBe(true);
    run(s, 260);
    expect(own(s, 'ranger')).toBeDefined();
    expect(s.players[0].milestones).toMatchObject({
      build: 1, train: 1, walkthroughArmory: 1, walkthroughArmy: 1,
    });
    expect(s.players[0].milestones.gold).toBeGreaterThan(0);
    expect(snapshot(s, 0).players[1].milestones).toBeUndefined();
  });
  it('delivers the last lumber and continues to a known tree', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep');
    const [tree, next] = s.entities.filter(e => e.kind === 'lumber');
    s.entities = s.entities.filter(e => e.kind !== 'lumber' || e === tree || e === next);
    s.explored[0][cellIndex(next.x, next.z)] = 1;
    worker.x = tree.x; worker.z = tree.z; tree.amount = 0.25;
    const before = s.players[0].lumber;
    expect(applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: tree.id }).ok).toBe(true);
    stepGame(s);
    worker.x = keep.x; worker.z = keep.z + 6;
    run(s, 2);
    expect(s.players[0].lumber).toBeGreaterThan(before);
    expect(s.players[0].milestones.walkthroughLumber).toBeCloseTo(s.players[0].lumber - before);
    expect(worker.order).toMatchObject({ action: 'gather', target: next.id });
  });
  it('rejects rally and training orders for a Beacon Tower', () => {
    const s = createGame(slots()), tower = own(s, 'keep');
    tower.kind = 'tower';
    expect(applyCommand(s, 0, { action: 'rally', building: tower.id, point: { x: tower.x, z: tower.z } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'train', building: tower.id, kind: 'worker' }).ok).toBe(false);
  });
  it('counts completed new Houses and Peasants, not starting buildings, queues, or AI milestones', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep');
    expect(s.players[0].milestones).toBeUndefined();
    expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(true);
    const house = spawnBuilding(s, 0, 'lodge', { x: worker.x, z: worker.z }, false);
    house.construction = 0.1;
    worker.order = { action: 'construct', target: house.id };
    expect(s.players[0].milestones).toBeUndefined();
    run(s, 3);
    expect(s.players[0].milestones).toMatchObject({ walkthroughHouse: 1 });
    expect(s.players[0].milestones.walkthroughPeasant).toBeUndefined();
    run(s, 130);
    expect(s.players[0].milestones).toMatchObject({ walkthroughPeasant: 1, walkthroughHouse: 1 });
    expect(s.players[0].milestones.walkthroughArmy).toBeUndefined();
    expect(snapshot(s, 0).players[1].walkthroughVersion).toBeUndefined();
    const ai = createGame(slots('ffa', true)), aiKeep = own(ai, 'keep');
    expect(applyCommand(ai, 0, { action: 'train', building: aiKeep.id, kind: 'worker' }).ok).toBe(true);
    run(ai, 130);
    expect(ai.players[0].milestones).toBeUndefined();
  });
  it('stops gathering after depletion if no other tree is known', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep'), tree = s.entities.find(e => e.kind === 'lumber');
    s.entities = s.entities.filter(e => e.kind !== 'lumber' || e === tree);
    worker.x = tree.x; worker.z = tree.z; tree.amount = 0.25;
    expect(applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: tree.id }).ok).toBe(true);
    stepGame(s);
    worker.x = keep.x; worker.z = keep.z + 6;
    run(s, 2);
    expect(worker.carry).toBeNull();
    expect(worker.order).toBeNull();
  });
  it('does not retarget a known but unreachable tree after delivering lumber', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep');
    const [tree, unreachable] = s.entities.filter(e => e.kind === 'lumber');
    s.entities = s.entities.filter(e => e.kind !== 'lumber' || e === tree || e === unreachable);
    unreachable.x = 1; unreachable.z = 1;
    s.explored[0][cellIndex(unreachable.x, unreachable.z)] = 1;
    worker.x = tree.x; worker.z = tree.z; tree.amount = 0.25;
    expect(applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: tree.id }).ok).toBe(true);
    stepGame(s);
    worker.x = keep.x; worker.z = keep.z + 6;
    run(s, 2);
    expect(worker.carry).toBeNull();
    expect(worker.order).toBeNull();
  });
  it('reserves supply for queued troops and prevents duplicate heroes', () => {
    const s = createGame(slots()), keep = own(s, 'keep');
    expect(applyCommand(s, 0, { action: 'train', building: own(s, 'sanctuary').id, kind: 'hero' }).ok).toBe(false);
    s.players[0].gold = 10000;
    s.entities = s.entities.filter(e => e.kind !== 'lodge');
    for (let i = 0; i < 3; i++) expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(false);
  });
  it('does not disclose hidden live enemies, resources, orders, gold or items', () => {
    const s = createGame(slots());
    s.items.push({ id: s.nextId++, kind: 'edge', x: STARTS[1].x, z: STARTS[1].z });
    const view = snapshot(s, 0);
    expect(view.entities.some(e => e.owner === 1)).toBe(false);
    expect(view.players[1].gold).toBeUndefined();
    expect(view.items).toHaveLength(0);
    const hero = own(s, 'hero');
    hero.x = 18; hero.z = 72;
    updateVision(s);
    expect(snapshot(s, 0).entities.some(e => e.owner === 1)).toBe(true);
    hero.x = 48; hero.z = 20;
    const remembered = snapshot(s, 0).entities.find(e => e.owner === 1 && e.type === 'building');
    expect(remembered.remembered).toBe(true);
    const keep = own(s, 'keep', 1); keep.hp -= 100;
    expect(snapshot(s, 0).entities.find(e => e.id === keep.id).hp).toBe(remembered.hp);
  });
  it('updates visibility immediately when a vision source moves or dies', () => {
    const s = createGame(slots()), hero = own(s, 'hero'), enemyHero = own(s, 'hero', 1);
    expect(snapshot(s, 0).entities.some(e => e.id === enemyHero.id)).toBe(false);
    hero.x = enemyHero.x; hero.z = enemyHero.z;
    expect(snapshot(s, 0).entities.some(e => e.id === enemyHero.id)).toBe(true);
    hero.hp = 0;
    expect(snapshot(s, 0).entities.some(e => e.id === enemyHero.id)).toBe(false);
    spawnUnit(s, 0, 'worker', enemyHero);
    expect(snapshot(s, 0).entities.some(e => e.id === enemyHero.id)).toBe(true);
  });
  it('preserves overlapping shared vision as sources move, die, or change team', () => {
    const s = createGame(slots('teams')), first = own(s, 'worker', 1), second = own(s, 'worker', 2);
    s.entities = s.entities.filter(e => e.id === first.id || e.id === second.id);
    Object.assign(first, { x: 45, z: 45 });
    Object.assign(second, { x: 50, z: 45 });
    const check = () => {
      const fog = snapshot(s, 1).fog;
      for (let z = 0; z < 48; z++) for (let x = 0; x < 48; x++) {
        const visible = [first, second].some(e => e.hp > 0 && e.team === 1 &&
          Math.hypot(x * 2 + 1 - e.x, z * 2 + 1 - e.z) <= 12);
        expect(fog[z * 48 + x] === 2).toBe(visible);
      }
    };
    check();
    first.x += 8.25; check();
    second.hp = 0; check();
    second.hp = 110; second.team = 0; check();
    second.team = 1; check();
    s.entities = s.entities.filter(e => e.id !== first.id);
    first.hp = 0; check();
  });
  it('reveals exactly the cells within a vision source radius', () => {
    const s = createGame(slots()), worker = own(s, 'worker');
    s.entities = s.entities.filter(e => e.owner !== 0 || e.id === worker.id);
    for (const point of [{ x: 2, z: 2 }, { x: 48, z: 48 }, { x: 37.25, z: 51.75 }, { x: 95, z: 95 }]) {
      Object.assign(worker, point);
      const fog = snapshot(s, 0).fog;
      for (let z = 0; z < 48; z++) for (let x = 0; x < 48; x++)
        expect(fog[z * 48 + x] === 2).toBe(Math.hypot(x * 2 + 1 - point.x, z * 2 + 1 - point.z) <= 12);
    }
  });
  it('shares team vision but not private economy or inventory', () => {
    const s = createGame(slots('teams')), view = snapshot(s, 1);
    expect(view.entities.some(e => e.owner === 2)).toBe(true);
    expect(view.players[2].gold).toBeUndefined();
    expect(view.entities.find(e => e.kind === 'hero' && e.owner === 2).inventory).toBeUndefined();
    expect(view.fog[cellIndex(STARTS[2].x, STARTS[2].z)]).toBe(2);
  });
  it('reports attacks only for visible entities', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    const target = spawnUnit(s, 1, 'guard', { x: hero.x + 2, z: hero.z });
    expect(applyCommand(s, 0, { action: 'attack', ids: [hero.id], target: target.id }).ok).toBe(true);
    stepGame(s);
    const seen = snapshot(s, 0).entities.find(e => e.id === hero.id);
    expect(seen.attackTick).toBe(s.tick);
    hero.x = STARTS[0].x; hero.z = STARTS[0].z;
    expect(snapshot(s, 2).entities.some(e => e.id === hero.id)).toBe(false);
  });
  it('automatically attacks the nearest visible enemy and keeps encounter order for ties', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    s.entities = s.entities.filter(e => e.type !== 'unit' || e.id === hero.id);
    const first = spawnUnit(s, 1, 'guard', { x: hero.x - 2, z: hero.z });
    const second = spawnUnit(s, 1, 'guard', { x: hero.x + 2, z: hero.z });
    stepGame(s);
    expect(first.hp).toBeLessThan(340);
    expect(second.hp).toBe(340);
    first.x = hero.x - 4;
    second.x = hero.x + 1;
    hero.cooldown = 0;
    stepGame(s);
    expect(second.hp).toBeLessThan(340);
  });
  it('validates private per-building rallies and sends future recruits to the latest point', () => {
    const s = createGame(slots()), keep = own(s, 'keep');
    const other = spawnBuilding(s, 0, 'barracks', { x: 60, z: 20 });
    const house = own(s, 'lodge'), enemyKeep = own(s, 'keep', 1);
    const point = { x: 55, z: 24 }, next = { x: 57, z: 25 };
    const rally = (building, destination = point) => ({ action: 'rally', building: building.id, point: destination });
    expect(messageSchema.safeParse({ type: 'command', seq: 1, command: rally(keep) }).success).toBe(true);
    expect(applyCommand(s, 0, rally(enemyKeep)).ok).toBe(false);
    expect(applyCommand(s, 0, rally(house)).ok).toBe(false);
    expect(applyCommand(s, 0, rally(keep, { x: 0, z: 0 })).ok).toBe(false);
    expect(applyCommand(s, 0, rally(keep, { x: 100, z: 10 })).ok).toBe(false);
    expect(applyCommand(s, 0, rally(keep)).ok).toBe(true);
    expect(applyCommand(s, 0, rally(other, next)).ok).toBe(true);
    expect(snapshot(s, 0).entities.find(e => e.id === keep.id).rally).toEqual(point);
    expect(snapshot(s, 0).entities.find(e => e.id === other.id).rally).toEqual(next);
    expect(snapshot(s, 1).entities.find(e => e.id === enemyKeep.id).rally).toBeNull();
    expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(true);
    expect(applyCommand(s, 0, rally(keep, next)).ok).toBe(true);
    keep.queue[0].remaining = 0;
    const firstNewId = s.nextId;
    stepGame(s);
    const worker = s.entities.find(e => e.id >= firstNewId && e.kind === 'worker');
    expect(worker.order).toMatchObject({ action: 'move', point: next });
    expect(applyCommand(s, 0, { action: 'train', building: keep.id, kind: 'worker' }).ok).toBe(true);
    keep.queue[0].remaining = 0;
    const secondNewId = s.nextId;
    stepGame(s);
    expect(s.entities.find(e => e.id >= secondNewId && e.kind === 'worker').order).toMatchObject({ action: 'move', point: next });
    expect(JSON.parse(JSON.stringify(s)).entities.find(e => e.id === keep.id).rally).toEqual(next);
  });
  it('applies a sanctuary rally to a revived hero', () => {
    const s = createGame(slots()), sanctuary = own(s, 'sanctuary'), hero = own(s, 'hero');
    s.players[0].heroDead = structuredClone(hero);
    s.entities = s.entities.filter(e => e.id !== hero.id);
    const point = { x: 55, z: 30 };
    expect(applyCommand(s, 0, { action: 'rally', building: sanctuary.id, point }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'train', building: sanctuary.id, kind: 'hero' }).ok).toBe(true);
    sanctuary.queue[0].remaining = 0;
    stepGame(s);
    expect(own(s, 'hero').order).toMatchObject({ action: 'move', point });
    expect(s.players[0].heroDead).toBeNull();
  });
  it('prioritizes visible attackers of allies without interrupting March or an explicit attack', () => {
    const s = createGame(slots());
    s.entities = s.entities.filter(e => e.type !== 'unit');
    const base = spawnBuilding(s, 0, 'lodge', { x: 42, z: 50 });
    const attacker = spawnUnit(s, 1, 'ranger', { x: 45, z: 50 });
    const defender = spawnUnit(s, 0, 'ranger', { x: 50, z: 50 });
    const decoy = spawnUnit(s, 1, 'guard', { x: 53, z: 50 });
    expect(applyCommand(s, 1, { action: 'attack', ids: [attacker.id], target: base.id }).ok).toBe(true);
    stepGame(s);
    expect(s.projectiles.find(p => p.source.id === defender.id)?.target).toBe(attacker.id);

    defender.cooldown = 0;
    expect(applyCommand(s, 0, { action: 'attack', ids: [defender.id], target: decoy.id }).ok).toBe(true);
    stepGame(s);
    expect(s.projectiles.filter(p => p.source.id === defender.id).at(-1)?.target).toBe(decoy.id);

    defender.cooldown = 0;
    expect(applyCommand(s, 0, { action: 'move', ids: [defender.id], point: { x: 55, z: 55 } }).ok).toBe(true);
    const count = s.projectiles.filter(p => p.source.id === defender.id).length;
    stepGame(s);
    expect(defender.order.action).toBe('move');
    expect(s.projectiles.filter(p => p.source.id === defender.id).length).toBeLessThanOrEqual(count);
  });
  it('resumes an attack-move after the nearby attacker is defeated', () => {
    const s = createGame(slots());
    s.entities = s.entities.filter(e => e.type !== 'unit');
    const base = spawnBuilding(s, 0, 'lodge', { x: 42, z: 50 });
    const attacker = spawnUnit(s, 1, 'ranger', { x: 45, z: 50 });
    const defender = spawnUnit(s, 0, 'guard', { x: 50, z: 50 });
    const point = { x: 55, z: 55 };
    expect(applyCommand(s, 1, { action: 'attack', ids: [attacker.id], target: base.id }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'attackMove', ids: [defender.id], point }).ok).toBe(true);
    stepGame(s);
    expect(defender.inCombat).toBe(true);
    const before = { x: defender.x, z: defender.z };
    attacker.hp = 0;
    run(s, 4);
    expect(defender.order.action).toBe('attackMove');
    expect(distance(defender, before)).toBeGreaterThan(0);
  });
  it('reports whether an owned worker is automatically fighting', () => {
    const s = createGame(slots()), worker = own(s, 'worker');
    s.entities = s.entities.filter(e => e.owner >= 0 || e.type === 'resource');
    stepGame(s);
    expect(snapshot(s, 0).entities.find(e => e.id === worker.id).inCombat).toBe(false);
    const enemy = spawnUnit(s, 1, 'guard', { x: worker.x + 3, z: worker.z });
    stepGame(s);
    expect(snapshot(s, 0).entities.find(e => e.id === worker.id).inCombat).toBe(true);
    enemy.hp = 0;
    stepGame(s);
    expect(snapshot(s, 0).entities.find(e => e.id === worker.id).inCombat).toBe(false);
  });
  it('validates skill learning, range, mana and cooldown and persists a hero kit', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    expect(applyCommand(s, 0, { action: 'learn', hero: hero.id, skill: 3 }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'learn', hero: hero.id, skill: 0 }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: 80, z: 80 } }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: hero.x, z: hero.z } }).ok).toBe(true);
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: hero.x, z: hero.z } }).ok).toBe(false);
    expect(hero.mana).toBe(115);
    expect(JSON.parse(JSON.stringify(s)).entities.find(e => e.id === hero.id).cds[0]).toBe(8);
  });
  it('creates Steam Burst when Drenched enemies are hit by Ignite', () => {
    const s = createGame(slots()), tide = own(s, 'hero', 2), mage = own(s, 'hero', 1);
    tide.skills[1] = 1; mage.skills[0] = 1;
    const enemy = spawnUnit(s, -1, 'guard', { x: tide.x + 3, z: tide.z });
    enemy.hp = 500;
    mage.x = enemy.x + 2; mage.z = enemy.z;
    updateVision(s);
    expect(applyCommand(s, 2, { action: 'cast', hero: tide.id, skill: 1, point: { x: enemy.x, z: enemy.z } }).ok).toBe(true);
    expect(enemy.drenchedUntilTick).toBe(s.tick + 80);
    expect(applyCommand(s, 1, { action: 'cast', hero: mage.id, skill: 0, point: { x: enemy.x, z: enemy.z } }).ok).toBe(true);
    expect(enemy.slow).toBe(2);
    expect(enemy.hp).toBeLessThan(500 - 180);
    expect(s.effects.some(effect => effect.kind === 'steam')).toBe(true);
  });
  it('taunts targets in Cinder and retaliates against them for Molten Retaliation', () => {
    const s = createGame(slots()), warden = own(s, 'hero'), enemy = spawnUnit(s, -1, 'guard', { x: warden.x + 3, z: warden.z });
    warden.skills[0] = 1; warden.skills[1] = 1;
    enemy.hp = 500;
    updateVision(s);
    expect(applyCommand(s, 0, { action: 'cast', hero: warden.id, skill: 0, point: { x: enemy.x, z: enemy.z } }).ok).toBe(true);
    expect(s.effects.some(effect => effect.kind === 'cinder')).toBe(true);
    expect(applyCommand(s, 0, { action: 'cast', hero: warden.id, skill: 1, point: { x: enemy.x, z: enemy.z } }).ok).toBe(true);
    expect(enemy.moltenTauntOwnerId).toBe(warden.id);
    expect(enemy.moltenTauntUntilTick).toBe(s.tick + 60);
    expect(enemy.order).toEqual({ action: 'attack', target: warden.id });
    const enemyHp = enemy.hp;
    const wardenHp = warden.hp;
    hurt(s, warden, 10, enemy);
    expect(warden.hp).toBeLessThan(wardenHp);
    expect(enemy.hp).toBeLessThan(enemyHp);
  });
  it('atomically picks up and drops equipment and checks trader distance', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    expect(applyCommand(s, 0, { action: 'buy', hero: hero.id, item: 'edge' }).ok).toBe(false);
    const item = { id: s.nextId++, kind: 'edge', x: hero.x, z: hero.z };
    s.items.push(item);
    const before = stats(s, hero).damage;
    expect(applyCommand(s, 0, { action: 'pickup', ids: [hero.id], target: item.id }).ok).toBe(true);
    run(s, 1);
    expect(hero.inventory).toEqual(['edge']);
    expect(s.players[0].milestones.pickup).toBe(1);
    expect(s.items).toHaveLength(0);
    expect(stats(s, hero).damage).toBe(before + 9);
    expect(applyCommand(s, 0, { action: 'pickup', ids: [hero.id], target: item.id }).ok).toBe(false);
    expect(applyCommand(s, 0, { action: 'drop', hero: hero.id, slot: 0 }).ok).toBe(true);
    expect(hero.inventory).toEqual([]);
    expect(s.items).toHaveLength(1);
  });
  it('awards only gold and lumber for dragon kills, and finishes when a team loses its structures', () => {
    const s = createGame(slots()), hero = own(s, 'hero');
    hero.skills[0] = 3;
    const dragon = s.entities.find(e => e.kind === 'dragon');
    hero.x = dragon.x + 3; hero.z = dragon.z; dragon.hp = 1;
    const gold = s.players[0].gold, lumber = s.players[0].lumber;
    expect(applyCommand(s, 0, { action: 'cast', hero: hero.id, skill: 0, point: { x: dragon.x, z: dragon.z } }).ok).toBe(true);
    expect(s.players[0].gold).toBe(gold + 240);
    expect(s.players[0].lumber).toBe(lumber + 96);
    expect(hero.xp).toBe(0);
    expect(s.items).toHaveLength(0);
    s.entities = s.entities.filter(e => !(e.owner > 0 && e.type === 'building'));
    run(s, 1);
    expect(s.winner).toBe(0);
    expect(s.players[1].eliminated).toBe(true);
  });
  it('finds reachable routes around occupied building cells', () => {
    const s = createGame(slots()), start = { x: 48, z: 22 }, end = { x: 48, z: 62 };
    const blocked = blockedCells(s), path = findPath(start, end, blocked);
    expect(path.length).toBeGreaterThan(0);
    expect(path.every(p => !blocked.has(cellIndex(p.x, p.z)))).toBe(true);
  });
  it('returns a leashed dragon fully home instead of reacquiring nearby bait', () => {
    const s = createGame(slots()), dragon = s.entities.find(e => e.kind === 'dragon'), keep = own(s, 'keep');
    s.entities = s.entities.filter(e => e.type === 'building' || e === dragon);
    keep.x = 49; keep.z = 49;
    dragon.x = 49; dragon.z = 55; dragon.hp = 600;
    stepGame(s);
    expect(dragon.returning).toBe(true);
    for (let i = 0; i < 250 && dragon.returning; i++) stepGame(s);
    expect(dragon.returning).toBe(false);
    expect(distance(dragon, dragon.home)).toBeLessThanOrEqual(1);
    expect(dragon.hp).toBeGreaterThan(600);
  });
  it('advances AI economy and fields an army without privileged resources', () => {
    const s = createGame(slots('ffa', true));
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    run(s, 1200);
    expect(s.entities.some(e => e.kind === 'barracks' && e.owner === 0)).toBe(true);
    expect(s.entities.some(e => ['guard', 'ranger'].includes(e.kind) && e.owner === 0)).toBe(true);
    expect(s.players.every(p => p.gold >= 0 && p.lumber >= 0)).toBe(true);
    expect(own(s, 'hero').skills.some(rank => rank > 0)).toBe(true);
  });
  it.each([['easy', 180, false], ['normal', 100, true], [undefined, 100, true]])('slows %s planning while preserving raid policy and a base reserve', (difficulty, next, raids) => {
    const players = slots();
    players[0] = { ...players[0], controller: 'ai', difficulty };
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    for (let i = 0; i < 10; i++) spawnUnit(s, 0, 'guard', { x: 48, z: 20 + i * 0.1 });
    spawnBuilding(s, 0, 'lodge', { x: 39, z: 15 });
    spawnBuilding(s, 0, 'lodge', { x: 39, z: 22 });
    const barracks = spawnBuilding(s, 0, 'barracks', { x: 56, z: 15 });
    s.players[0].gold = 1000; s.players[0].lumber = 1000;
    s.tick = 19; stepGame(s);
    expect(s.ai[0].next).toBe(next);
    expect(barracks.queue).toHaveLength(1);
    const guards = s.entities.filter(e => e.owner === 0 && e.kind === 'guard');
    expect(guards.some(e => e.order?.action === 'attackMove')).toBe(raids);
    for (const guard of guards) guard.order = null;
    run(s, next - s.tick - 1);
    expect(s.ai[0].next).toBe(next);
    expect(guards.every(e => e.order?.action !== 'attackMove')).toBe(true);
    stepGame(s);
    expect(guards.some(e => e.order?.action === 'attackMove')).toBe(raids);
    if (difficulty === 'easy') {
      s.tick = 5998; s.ai[0].next = 5999; stepGame(s);
      expect(guards.every(e => e.order?.action !== 'attackMove')).toBe(true);
      s.ai[0].next = 6000; stepGame(s);
      expect(guards.some(e => e.order?.action === 'attackMove')).toBe(true);
    }
  });
  it.each([['normal', 420], ['easy', 500]])('paces %s army orders without slowing human training', (difficulty, secondOrderTick) => {
    const players = slots();
    players[0] = { ...players[0], controller: 'ai', difficulty };
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    const botBarracks = spawnBuilding(s, 0, 'barracks', { x: 56, z: 15 });
    const humanBarracks = spawnBuilding(s, 1, 'barracks', { x: 28, z: 67 });
    s.players[0].gold = s.players[1].gold = 1000;
    s.players[0].lumber = s.players[1].lumber = 1000;
    s.tick = 19;
    for (let i = 0; i < 2; i++)
      expect(applyCommand(s, 1, { action: 'train', building: humanBarracks.id, kind: 'guard' }).ok).toBe(true);
    stepGame(s);
    expect(botBarracks.queue[0].remaining).toBeCloseTo(humanBarracks.queue[0].remaining);
    expect(s.ai[0].wave).toBe(1);
    run(s, secondOrderTick - s.tick - 1);
    expect(botBarracks.queue).toHaveLength(0);
    expect(s.ai[0].wave).toBe(1);
    expect(s.entities.filter(e => e.owner === 1 && e.kind === 'guard')).toHaveLength(2);
    stepGame(s);
    expect(s.ai[0].wave).toBe(2);
    expect(botBarracks.queue[0].kind).toBe('ranger');
  });
  it('retries failed army orders independently for each barracks', () => {
    const players = slots();
    players[0].controller = 'ai';
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    const first = spawnBuilding(s, 0, 'barracks', { x: 56, z: 15 });
    const second = spawnBuilding(s, 0, 'barracks', { x: 40, z: 15 });
    s.players[0].gold = 140; s.players[0].lumber = 1000;
    s.tick = 19; stepGame(s);
    expect(first.queue).toHaveLength(1);
    expect(second.queue).toHaveLength(0);
    expect(s.ai[0].wave).toBe(1);
    s.players[0].gold = 1000;
    run(s, 80);
    expect(second.queue[0].kind).toBe('ranger');
    expect(s.ai[0].wave).toBe(2);
  });
  it('halves Easy AI damage and lets armored siege damage buildings', () => {
    const aiDamage = difficulty => {
      const players = slots();
      players[1] = { ...players[1], controller: 'ai', difficulty };
      const s = createGame(players);
      const catapult = spawnUnit(s, 1, 'ram', { x: 19, z: 67 });
      const tower = spawnBuilding(s, 0, 'tower', { x: 22, z: 67 });
      const keeps = [own(s, 'keep'), own(s, 'keep', 1)];
      s.entities = s.entities.filter(entity => entity === catapult || entity === tower || keeps.includes(entity));
      catapult.order = { action: 'attack', target: tower.id };
      s.ai[1].next = 100;
      const before = tower.hp;
      run(s, 3);
      return before - tower.hp;
    };
    const normalDamage = aiDamage('normal');
    expect(normalDamage).toBeGreaterThan(0);
    expect(aiDamage('easy')).toBeCloseTo(normalDamage / 2);

    const s = createGame(slots());
    const catapult = spawnUnit(s, 0, 'ram', { x: 48, z: 20 });
    const tower = spawnBuilding(s, 1, 'tower', { x: 51, z: 20 });
    const keep = own(s, 'keep');
    s.entities = s.entities.filter(entity => [catapult.id, tower.id, keep.id].includes(entity.id));
    catapult.order = { action: 'attack', target: tower.id };
    const before = tower.hp;
    run(s, 3);
    expect(before - tower.hp).toBeCloseTo(44 * 3 * 100 / (100 + 6 * 10));
    expect(stats(s, catapult)).toMatchObject({ damage: 44, range: 13, armor: 4, hp: 620 });
    expect(stats(s, tower)).toMatchObject({ damage: 25, range: 14, armor: 6, hp: 900 });
  });
  it('reserves at least 20 percent of combat units, including heroes, while attacking', () => {
    const players = slots();
    players[0] = { ...players[0], controller: 'ai', difficulty: 'normal' };
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    for (let i = 0; i < 9; i++) spawnUnit(s, 0, 'guard', { x: 48 + i * 0.1, z: 20 });
    s.tick = 19; stepGame(s);
    const army = s.entities.filter(e => e.owner === 0 && e.type === 'unit' && e.kind !== 'worker');
    expect(army.filter(e => e.baseReserve)).toHaveLength(2);
    expect(army.filter(e => e.order?.action === 'attackMove').length).toBeLessThanOrEqual(8);
    expect(army.filter(e => e.baseReserve).every(e => e.order?.action !== 'attackMove')).toBe(true);
  });
  it('returns AI reserves to the edge of their stronghold instead of its blocked center', () => {
    const players = [
      { name: 'Human', controller: 'human', hero: 'warden', team: 0, island: 0 },
      { name: 'AI', controller: 'ai', hero: 'warden', team: 1, island: 0, difficulty: 'easy' },
    ];
    const s = createGame(players, 42, { multiIsland: true });
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    s.ai[1].next = 10000;
    const hero = own(s, 'hero', 1), keep = own(s, 'keep', 1);
    stepGame(s);
    expect(hero.order).toMatchObject({ action: 'move', stop: keep.radius + 3.5 });
    run(s, 100);
    expect(distance(hero, s.starts[1])).toBeLessThanOrEqual(keep.radius + 3.5);
    expect(hero.order).toBeNull();
  });
  it('reassigns the base reserve after losses and new combat units', () => {
    const players = slots();
    players[0] = { ...players[0], controller: 'ai', difficulty: 'normal' };
    const s = createGame(players);
    s.entities = s.entities.filter(e => !(e.owner < 0 && e.type === 'unit'));
    for (let i = 0; i < 9; i++) spawnUnit(s, 0, 'guard', { x: 48 + i * 0.1, z: 20 });
    s.tick = 19; stepGame(s);
    let army = s.entities.filter(e => e.owner === 0 && e.type === 'unit' && e.kind !== 'worker' && e.hp > 0);
    army.find(e => e.baseReserve).hp = 0;
    stepGame(s);
    army = s.entities.filter(e => e.owner === 0 && e.type === 'unit' && e.kind !== 'worker' && e.hp > 0);
    expect(army.filter(e => e.baseReserve)).toHaveLength(Math.ceil(army.length * 0.2));
    spawnUnit(s, 0, 'guard', { x: 48, z: 20 });
    spawnUnit(s, 0, 'guard', { x: 48, z: 20 });
    stepGame(s);
    army = s.entities.filter(e => e.owner === 0 && e.type === 'unit' && e.kind !== 'worker' && e.hp > 0);
    expect(army.filter(e => e.baseReserve)).toHaveLength(Math.ceil(army.length * 0.2));
    expect(army.filter(e => e.baseReserve).every(e => e.order?.action !== 'attackMove')).toBe(true);
  });
  it('lets Easy defend during its grace period without waiting for its next strategic decision', () => {
    const players = slots(); players[0].controller = 'ai'; players[0].difficulty = 'easy';
    const s = createGame(players);
    s.ai[0].next = 100;
    spawnUnit(s, 1, 'guard', { x: 48, z: 28 });
    stepGame(s);
    expect(own(s, 'hero').order?.action).toBe('attackMove');
    expect(s.ai[0].next).toBe(100);
  });
  it('records lumber, completed research and construction only on actual progress and preserves evidence in saves', () => {
    const s = createGame(slots()), worker = own(s, 'worker'), keep = own(s, 'keep');
    expect(s.players[0].milestones).toBeUndefined();
    const tree = s.entities.find(e => e.owner < 0 && e.kind === 'lumber');
    worker.x = tree.x; worker.z = tree.z;
    applyCommand(s, 0, { action: 'gather', ids: [worker.id], target: tree.id });
    stepGame(s);
    expect(s.players[0].milestones.lumber).toBe(1);
    keep.queue.push({ kind: 'upgrade', remaining: 0.05, time: 20 });
    stepGame(s);
    expect(s.players[0].milestones.upgrade).toBe(1);
    expect(JSON.parse(JSON.stringify(s)).players[0].milestones).toEqual(s.players[0].milestones);
  });
});
