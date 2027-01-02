import { VERSION, CELL, GRID, STARTS, RESOURCE_RADII, distance } from '../shared/content.js';
import { createIslandLayout } from '../shared/islands.js';
import { ExplorationGrid } from './exploration-grid.js';
import { updateVision } from './systems/vision.js';
import { add, spawnBuilding, spawnUnit, worldLand } from './systems/world.js';

export function createGame(slots, seed = 16427, options = {}) {
  let map, starts, centers;
  if (options.multiIsland) {
    const humanCount = slots.filter(slot => slot.controller === 'human').length;
    map = createIslandLayout(humanCount, seed);
    if (options.mapKind === 'fantasy') map.kind = 'fantasy';
    const occupied = map.islands.filter(island => !island.empty);
    const groups = occupied.map(() => []);
    for (const [index, slot] of slots.entries()) {
      if (!Number.isInteger(slot.island) || !groups[slot.island] || !['human', 'ai'].includes(slot.controller))
        throw new Error('Each participant must have a valid occupied island.');
      groups[slot.island].push(index);
    }
    if (groups.some(group => group.length > 3 ||
        (group.length > 0 && group.filter(index => slots[index].controller === 'human').length !== 1)))
      throw new Error('Each occupied island needs one human and at most two computers.');
    starts = Array(slots.length); centers = Array(slots.length);
    groups.forEach((group, i) => group.forEach((player, site) => {
      starts[player] = occupied[i].sites[site]; centers[player] = occupied[i];
    }));
  }
  const width = map ? map.width / CELL : GRID, height = map ? map.height / CELL : GRID;
  const s = {
    version: VERSION, tick: 0, nextId: 1, seed, winner: null, entities: [], items: [], projectiles: [], effects: [],
    players: slots.map((slot, i) => ({ id: i, name: slot.name, team: slot.team, controller: slot.controller, hero: slot.hero, race: slot.race || 'human', difficulty: slot.difficulty || 'normal', gold: 450, lumber: 250, upgrade: 0, eliminated: false, heroDead: null })),
    explored: slots.map(() => new ExplorationGrid(width * height)), memory: slots.map(() => ({})),
    ai: slots.map((_, i) => ({ next: 20 + (map ? (i % 20) * 2 : 0), wave: 0, scout: 0 })),
    ...(map ? { shrine: map.shrine ? { ...map.shrine, active: false, controllerTeam: null, controllerPlayer: null } : null } : {}),
    ...(map ? { map, starts, traders: map.islands.map(island => ({ x: island.x, z: island.z + 17 })) } : {}),
  };
  (starts || STARTS).forEach((start, i) => {
    const center = centers ? centers[i] : { x: 48, z: 48 };
    const dx = (center.x - start.x) / distance(start, center);
    const dz = (center.z - start.z) / distance(start, center);
    const p = (forward, side) => ({ x: start.x + dx * forward - dz * side, z: start.z + dz * forward + dx * side });
    spawnBuilding(s, i, 'keep', start);
    spawnBuilding(s, i, 'lodge', p(0, -10));
    spawnBuilding(s, i, 'sanctuary', p(0, 13));
    spawnUnit(s, i, 'hero', p(8, 6));
    for (let j = 0; j < 4; j++) spawnUnit(s, i, 'worker', p(9, (j - 1.5) * 2));
    add(s, { type: 'resource', kind: 'gold', ...p(13, -12), hp: 1, amount: 14000, radius: RESOURCE_RADII.gold, owner: -1, team: -1 });
    for (let j = 0; j < 16; j++) {
      const point = p(12 + Math.floor(j / 4) * 2.5, 13 + j % 4 * 2.5);
      if (worldLand(s, point.x, point.z)) add(s, { type: 'resource', kind: 'lumber', ...point, hp: 1, amount: 350, radius: RESOURCE_RADII.lumber, owner: -1, team: -1 });
    }
  });
  const camps = map ? map.islands.map(island => ({ x: island.x, z: island.z - 10 })) : [{ x: 30, z: 39 }, { x: 66, z: 39 }, { x: 48, z: 73 }];
  for (const [index, point] of camps.entries()) {
    const fantasy = map?.kind === 'fantasy';
    const count = fantasy ? 4 : 3;
    for (let j = 0; j < count; j++) {
      const at = { x: point.x + (j - (count - 1) / 2) * 2, z: point.z };
      spawnUnit(s, -1, fantasy ? 'campguard' : 'prowler', at, { home: { ...at }, ...(fantasy ? { camp: index } : {}) });
    }
    add(s, { type: 'resource', kind: 'gold', x: point.x, z: point.z + 4, hp: 1, amount: 7000, radius: RESOURCE_RADII.gold, owner: -1, team: -1 });
  }
  const dragons = map?.kind === 'fantasy' ? map.islands.map(island => ({ x: island.x + 48, z: island.z - 48 })) :
    map ? map.islands.map(island => ({ x: island.x, z: island.z })) : [{ x: 33, z: 49 }, { x: 63, z: 49 }];
  for (const point of dragons)
    spawnUnit(s, -1, 'dragon', point, { home: { ...point } });
  const elderIsland = map?.islands.find(island => island.empty);
  const elder = elderIsland ? { x: elderIsland.x, z: elderIsland.z + 8 } : map ? null : { x: 48, z: 39 };
  if (elder) spawnUnit(s, -1, 'elder', elder, { home: { ...elder } });
  updateVision(s);
  return s;
}
