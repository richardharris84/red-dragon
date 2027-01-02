// State helpers shared by the simulation systems.
import { CELL, GRID, STARTS, TRADER, BUILDINGS, UNITS, ITEMS, land, cellIndex } from '../../shared/content.js';
import { mapLand } from '../../shared/islands.js';

export const enemy = (a, b) => a.team !== b.team && (a.team >= 0 || b.team >= 0) && ['unit', 'building'].includes(b.type) && b.hp > 0;
export const alive = e => e.hp > 0;
export const ownerEntities = (s, player) => s.entities.filter(e => e.owner === player && alive(e));
export const owned = (s, player, id) => s.entities.find(e => e.id === id && e.owner === player && alive(e));
export const gridWidth = s => s.map ? s.map.width / CELL : GRID;
export const gridHeight = s => s.map ? s.map.height / CELL : GRID;
export const worldLand = (s, x, z) => s.map ? mapLand(s.map, x, z, s.tick) : land(x, z);
export const worldCell = (s, x, z) => s.map ?
  Math.max(0, Math.min(gridHeight(s) - 1, Math.floor(z / CELL))) * gridWidth(s) +
    Math.max(0, Math.min(gridWidth(s) - 1, Math.floor(x / CELL))) : cellIndex(x, z);
export const playerStart = (s, player) => s.starts ? s.starts[player] : STARTS[player];
export const traders = s => s.traders || [TRADER];

export function milestone(s, owner, action) {
  const player = s.players[owner];
  if (!player || player.controller !== 'human') return;
  player.milestones ??= {};
  player.milestones[action] = (player.milestones[action] || 0) + 1;
}
export function milestoneAmount(s, owner, action, amount) {
  const player = s.players[owner];
  if (!player || player.controller !== 'human' || !Number.isFinite(amount) || amount <= 0) return;
  player.milestones ??= {};
  player.milestones[action] = (player.milestones[action] || 0) + amount;
}
export function random(s) {
  s.seed = (Math.imul(s.seed, 1664525) + 1013904223) >>> 0;
  return s.seed / 4294967296;
}
export function add(s, data) {
  const entity = { id: s.nextId++, cooldown: 0, order: null, path: [], pathAge: 0, ...data };
  s.entities.push(entity);
  return entity;
}
export function spawnUnit(s, owner, kind, point, extra = {}) {
  const d = UNITS[kind];
  return add(s, {
    type: 'unit', kind, owner, team: owner < 0 ? -1 : s.players[owner].team,
    x: point.x, z: point.z, hp: d.hp, radius: d.radius, slow: 0, carry: null,
    ...(kind === 'hero' ? { archetype: s.players[owner].hero, level: 1, xp: 0, points: 1, skills: [0, 0, 0, 0], cds: [0, 0, 0, 0], mana: 150, inventory: [] } : {}),
    ...extra,
  });
}
export function spawnBuilding(s, owner, kind, point, complete = true) {
  const d = BUILDINGS[kind];
  return add(s, {
    type: 'building', kind, owner, team: s.players[owner].team, x: point.x, z: point.z,
    hp: complete ? d.hp : d.hp * 0.1, radius: d.radius,
    construction: complete ? 0 : d.time, queue: [],
  });
}

// The result is read-only: units without modifiers share their content definition.
export function stats(s, e) {
  const d = e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind];
  if (e.kind !== 'hero' && !(e.owner >= 0 && d.damage && s.players[e.owner].upgrade)) return d;
  const result = { ...d };
  if (e.kind === 'hero') {
    result.hp += (e.level - 1) * 70;
    result.damage += (e.level - 1) * 3;
    result.mana = 150 + (e.level - 1) * 20;
    result.regen = 2;
    if (e.archetype === 'mage') result.range = 10;
    if (e.archetype === 'tide') result.range = 9;
    if (e.archetype === 'warden') result.hp += e.skills[2] * 100;
    if (e.archetype === 'mage') result.regen += e.skills[2] * 1.2;
    if (e.archetype === 'tide') result.damage += e.skills[2] * 7;
    for (const item of e.inventory) {
      const def = ITEMS[item];
      if (def.stat) result[def.stat] = (result[def.stat] || 0) + def.value;
    }
  }
  if (e.owner >= 0 && result.damage) result.damage *= 1 + s.players[e.owner].upgrade * 0.15;
  return result;
}
export function supply(s, player) {
  const entities = ownerEntities(s, player);
  const used = entities.reduce((n, e) => n + (e.type === 'unit' ? UNITS[e.kind].supply : e.queue.reduce((sum, q) => sum + (UNITS[q.kind]?.supply || 0), 0)), 0);
  const cap = Math.min(60, entities.reduce((n, e) => n + (e.type === 'building' && !e.construction ? BUILDINGS[e.kind].supply : 0), 0));
  return { used, cap };
}
export function pay(player, definition) {
  if (player.gold < definition.gold || player.lumber < definition.lumber) return false;
  player.gold -= definition.gold;
  player.lumber -= definition.lumber;
  return true;
}
export function resetOrder(e, order) { e.order = order; e.path = []; e.pathAge = 0; }

// Id lookup for one tick. Orders and projectiles never refer to entities created during that tick's update.
const indexes = new WeakMap();
export function indexEntities(s) {
  let index = indexes.get(s);
  if (!index) indexes.set(s, index = new Map());
  index.clear();
  for (const e of s.entities) index.set(e.id, e);
  return index;
}
