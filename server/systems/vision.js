// Fog of war, remembered buildings and the per-player view of the game.
import { CELL, BUILDINGS, UNITS } from '../../shared/content.js';
import { packFog } from '../../shared/fog.js';
import { causewayPhase } from '../../shared/islands.js';
import { alive, gridHeight, gridWidth, stats, supply, worldCell } from './world.js';

const publicMaps = new WeakMap();
const visionCache = new WeakMap();
function publicMap(map) {
  if (!publicMaps.has(map)) publicMaps.set(map, {
    ...map, islands: map.islands.map(({ id, x, z, empty }) => ({ id, x, z, empty })),
  });
  return publicMaps.get(map);
}
export function visionGrid(s, player, marked = null) {
  const width = gridWidth(s), height = gridHeight(s);
  const team = s.players[player].team;
  let teams = visionCache.get(s);
  if (!teams) { teams = new Map(); visionCache.set(s, teams); }
  let cached = teams.get(team);
  if (!cached || cached.width !== width || cached.height !== height) {
    cached = { width, height, grid: new Uint8Array(width * height), counts: new Uint32Array(width * height), marked: new Set(), sources: new Map(), epoch: 0 };
    teams.set(team, cached);
  }
  const epoch = ++cached.epoch;
  let changed = false;
  const prepareChange = () => {
    // Callers can still be using the previously returned vision grid.
    if (!changed) { cached.grid = cached.grid.slice(); changed = true; }
  };
  const remove = source => {
    prepareChange();
    for (const index of source.cells) if (--cached.counts[index] === 0) {
      cached.grid[index] = 0;
      cached.marked.delete(index);
    }
  };
  for (const e of s.entities) {
    if (e.team !== team || e.owner < 0 || !alive(e)) continue;
    const previous = cached.sources.get(e.id);
    if (previous && previous.x === e.x && previous.z === e.z && previous.kind === e.kind && previous.type === e.type) {
      previous.epoch = epoch;
      continue;
    }
    if (previous) remove(previous);
    else prepareChange();
    const cells = [];
    const r = (e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind]).sight;
    for (let z = Math.max(0, Math.floor((e.z - r) / CELL)); z <= Math.min(height - 1, Math.floor((e.z + r) / CELL)); z++) {
      const dz = z * CELL + 1 - e.z, remaining = r * r - dz * dz;
      if (remaining < 0) continue;
      const reach = Math.sqrt(remaining);
      for (let x = Math.max(0, Math.floor((e.x - reach - 1) / CELL)); x <= Math.min(width - 1, Math.ceil((e.x + reach - 1) / CELL)); x++)
        if ((x * CELL + 1 - e.x) ** 2 <= remaining) {
          const index = z * width + x;
          cells.push(index);
          if (cached.counts[index]++ === 0) {
            cached.grid[index] = 1;
            cached.marked.add(index);
          }
        }
    }
    cached.sources.set(e.id, { x: e.x, z: e.z, kind: e.kind, type: e.type, cells, epoch });
  }
  for (const [id, source] of cached.sources) if (source.epoch !== epoch) {
    remove(source);
    cached.sources.delete(id);
  }
  if (marked) for (const index of cached.marked) marked.push(index);
  return cached.grid;
}
export function updateVision(s) {
  const teamCache = new Map();
  for (const player of s.players) {
    let vision = teamCache.get(player.team);
    if (!vision) {
      const marked = [], grid = visionGrid(s, player.id, marked);
      vision = { grid, marked }; teamCache.set(player.team, vision);
    }
    const { grid, marked } = vision;
    for (const index of marked) s.explored[player.id][index] = 1;
    for (const e of s.entities) {
      if (!grid[worldCell(s, e.x, e.z)] || e.type !== 'building' || e.team === player.team) continue;
      s.memory[player.id][e.id] = publicEntity(s, e, false);
    }
    for (const [id, e] of Object.entries(s.memory[player.id]))
      if (grid[worldCell(s, e.x, e.z)] && !s.entities.some(current => current.id === Number(id) && alive(current))) delete s.memory[player.id][id];
  }
}
export function visible(s, player, entity) { return entity.team === s.players[player].team || Boolean(visionGrid(s, player)[worldCell(s, entity.x, entity.z)]); }
function publicEntity(s, e, own) {
  const definition = e.type === 'resource' ? null : e.kind === 'hero' ? stats(s, e) :
    e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind];
  const value = { id: e.id, type: e.type, kind: e.kind, x: e.x, z: e.z, owner: e.owner, team: e.team, radius: e.radius, hp: e.hp, maxHp: definition?.hp || 1 };
  if (e.attackTick !== undefined) value.attackTick = e.attackTick;
  if (e.drenchedUntilTick !== undefined) value.drenchedUntilTick = e.drenchedUntilTick;
  if (e.moltenTauntUntilTick !== undefined) value.moltenTauntUntilTick = e.moltenTauntUntilTick;
  if (e.camp !== undefined) value.campGuard = true;
  if (e.type === 'resource') value.amount = e.amount;
  if (e.type === 'building') value.construction = e.construction;
  if (own) {
    if (e.type === 'building') { value.queue = e.queue; value.rally = e.rally || null; }
    value.order = e.order ? { action: e.order.action, point: e.order.point, target: e.order.target } : null;
    value.carry = e.carry;
    if (e.type === 'unit') value.inCombat = Boolean(e.inCombat);
  }
  if (e.kind === 'hero') Object.assign(value, {
    archetype: e.archetype, level: e.level, mana: e.mana, maxMana: definition.mana,
    ...(own ? { xp: e.xp, points: e.points, skills: e.skills, cds: e.cds, inventory: e.inventory } : {}),
  });
  return value;
}
export function snapshot(s, player, compactFog = false) {
  const grid = visionGrid(s, player), team = s.players[player].team;
  const seen = e => grid[worldCell(s, e.x, e.z)];
  const entities = s.entities.filter(e => alive(e) && (e.team === team || seen(e))).map(e => publicEntity(s, e, e.owner === player));
  for (const memory of Object.values(s.memory[player]))
    if (!grid[worldCell(s, memory.x, memory.z)]) entities.push({ ...memory, remembered: true });
  return {
    tick: s.tick, winner: s.winner, you: player,
    ...(s.map ? { map: publicMap(s.map), traders: s.traders } : {}),
    ...(s.shrine ? { shrine: { ...s.shrine } } : {}),
    ...(s.map ? { causeway: causewayPhase(s.tick) } : {}),
    players: s.players.map(p => ({
      id: p.id, name: p.name, team: p.team, controller: p.controller, hero: p.hero, race: p.race || 'human', eliminated: p.eliminated,
      ...(p.id === player ? { gold: p.gold, lumber: p.lumber, upgrade: p.upgrade, supply: supply(s, p.id), milestones: p.milestones || {}, walkthroughVersion: 1, heroDead: p.heroDead ? { level: p.heroDead.level } : null } : {}),
    })),
    entities, items: s.items.filter(seen),
    projectiles: s.projectiles.filter(p => seen(p) && seen(p.targetPoint)).map(p => ({ id: p.id, x: p.x, z: p.z, targetPoint: p.targetPoint, color: p.color, kind: p.kind })),
    effects: s.effects.filter(seen),
    ...(s.map ? { fogPacked: packFog(grid, s.explored[player], compactFog) } :
      { fog: Array.from(grid, (v, i) => v ? 2 : s.explored[player][i] ? 1 : 0) }),
  };
}
