// Damage, rewards, target acquisition and projectiles.
import { STEP, BUILDINGS, UNITS, HERO_COMBOS, distance } from '../../shared/content.js';
import { walk } from './movement.js';
import { alive, enemy, playerStart, random, stats, worldCell } from './world.js';

export function hurt(s, target, amount, source) {
  if (target.hp <= 0) return;
  if (source.hp > 0 && enemy(source, target)) {
    source.threatTeam = target.team;
    source.threatTick = s.tick;
  }
  const armor = stats(s, target).armor || 0;
  const attacker = source.owner >= 0 ? s.players[source.owner] : null;
  const difficultyScale = attacker?.controller === 'ai' && attacker.difficulty === 'easy' ? 0.5 : 1;
  target.hp -= Math.max(1, amount * difficultyScale * 100 / (100 + armor * 10));
  if (target.kind === 'hero' && source?.moltenTauntOwnerId === target.id &&
      source.moltenTauntUntilTick > s.tick) {
    hurt(s, source, HERO_COMBOS.moltenRetaliation.damage, target);
  }
  if (target.hp > 0) return;
  if (target.kind === 'hero') {
    for (const kind of target.inventory) s.items.push({ id: s.nextId++, kind, x: target.x + random(s) * 2 - 1, z: target.z + random(s) * 2 - 1 });
    target.inventory = [];
    s.players[target.owner].heroDead = structuredClone(target);
  }
  if (source.owner < 0) return;
  const player = s.players[source.owner];
  if (target.owner < 0) {
    const reward = target.camp !== undefined ?
      (source.type !== 'unit' || s.entities.some(e => e.id !== target.id && e.camp === target.camp && alive(e)) ? 0 : 200) :
      UNITS[target.kind]?.reward || 0;
    player.gold += reward;
    if (target.kind === 'dragon' || target.kind === 'elder') player.lumber += Math.floor(reward * 0.4);
    else if (target.camp === undefined && random(s) < 0.45) s.items.push({ id: s.nextId++, kind: random(s) < 0.5 ? 'salve' : 'draught', x: target.x, z: target.z });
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

function attack(s, e, target, blocked) {
  const def = stats(s, e), range = def.range + target.radius;
  if (distance(e, target) > range) {
    if (e.type === 'unit') walk(s, e, target, range * 0.9, blocked);
    return;
  }
  e.threatTeam = target.team;
  e.threatTick = s.tick;
  if (e.cooldown > 0) return;
  e.cooldown = def.cooldown;
  e.attackTick = s.tick;
  let amount = def.damage;
  if (e.kind === 'ram' && target.type === 'building') amount *= 3;
  if (def.range > 4) {
    s.projectiles.push({ id: s.nextId++, source: { id: e.id, owner: e.owner, team: e.team, type: e.type }, kind: e.kind, target: target.id, x: e.x, z: e.z, targetPoint: { x: target.x, z: target.z }, damage: amount, color: e.owner < 0 ? 'red' : 'gold', ttl: 3 });
  } else hurt(s, target, amount, e);
}

// The ordered target if it can be seen, otherwise the closest enemy in range, with attackers of this unit's team first.
function chooseTarget(s, e, { byId, nearby, candidates, grids }) {
  const grid = e.owner < 0 ? null : grids.get(e.owner);
  if (e.order?.action === 'attack') {
    const ordered = byId.get(e.order.target);
    if (ordered && enemy(e, ordered) && (!grid || grid[worldCell(s, ordered.x, ordered.z)])) return ordered;
  }
  const range = e.owner < 0 ? 12 : Math.max(9,
    (e.kind === 'hero' ? stats(s, e).range : (e.type === 'building' ? BUILDINGS[e.kind] : UNITS[e.kind]).range) + 2);
  let target = null, closest = Infinity, defending = false;
  for (const candidate of nearby(e, range + 4, candidates)) {
    if (candidate === e || !enemy(e, candidate)) continue;
    const d = distance(candidate, e);
    const threat = e.type === 'unit' && e.owner >= 0 && e.kind !== 'worker' &&
      (!e.order || e.order.action === 'attackMove') &&
      candidate.threatTeam === e.team && candidate.threatTick >= s.tick - 1;
    if (d < range + candidate.radius && (!defending && threat || threat === defending && d < closest) &&
        (!grid || grid[worldCell(s, candidate.x, candidate.z)])) {
      target = candidate;
      closest = d;
      defending = threat;
    }
  }
  return target;
}

// Returns whether a target was engaged. Computer reserves do not chase far from their base.
export function engage(s, e, tick) {
  const target = chooseTarget(s, e, tick);
  if (!target || (e.baseReserve && distance(target, playerStart(s, e.owner)) >= 22)) return false;
  if (e.type === 'unit') e.inCombat = true;
  attack(s, e, target, tick.blocked);
  return true;
}

export function updateProjectiles(s, byId) {
  for (const p of s.projectiles) {
    p.ttl -= STEP;
    const target = byId.get(p.target);
    if (!(target?.hp > 0)) { p.ttl = 0; continue; }
    p.targetPoint = { x: target.x, z: target.z };
    const d = distance(p, target), move = 27 * STEP;
    if (d <= move + target.radius) {
      const source = p.source.id && byId.get(p.source.id);
      hurt(s, target, p.damage, source && alive(source) ? source : p.source); p.ttl = 0;
    } else { p.x += (target.x - p.x) / d * move; p.z += (target.z - p.z) / d * move; }
  }
  s.projectiles = s.projectiles.filter(p => p.ttl > 0);
}
