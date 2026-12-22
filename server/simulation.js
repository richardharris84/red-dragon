import { VERSION, STEP, SIZE, CELL, GRID, STARTS, TRADER, BUILDINGS, UNITS, HEROES, ITEMS, distance, land, cellIndex } from '../shared/content.js';
import { blockedCells, findPath, spatialIndex } from './navigation.js';

const enemy = (a, b) => a.team !== b.team && (a.team >= 0 || b.team >= 0) && ['unit', 'building'].includes(b.type) && b.hp > 0;
const alive = e => e.hp > 0;
const ownerEntities = (s, player) => s.entities.filter(e => e.owner === player && alive(e));
const fail = message => ({ ok: false, error: message });
const success = { ok: true };
function milestone(s, owner, action) {
  const player = s.players[owner];
  if (!player || player.controller !== 'human') return;
  player.milestones ??= {};
  player.milestones[action] = (player.milestones[action] || 0) + 1;
}

function random(s) {
  s.seed = (Math.imul(s.seed, 1664525) + 1013904223) >>> 0;
  return s.seed / 4294967296;
}
function add(s, data) {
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
export function createGame(slots, seed = 16427) {
  const s = {
    version: VERSION, tick: 0, nextId: 1, seed, winner: null, entities: [], items: [], projectiles: [], effects: [],
    players: slots.map((slot, i) => ({ id: i, name: slot.name, team: slot.team, controller: slot.controller, hero: slot.hero, difficulty: slot.difficulty || 'normal', gold: 450, lumber: 250, upgrade: 0, eliminated: false, heroDead: null })),
    explored: slots.map(() => Array(GRID * GRID).fill(0)), memory: slots.map(() => ({})),
    ai: slots.map(() => ({ next: 20, wave: 0, scout: 0 })),
  };
  STARTS.forEach((start, i) => {
    const dx = (48 - start.x) / distance(start, { x: 48, z: 48 });
    const dz = (48 - start.z) / distance(start, { x: 48, z: 48 });
    const p = (forward, side) => ({ x: start.x + dx * forward - dz * side, z: start.z + dz * forward + dx * side });
    spawnBuilding(s, i, 'keep', start);
    spawnBuilding(s, i, 'lodge', p(0, -7));
    spawnBuilding(s, i, 'sanctuary', p(0, 7));
    spawnUnit(s, i, 'hero', p(7, 0));
    for (let j = 0; j < 4; j++) spawnUnit(s, i, 'worker', p(5, (j - 1.5) * 1.7));
    add(s, { type: 'resource', kind: 'gold', ...p(9, -10), hp: 1, amount: 14000, radius: 1.4, owner: -1, team: -1 });
    for (let j = 0; j < 16; j++) {
      const point = p(8 + Math.floor(j / 4) * 2.5, 9 + j % 4 * 2.5);
      if (land(point.x, point.z)) add(s, { type: 'resource', kind: 'lumber', ...point, hp: 1, amount: 350, radius: 0.8, owner: -1, team: -1 });
    }
  });
  for (const point of [{ x: 30, z: 39 }, { x: 66, z: 39 }, { x: 48, z: 73 }]) {
    for (let j = 0; j < 3; j++) {
      const at = { x: point.x + (j - 1) * 2, z: point.z };
      spawnUnit(s, -1, 'prowler', at, { home: { ...at } });
    }
    add(s, { type: 'resource', kind: 'gold', x: point.x, z: point.z + 4, hp: 1, amount: 7000, radius: 1.4, owner: -1, team: -1 });
  }
  for (const point of [{ x: 33, z: 49 }, { x: 63, z: 49 }])
    spawnUnit(s, -1, 'dragon', point, { home: { ...point } });
  spawnUnit(s, -1, 'elder', { x: 48, z: 39 }, { home: { x: 48, z: 39 } });
  updateVision(s);
  return s;
}

export function stats(s, e) {
  const d = e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind];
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
function pay(player, definition) {
  if (player.gold < definition.gold || player.lumber < definition.lumber) return false;
  player.gold -= definition.gold;
  player.lumber -= definition.lumber;
  return true;
}
function visionGrid(s, player) {
  const result = new Uint8Array(GRID * GRID);
  const team = s.players[player].team;
  for (const e of s.entities) {
    if (e.team !== team || e.owner < 0 || !alive(e)) continue;
    const r = (e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind]).sight;
    for (let z = Math.max(0, Math.floor((e.z - r) / CELL)); z <= Math.min(GRID - 1, Math.floor((e.z + r) / CELL)); z++)
      for (let x = Math.max(0, Math.floor((e.x - r) / CELL)); x <= Math.min(GRID - 1, Math.floor((e.x + r) / CELL)); x++)
        if (Math.hypot(x * CELL + 1 - e.x, z * CELL + 1 - e.z) <= r) result[z * GRID + x] = 1;
  }
  return result;
}
export function updateVision(s) {
  const teamCache = new Map();
  for (const player of s.players) {
    let grid = teamCache.get(player.team);
    if (!grid) { grid = visionGrid(s, player.id); teamCache.set(player.team, grid); }
    for (let i = 0; i < grid.length; i++) if (grid[i]) s.explored[player.id][i] = 1;
    for (const e of s.entities) {
      if (!grid[cellIndex(e.x, e.z)] || e.type !== 'building' || e.team === player.team) continue;
      s.memory[player.id][e.id] = publicEntity(s, e, false);
    }
    for (const [id, e] of Object.entries(s.memory[player.id]))
      if (grid[cellIndex(e.x, e.z)] && !s.entities.some(current => current.id === Number(id) && alive(current))) delete s.memory[player.id][id];
  }
}
function visible(s, player, entity) { return entity.team === s.players[player].team || Boolean(visionGrid(s, player)[cellIndex(entity.x, entity.z)]); }
function publicEntity(s, e, own) {
  const definition = e.type === 'resource' ? null : stats(s, e);
  const value = { id: e.id, type: e.type, kind: e.kind, x: e.x, z: e.z, owner: e.owner, team: e.team, radius: e.radius, hp: e.hp, maxHp: definition?.hp || 1 };
  if (e.type === 'resource') value.amount = e.amount;
  if (e.type === 'building') value.construction = e.construction;
  if (own) {
    if (e.type === 'building') value.queue = e.queue;
    value.order = e.order ? { action: e.order.action, point: e.order.point, target: e.order.target } : null;
    value.carry = e.carry;
  }
  if (e.kind === 'hero') Object.assign(value, {
    archetype: e.archetype, level: e.level, mana: e.mana, maxMana: definition.mana,
    ...(own ? { xp: e.xp, points: e.points, skills: e.skills, cds: e.cds, inventory: e.inventory } : {}),
  });
  return value;
}
export function snapshot(s, player) {
  const grid = visionGrid(s, player), team = s.players[player].team;
  const seen = e => grid[cellIndex(e.x, e.z)];
  const entities = s.entities.filter(e => alive(e) && (e.team === team || seen(e))).map(e => publicEntity(s, e, e.owner === player));
  for (const memory of Object.values(s.memory[player]))
    if (!grid[cellIndex(memory.x, memory.z)]) entities.push({ ...memory, remembered: true });
  return {
    tick: s.tick, winner: s.winner, you: player,
    players: s.players.map(p => ({
      id: p.id, name: p.name, team: p.team, controller: p.controller, hero: p.hero, eliminated: p.eliminated,
      ...(p.id === player ? { gold: p.gold, lumber: p.lumber, upgrade: p.upgrade, supply: supply(s, p.id), milestones: p.milestones || {}, heroDead: p.heroDead ? { level: p.heroDead.level } : null } : {}),
    })),
    entities, items: s.items.filter(seen),
    projectiles: s.projectiles.filter(p => seen(p) && seen(p.targetPoint)).map(p => ({ id: p.id, x: p.x, z: p.z, targetPoint: p.targetPoint, color: p.color })),
    effects: s.effects.filter(seen),
    fog: Array.from(grid, (v, i) => v ? 2 : s.explored[player][i] ? 1 : 0),
  };
}
function owned(s, player, id) { return s.entities.find(e => e.id === id && e.owner === player && alive(e)); }
export function placement(s, kind, point) {
  const r = BUILDINGS[kind].radius;
  if (![[-r, -r], [-r, r], [r, -r], [r, r], [0, 0]].every(([dx, dz]) => land(point.x + dx, point.z + dz))) return false;
  if (distance(point, TRADER) < r + 4) return false;
  return !s.entities.some(e => alive(e) && distance(e, point) < e.radius + r + (e.type === 'unit' ? 0.25 : 1));
}
function resetOrder(e, order) { e.order = order; e.path = []; e.pathAge = 0; }

export function applyCommand(s, playerId, c) {
  const player = s.players[playerId];
  if (!player || player.eliminated || s.winner !== null) return fail('This player cannot issue commands.');
  if (['move', 'attackMove', 'attack', 'gather', 'pickup', 'construct', 'stop', 'build'].includes(c.action)) {
    const units = [...new Set(c.ids)].map(id => owned(s, playerId, id));
    if (units.some(e => !e || e.type !== 'unit')) return fail('Select your own living units.');
    if (c.action === 'stop') { units.forEach(e => resetOrder(e, null)); return success; }
    if (c.action === 'build') {
      const worker = units.find(e => e.kind === 'worker');
      if (!worker) return fail('A worker must construct this building.');
      if (!visible(s, playerId, { ...c.point, team: -1 })) return fail('Explore the construction site first.');
      if (!placement(s, c.kind, c.point)) return fail('Cannot build here: choose clear, dry land.');
      if (!pay(player, BUILDINGS[c.kind])) return fail('Not enough gold or lumber.');
      const building = spawnBuilding(s, playerId, c.kind, c.point, false);
      resetOrder(worker, { action: 'construct', target: building.id });
      return success;
    }
    if (c.action === 'move' || c.action === 'attackMove') {
      if (!land(c.point.x, c.point.z)) return fail('Ground units cannot cross deep water.');
      units.forEach((e, i) => resetOrder(e, { action: c.action, point: { x: Math.max(1, Math.min(SIZE - 1, c.point.x + (i % 3 - 1) * 1.2)), z: Math.max(1, Math.min(SIZE - 1, c.point.z + Math.floor(i / 3) * 1.2)) } }));
      return success;
    }
    if (c.action === 'pickup') {
      const item = s.items.find(item => item.id === c.target);
      const hero = units.find(e => e.kind === 'hero');
      if (!item || !hero || !visible(s, playerId, { ...item, team: -1 })) return fail('Select a hero and a visible item.');
      resetOrder(hero, { action: 'pickup', target: item.id }); return success;
    }
    const target = s.entities.find(e => e.id === c.target && alive(e));
    if (!target || !visible(s, playerId, target)) return fail('Target is not visible.');
    if (c.action === 'construct' && (target.owner !== playerId || target.type !== 'building' || !target.construction || units.some(e => e.kind !== 'worker')))
      return fail('Select workers and your own unfinished building.');
    if (c.action === 'gather' && (target.type !== 'resource' || units.some(e => e.kind !== 'worker'))) return fail('Only workers can gather resources.');
    if (c.action === 'attack' && !enemy(units[0], target)) return fail('You cannot attack this target.');
    units.forEach(e => resetOrder(e, { action: c.action, target: target.id })); return success;
  }
  if (c.action === 'train' || c.action === 'upgrade') {
    const building = owned(s, playerId, c.building);
    if (!building || building.type !== 'building' || building.construction) return fail('Select a completed building.');
    if (building.queue.length >= 5) return fail('Production queue is full.');
    if (c.action === 'upgrade') {
      if (building.kind !== 'keep' || player.upgrade >= 3 || building.queue.some(q => q.kind === 'upgrade')) return fail('Upgrade unavailable.');
      if (!pay(player, { gold: 150 * (player.upgrade + 1), lumber: 80 })) return fail('Not enough gold or lumber.');
      building.queue.push({ kind: 'upgrade', remaining: 20, time: 20 }); return success;
    }
    if (!BUILDINGS[building.kind].trains.includes(c.kind)) return fail('This building cannot train that unit.');
    if (c.kind === 'hero' && (ownerEntities(s, playerId).some(e => e.kind === 'hero') || ownerEntities(s, playerId).some(e => e.queue?.some(q => q.kind === 'hero')))) return fail('Your hero is already alive or reviving.');
    const { used, cap } = supply(s, playerId), def = UNITS[c.kind];
    if (used + def.supply > cap) return fail('Not enough supply. Build a Wayfarer Lodge.');
    if (!pay(player, def)) return fail('Not enough gold or lumber.');
    building.queue.push({ kind: c.kind, remaining: def.time, time: def.time }); return success;
  }
  const hero = owned(s, playerId, c.hero);
  if (!hero || hero.kind !== 'hero') return fail('Select your living hero.');
  if (c.action === 'learn') {
    const limit = c.skill === 3 ? 1 : 3;
    if (!hero.points || hero.skills[c.skill] >= limit || (c.skill === 3 && hero.level < 6) ||
      (c.skill !== 3 && hero.skills[c.skill] >= Math.ceil(hero.level / 2))) return fail('This skill cannot be learned at the current level.');
    const before = stats(s, hero).hp;
    hero.skills[c.skill]++; hero.points--;
    hero.hp += stats(s, hero).hp - before; return success;
  }
  if (c.action === 'cast') {
    const def = HEROES[hero.archetype].abilities[c.skill], rank = hero.skills[c.skill];
    if (def.passive || !rank) return fail('Learn an active ability first.');
    if (hero.cds[c.skill] > 0 || hero.mana < def.mana) return fail('Ability is cooling down or needs more mana.');
    if (distance(hero, c.point) > def.range || !visible(s, playerId, { ...c.point, team: -1 })) return fail('Ability target must be visible and in range.');
    hero.mana -= def.mana; hero.cds[c.skill] = def.cooldown;
    const healing = ['heal', 'renew'].includes(def.effect);
    const radius = ['storm', 'renew'].includes(def.effect) ? 7 : 4.5;
    s.effects.push({ ...c.point, kind: healing ? 'heal' : 'fire', radius, ttl: 0.8 });
    for (const target of s.entities.filter(alive)) {
      if (distance(target, c.point) > radius + target.radius || !['unit', 'building'].includes(target.type)) continue;
      if (healing && target.team === hero.team) target.hp = Math.min(stats(s, target).hp, target.hp + (def.effect === 'renew' ? 350 : 90 + rank * 55));
      else if (!healing && enemy(hero, target) && visible(s, playerId, target)) {
        hurt(s, target, (def.effect === 'storm' ? 280 : 45 + rank * 40), hero);
        if (def.effect === 'slow') target.slow = 5;
      }
    }
    return success;
  }
  if (c.action === 'buy') {
    if (distance(hero, TRADER) > 9) return fail('Move your hero near the neutral trader.');
    if (hero.inventory.length >= 6) return fail('Inventory is full.');
    if (player.gold < ITEMS[c.item].gold) return fail('Not enough gold.');
    player.gold -= ITEMS[c.item].gold; hero.inventory.push(c.item); return success;
  }
  const item = hero.inventory[c.slot];
  if (!item) return fail('Inventory slot is empty.');
  if (c.action === 'use') {
    const def = ITEMS[item];
    if (!def.effect) return fail('Equipment works passively. Use Drop to remove it.');
    if (def.effect === 'heal') hero.hp = Math.min(stats(s, hero).hp, hero.hp + def.value);
    if (def.effect === 'mana') hero.mana = Math.min(stats(s, hero).mana, hero.mana + def.value);
    hero.inventory.splice(c.slot, 1); return success;
  }
  if (c.action === 'drop') {
    hero.inventory.splice(c.slot, 1);
    s.items.push({ id: s.nextId++, kind: item, x: hero.x + 1, z: hero.z });
    hero.hp = Math.min(hero.hp, stats(s, hero).hp); return success;
  }
  return fail('Unknown command.');
}

function hurt(s, target, amount, source) {
  if (target.hp <= 0) return;
  target.hp -= amount;
  if (target.hp > 0) return;
  if (target.kind === 'hero') {
    for (const kind of target.inventory) s.items.push({ id: s.nextId++, kind, x: target.x + random(s) * 2 - 1, z: target.z + random(s) * 2 - 1 });
    target.inventory = [];
    s.players[target.owner].heroDead = structuredClone(target);
  }
  if (source.owner < 0) return;
  const player = s.players[source.owner];
  if (target.owner < 0) {
    const reward = UNITS[target.kind]?.reward || 0;
    player.gold += reward;
    if (target.kind === 'dragon' || target.kind === 'elder') player.lumber += Math.floor(reward * 0.4);
    else if (random(s) < 0.45) s.items.push({ id: s.nextId++, kind: random(s) < 0.5 ? 'salve' : 'draught', x: target.x, z: target.z });
  }
  if (target.kind === 'dragon' || target.kind === 'elder') return;
  const heroes = s.entities.filter(e => e.kind === 'hero' && e.hp > 0 && e.team === source.team && distance(e, target) < 22 && e.level < 10);
  const xp = UNITS[target.kind]?.xp || (target.type === 'building' ? 100 : 55);
  for (const hero of heroes) {
    hero.xp += Math.ceil(xp / heroes.length);
    while (hero.level < 10 && hero.xp >= hero.level * 100) {
      hero.xp -= hero.level * 100; hero.level++; hero.points++; hero.hp += 70; hero.mana += 20;
    }
    if (hero.level === 10) hero.xp = 0;
  }
}
function walk(s, e, goal, stop, blocked) {
  if (distance(e, goal) <= stop) return true;
  e.pathAge -= STEP;
  const key = `${Math.floor(goal.x / CELL)},${Math.floor(goal.z / CELL)}`;
  if (e.pathAge <= 0 || e.pathGoal !== key) {
    e.path = findPath(e, goal, blocked, stop);
    e.pathAge = 1 + (e.id % 5) * 0.07; e.pathGoal = key;
  }
  const next = e.path[0];
  if (!next) return false;
  const d = distance(e, next), amount = stats(s, e).speed * (e.slow > 0 ? 0.5 : 1) * STEP;
  if (d <= amount) { e.x = next.x; e.z = next.z; e.path.shift(); }
  else { e.x += (next.x - e.x) / d * amount; e.z += (next.z - e.z) / d * amount; }
  return false;
}
function combat(s, e, target, blocked) {
  const def = stats(s, e), range = def.range + target.radius;
  if (distance(e, target) > range) {
    if (e.type === 'unit') walk(s, e, target, range * 0.9, blocked);
    return;
  }
  if (e.cooldown > 0) return;
  e.cooldown = def.cooldown;
  let amount = def.damage;
  if (e.kind === 'ram' && target.type === 'building') amount *= 3;
  if (def.range > 4) {
    s.projectiles.push({ id: s.nextId++, source: { owner: e.owner, team: e.team }, target: target.id, x: e.x, z: e.z, targetPoint: { x: target.x, z: target.z }, damage: amount, color: e.owner < 0 ? 'red' : 'gold', ttl: 3 });
  } else hurt(s, target, amount, e);
}
function gathering(s, e, target, blocked) {
  if (!target || target.amount <= 0) {
    if (!e.carry) { resetOrder(e, null); return; }
  }
  if (e.carry && (e.carry.amount >= 20 || !target || target.amount <= 0)) {
    const keeps = s.entities.filter(b => b.owner === e.owner && b.kind === 'keep' && !b.construction && alive(b));
    keeps.sort((a, b) => distance(a, e) - distance(b, e));
    const keep = keeps[0];
    if (!keep) return;
    if (walk(s, e, keep, keep.radius + 3.5, blocked)) {
      s.players[e.owner][e.carry.kind] += e.carry.amount;
      e.carry = null; e.pathAge = 0;
    }
    return;
  }
  if (!walk(s, e, target, target.radius + 3.5, blocked)) return;
  if (!e.carry) e.carry = { kind: target.kind, amount: 0 };
  const amount = Math.min(5 * STEP, target.amount, 20 - e.carry.amount);
  e.carry.amount += amount; target.amount -= amount;
  if (amount > 0 && e.carry.kind === target.kind) milestone(s, e.owner, target.kind);
}
function aiTurn(s, player) {
  const state = s.ai[player.id];
  if (player.difficulty === 'easy' && !player.eliminated && s.tick < state.next) {
    const seen = visionGrid(s, player.id);
    const threat = s.entities.find(e => alive(e) && e.owner >= 0 && enemy({ team: player.team }, e) &&
      distance(e, STARTS[player.id]) < 22 && seen[cellIndex(e.x, e.z)]);
    if (threat) {
      const defenders = ownerEntities(s, player.id).filter(e => e.type === 'unit' && e.kind !== 'worker' &&
        !(e.order?.action === 'attackMove' && distance(e.order.point, threat) < 2));
      if (defenders.length) applyCommand(s, player.id, { action: 'attackMove', ids: defenders.map(e => e.id), point: { x: threat.x, z: threat.z } });
    }
  }
  if (s.tick < state.next || player.eliminated) return;
  state.next = s.tick + (player.difficulty === 'easy' ? 80 : 40);
  const own = ownerEntities(s, player.id), units = own.filter(e => e.type === 'unit'), buildings = own.filter(e => e.type === 'building');
  const seen = visionGrid(s, player.id);
  const resources = s.entities.filter(e => e.type === 'resource' && e.amount > 0 && seen[cellIndex(e.x, e.z)]);
  units.filter(e => e.kind === 'worker').forEach((worker, i) => {
    if (worker.order?.action === 'construct' && s.entities.some(e => e.id === worker.order.target && e.construction > 0)) return;
    const kind = i % 3 === 0 ? 'lumber' : 'gold';
    const nodes = resources.filter(e => e.kind === kind).sort((a, b) => distance(worker, a) - distance(worker, b));
    if (nodes.length && (!worker.order || worker.order.action !== 'gather' || !s.entities.some(e => e.id === worker.order.target && e.amount > 0)))
      applyCommand(s, player.id, { action: 'gather', ids: [worker.id], target: nodes[0].id });
  });
  const worker = units.find(e => e.kind === 'worker' && e.order?.action !== 'construct');
  const { used, cap } = supply(s, player.id);
  let build = null;
  if (!buildings.some(e => e.kind === 'barracks')) build = 'barracks';
  else if (cap - used < 5 && cap < 60 && !buildings.some(e => e.kind === 'lodge' && e.construction)) build = 'lodge';
  else if (!buildings.some(e => e.kind === 'sanctuary')) build = 'sanctuary';
  else if (!buildings.some(e => e.kind === 'tower') && s.tick > 2400) build = 'tower';
  if (worker && build && player.gold >= BUILDINGS[build].gold && player.lumber >= BUILDINGS[build].lumber) {
    const start = STARTS[player.id];
    let placed = false;
    for (let radius = 7; radius <= 18 && !placed; radius += 3)
      for (let j = 0; j < 12 && !placed; j++) {
        const point = { x: start.x + Math.cos(j * Math.PI / 6) * radius, z: start.z + Math.sin(j * Math.PI / 6) * radius };
        if (seen[cellIndex(point.x, point.z)] && placement(s, build, point))
          placed = applyCommand(s, player.id, { action: 'build', ids: [worker.id], kind: build, point }).ok;
      }
  }
  for (const building of buildings.filter(b => !b.construction && b.queue.length < 1)) {
    if (building.kind === 'keep' && units.filter(e => e.kind === 'worker').length < 7)
      applyCommand(s, player.id, { action: 'train', building: building.id, kind: 'worker' });
    if (building.kind === 'barracks') {
      const roster = ['guard', 'ranger', 'guard', 'mender', 'ram'];
      const kind = roster[state.wave % roster.length];
      if (applyCommand(s, player.id, { action: 'train', building: building.id, kind }).ok) state.wave++;
    }
    if (building.kind === 'sanctuary' && !units.some(e => e.kind === 'hero'))
      applyCommand(s, player.id, { action: 'train', building: building.id, kind: 'hero' });
    if (building.kind === 'keep' && units.length > 10)
      applyCommand(s, player.id, { action: 'upgrade', building: building.id });
  }
  const army = units.filter(e => e.kind !== 'worker');
  const threats = s.entities.filter(e => alive(e) && seen[cellIndex(e.x, e.z)] && enemy({ team: player.team }, e) && e.owner >= 0)
    .sort((a, b) => distance(a, STARTS[player.id]) - distance(b, STARTS[player.id]));
  const defense = threats.find(e => distance(e, STARTS[player.id]) < 22);
  const raidAllowed = player.difficulty !== 'easy' || s.tick >= 6000;
  let goal = defense || (raidAllowed && army.length >= 7 ? threats[0] : null);
  if (!goal && raidAllowed && army.length >= 7) {
    const starts = STARTS.filter((_, i) => s.players[i].team !== player.team && !s.players[i].eliminated);
    goal = starts[state.scout % Math.max(1, starts.length)];
    if (goal && army.some(e => distance(e, goal) < 5)) state.scout++;
  }
  if (!goal && army.length >= 3) goal = s.entities.find(e => e.kind === 'prowler' && seen[cellIndex(e.x, e.z)]);
  if (goal) applyCommand(s, player.id, { action: 'attackMove', ids: army.map(e => e.id), point: { x: goal.x, z: goal.z } });
  for (const hero of army.filter(e => e.kind === 'hero')) {
    if (hero.points) {
      const skill = hero.level >= 6 && !hero.skills[3] ? 3 : [0, 1, 2].find(i => hero.skills[i] < Math.min(3, Math.ceil(hero.level / 2)));
      if (skill !== undefined) applyCommand(s, player.id, { action: 'learn', hero: hero.id, skill });
    }
    for (let slot = hero.inventory.length - 1; slot >= 0; slot--)
      if ((hero.inventory[slot] === 'salve' && hero.hp < stats(s, hero).hp * 0.65) || (hero.inventory[slot] === 'draught' && hero.mana < 50))
        applyCommand(s, player.id, { action: 'use', hero: hero.id, slot });
    const loot = s.items.find(item => seen[cellIndex(item.x, item.z)] && distance(item, hero) < 7);
    if (loot && hero.inventory.length < 6) applyCommand(s, player.id, { action: 'pickup', ids: [hero.id], target: loot.id });
    if (distance(hero, TRADER) < 9 && hero.inventory.length < 6 && !hero.inventory.includes('salve'))
      applyCommand(s, player.id, { action: 'buy', hero: hero.id, item: 'salve' });
    const targets = s.entities.filter(e => alive(e) && enemy(hero, e) && seen[cellIndex(e.x, e.z)]).sort((a, b) => distance(a, hero) - distance(b, hero));
    const injured = army.find(e => e.hp < stats(s, e).hp * 0.65 && distance(hero, e) < 10);
    for (let skill = 0; skill < 4; skill++) {
      const def = HEROES[hero.archetype].abilities[skill];
      const healing = ['heal', 'renew'].includes(def.effect);
      const target = healing ? injured : targets[0];
      if (target && !def.passive) applyCommand(s, player.id, { action: 'cast', hero: hero.id, skill, point: { x: target.x, z: target.z } });
    }
  }
}

export function stepGame(s) {
  if (s.winner !== null) return;
  s.tick++;
  for (const player of s.players) if (player.controller === 'ai') aiTurn(s, player);
  const blocked = blockedCells(s), nearby = spatialIndex(s.entities.filter(alive));
  const grids = new Map(s.players.map(p => [p.id, visionGrid(s, p.id)]));
  for (const e of s.entities) {
    if (!alive(e) || e.type === 'resource') continue;
    e.cooldown = Math.max(0, e.cooldown - STEP);
    e.slow = Math.max(0, (e.slow || 0) - STEP);
    if (e.type === 'building') {
      if (e.construction) continue;
      if (e.queue.length) {
        const q = e.queue[0];
        q.remaining -= STEP;
        if (q.remaining <= 0) {
          e.queue.shift();
          if (q.kind === 'upgrade') { s.players[e.owner].upgrade++; milestone(s, e.owner, 'upgrade'); }
          else {
            const point = findSpawn(s, e, blocked);
            if (!point) { e.queue.unshift({ ...q, remaining: STEP }); continue; }
            const revived = q.kind === 'hero' ? s.players[e.owner].heroDead : null;
            const unit = spawnUnit(s, e.owner, q.kind, point, revived ? { level: revived.level, xp: revived.xp, points: revived.points, skills: [...revived.skills], cds: [0, 0, 0, 0] } : {});
            unit.hp = stats(s, unit).hp;
            milestone(s, e.owner, 'train');
            if (q.kind === 'hero') s.players[e.owner].heroDead = null;
          }
        }
      }
      if (e.kind !== 'tower') continue;
    } else {
      if (e.kind === 'hero') {
        e.mana = Math.min(stats(s, e).mana, e.mana + stats(s, e).regen * STEP);
        e.cds = e.cds.map(c => Math.max(0, c - STEP));
      }
      if (e.kind === 'mender' && e.cooldown <= 0) {
        const target = nearby(e, 8).find(t => t.team === e.team && t.type === 'unit' && t.hp > 0 && t.hp < stats(s, t).hp && distance(t, e) < 8);
        if (target) { target.hp = Math.min(stats(s, target).hp, target.hp + 25); e.cooldown = 1.5; s.effects.push({ x: target.x, z: target.z, kind: 'heal', radius: 1, ttl: 0.5 }); }
      }
      if (e.home && !e.returning && distance(e, e.home) > 15) {
        e.returning = true; resetOrder(e, null);
      }
      if (e.home && e.returning) {
        e.hp = Math.min(stats(s, e).hp, e.hp + 40 * STEP);
        if (walk(s, e, e.home, 1, blocked)) e.returning = false;
        continue;
      }
      if (e.order?.action === 'construct') {
        const b = s.entities.find(t => t.id === e.order.target && t.hp > 0);
        if (!b || !b.construction) { resetOrder(e, null); continue; }
        if (walk(s, e, b, b.radius + 3.5, blocked)) {
          const progress = Math.min(STEP, b.construction);
          b.construction = Math.max(0, b.construction - progress);
          b.hp = Math.min(BUILDINGS[b.kind].hp, b.hp + progress / BUILDINGS[b.kind].time * BUILDINGS[b.kind].hp * 0.9);
          if (!b.construction) milestone(s, e.owner, 'build');
        }
        continue;
      }
      if (e.order?.action === 'gather') {
        gathering(s, e, s.entities.find(t => t.id === e.order.target && t.amount > 0), blocked); continue;
      }
      if (e.order?.action === 'pickup') {
        const item = s.items.find(i => i.id === e.order.target);
        if (!item || e.inventory.length >= 6) { resetOrder(e, null); continue; }
        if (walk(s, e, item, 2, blocked)) { e.inventory.push(item.kind); s.items = s.items.filter(i => i.id !== item.id); milestone(s, e.owner, 'pickup'); resetOrder(e, null); }
        continue;
      }
      if (e.order?.action === 'move') {
        if (walk(s, e, e.order.point, 1.3, blocked)) resetOrder(e, null);
        continue;
      }
    }
    const grid = e.owner < 0 ? null : grids.get(e.owner);
    let target = e.order?.action === 'attack' ? s.entities.find(t => t.id === e.order.target && enemy(e, t) && (!grid || grid[cellIndex(t.x, t.z)])) : null;
    if (!target) {
      const range = e.owner < 0 ? 12 : Math.max(9, stats(s, e).range + 2);
      target = nearby(e, range + 4).filter(t => t !== e && enemy(e, t) && distance(t, e) < range + t.radius && (!grid || grid[cellIndex(t.x, t.z)])).sort((a, b) => distance(a, e) - distance(b, e))[0];
    }
    if (target) combat(s, e, target, blocked);
    else if (e.type === 'unit' && e.order?.action === 'attackMove') {
      if (walk(s, e, e.order.point, 1.5, blocked)) resetOrder(e, null);
    } else if (e.home && distance(e, e.home) > 1) walk(s, e, e.home, 1, blocked);
  }
  for (const p of s.projectiles) {
    p.ttl -= STEP;
    const target = s.entities.find(e => e.id === p.target && e.hp > 0);
    if (!target) { p.ttl = 0; continue; }
    p.targetPoint = { x: target.x, z: target.z };
    const d = distance(p, target), move = 27 * STEP;
    if (d <= move + target.radius) {
      hurt(s, target, p.damage, p.source); p.ttl = 0;
    } else { p.x += (target.x - p.x) / d * move; p.z += (target.z - p.z) / d * move; }
  }
  s.projectiles = s.projectiles.filter(p => p.ttl > 0);
  s.effects.forEach(e => { e.ttl -= STEP; }); s.effects = s.effects.filter(e => e.ttl > 0);
  const moving = s.entities.filter(e => e.type === 'unit' && alive(e)), neighbors = spatialIndex(moving, 3);
  for (const e of moving) for (const other of neighbors(e, 2)) {
    if (other.id <= e.id) continue;
    const d = distance(e, other), min = (e.radius + other.radius) * 0.8;
    if (d >= min || d < 0.001) continue;
    const push = Math.min(0.12, (min - d) / 2), dx = (e.x - other.x) / d * push, dz = (e.z - other.z) / d * push;
    for (const [unit, sign] of [[e, 1], [other, -1]]) {
      const x = unit.x + dx * sign, z = unit.z + dz * sign;
      if (land(x, z) && !blocked.has(cellIndex(x, z))) { unit.x = x; unit.z = z; }
    }
  }
  s.entities = s.entities.filter(e => e.hp > 0 && (e.type !== 'resource' || e.amount > 0));
  for (const player of s.players) {
    if (!player.eliminated && !s.entities.some(e => e.owner === player.id && e.type === 'building')) {
      player.eliminated = true;
      s.entities = s.entities.filter(e => e.owner !== player.id);
    }
  }
  const teams = new Set(s.players.filter(p => !p.eliminated).map(p => p.team));
  if (teams.size <= 1) s.winner = teams.size ? [...teams][0] : -1;
  if (s.tick % 4 === 0) updateVision(s);
}

function findSpawn(s, building, blocked) {
  for (let r = building.radius + 2; r < building.radius + 7; r += 2)
    for (let j = 0; j < 12; j++) {
      const point = { x: building.x + Math.cos(j * Math.PI / 6) * r, z: building.z + Math.sin(j * Math.PI / 6) * r };
      if (land(point.x, point.z) && !blocked.has(cellIndex(point.x, point.z)) && !s.entities.some(e => e.type === 'unit' && distance(e, point) < 1)) return point;
    }
  return null;
}
