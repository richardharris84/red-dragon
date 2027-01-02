// Match setup and the fixed-step update. The rules live in ./systems.
import { VERSION, STEP, CELL, GRID, STARTS, RESOURCE_RADII, distance } from '../shared/content.js';
import { createIslandLayout } from '../shared/islands.js';
import { blockedCells, spatialIndex } from './navigation.js';
import { aiTurn } from './systems/ai.js';
import { engage, updateProjectiles } from './systems/combat.js';
import { construct, gather, produce } from './systems/economy.js';
import { separateUnits, walk } from './systems/movement.js';
import { updateVision, visionGrid } from './systems/vision.js';
import { ExplorationGrid } from './exploration-grid.js';
import { add, alive, indexEntities, milestone, resetOrder, spawnBuilding, spawnUnit, stats, worldLand } from './systems/world.js';

export { applyCommand, placement } from './systems/commands.js';
export { snapshot, updateVision } from './systems/vision.js';
export { spawnBuilding, spawnUnit, stats, supply } from './systems/world.js';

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

// Hero mana and cooldowns, menders, and wildlife returning home. Returns false if that used up the unit's turn.
function upkeep(s, e, { nearby, candidates, blocked }) {
  if (e.kind === 'hero') {
    e.mana = Math.min(stats(s, e).mana, e.mana + stats(s, e).regen * STEP);
    e.cds = e.cds.map(c => Math.max(0, c - STEP));
  }
  if (e.kind === 'mender' && e.cooldown <= 0) {
    const target = nearby(e, 8, candidates).find(t => t.team === e.team && t.type === 'unit' && t.hp > 0 && t.hp < stats(s, t).hp && distance(t, e) < 8);
    if (target) { target.hp = Math.min(stats(s, target).hp, target.hp + 25); e.cooldown = 1.5; s.effects.push({ x: target.x, z: target.z, kind: 'heal', radius: 1, ttl: 0.5 }); }
  }
  if (e.home && !e.returning && distance(e, e.home) > 15) {
    e.returning = true; resetOrder(e, null);
  }
  if (e.home && e.returning) {
    e.hp = Math.min(stats(s, e).hp, e.hp + 40 * STEP);
    if (walk(s, e, e.home, 1, blocked)) e.returning = false;
    return false;
  }
  return true;
}

// Orders that replace automatic combat. Returns whether the unit had one.
function followOrder(s, e, { byId, blocked }) {
  const action = e.order?.action;
  if (action === 'construct') construct(s, e, byId.get(e.order.target), blocked);
  else if (action === 'gather') {
    const target = byId.get(e.order.target);
    gather(s, e, target?.amount > 0 ? target : undefined, blocked);
  } else if (action === 'pickup') {
    const item = s.items.find(i => i.id === e.order.target);
    if (!item || e.inventory.length >= 6) resetOrder(e, null);
    else if (walk(s, e, item, 2, blocked)) { e.inventory.push(item.kind); s.items = s.items.filter(i => i.id !== item.id); milestone(s, e.owner, 'pickup'); resetOrder(e, null); }
  } else if (action === 'move') {
    if (walk(s, e, e.order.point, e.order.stop ?? 1.3, blocked)) resetOrder(e, null);
  } else return false;
  return true;
}

function updateEntity(s, e, tick) {
  if (e.type === 'unit') e.inCombat = false;
  e.cooldown = Math.max(0, e.cooldown - STEP);
  e.slow = Math.max(0, (e.slow || 0) - STEP);
  if (e.type === 'building') {
    if (e.construction || !produce(s, e, tick.blocked) || e.kind !== 'tower') return;
  } else if (!upkeep(s, e, tick) || followOrder(s, e, tick)) return;
  if (engage(s, e, tick)) return;
  if (e.type === 'unit' && e.order?.action === 'attackMove') {
    if (walk(s, e, e.order.point, 1.5, tick.blocked)) resetOrder(e, null);
  } else if (e.home && distance(e, e.home) > 1) walk(s, e, e.home, 1, tick.blocked);
}

function removeDefeated(s) {
  s.entities = s.entities.filter(e => e.hp > 0 && (e.type !== 'resource' || e.amount > 0));
  for (const player of s.players) {
    if (!player.eliminated && !s.entities.some(e => e.owner === player.id && e.type === 'building')) {
      player.eliminated = true;
      s.entities = s.entities.filter(e => e.owner !== player.id);
    }
  }
  const teams = new Set(s.players.filter(p => !p.eliminated).map(p => p.team));
  if (teams.size <= 1) s.winner = teams.size ? [...teams][0] : -1;
}

export function stepGame(s) {
  if (s.winner !== null) return;
  s.tick++;
  for (const player of s.players) if (player.controller === 'ai') aiTurn(s, player);
  const blocked = blockedCells(s), nearby = spatialIndex(s.entities.filter(alive)), candidates = [];
  const teamGrids = new Map(), grids = new Map();
  for (const player of s.players) {
    if (!teamGrids.has(player.team)) teamGrids.set(player.team, visionGrid(s, player.id));
    grids.set(player.id, teamGrids.get(player.team));
  }
  const tick = { blocked, nearby, candidates, grids, byId: indexEntities(s) };
  for (const e of s.entities) if (alive(e) && e.type !== 'resource') updateEntity(s, e, tick);
  updateProjectiles(s, tick.byId);
  s.effects.forEach(e => { e.ttl -= STEP; }); s.effects = s.effects.filter(e => e.ttl > 0);
  separateUnits(s, blocked, candidates);
  removeDefeated(s);
  if (s.tick % 4 === 0) updateVision(s);
}
