// The fixed-step update; setup and rules live in separate modules.
import { STEP, distance } from '../shared/content.js';
import { blockedCells, spatialIndex } from './navigation.js';
import { aiTurn } from './systems/ai.js';
import { engage, updateProjectiles } from './systems/combat.js';
import { construct, gather, produce } from './systems/economy.js';
import { separateUnits, walk } from './systems/movement.js';
import { updateVision, visionGrid } from './systems/vision.js';
import { alive, indexEntities, milestone, resetOrder, stats } from './systems/world.js';
import { shrinePhase, SHRINE_ACTIVE_TICKS, SHRINE_REWARD } from '../shared/islands.js';

export { createGame } from './match-setup.js';
export { applyCommand, placement } from './systems/commands.js';
export { snapshot, updateVision } from './systems/vision.js';
export { spawnBuilding, spawnUnit, stats, supply } from './systems/world.js';

function updateShrine(s) {
  if (!s.shrine) return;
  const phase = shrinePhase(s.tick);
  if (phase.elapsed === 0) s.shrine.controllerTeam = null;
  s.shrine.active = phase.active;
  if (!phase.active) {
    if (phase.elapsed === SHRINE_ACTIVE_TICKS && s.shrine.controllerTeam !== null) {
      for (const player of s.players) if (!player.eliminated && player.team === s.shrine.controllerTeam) {
        player.gold += SHRINE_REWARD.gold;
        player.lumber += SHRINE_REWARD.lumber;
      }
    }
    return;
  }
  const counts = new Map();
  for (const entity of s.entities) {
    if (entity.type !== 'unit' || entity.team < 0 || !alive(entity) || distance(entity, s.shrine) > s.shrine.radius) continue;
    counts.set(entity.team, (counts.get(entity.team) || 0) + 1);
  }
  let controllerTeam = null, highest = 0, tied = false;
  for (const [team, count] of counts) {
    if (count > highest) { controllerTeam = team; highest = count; tied = false; }
    else if (count === highest) tied = true;
  }
  s.shrine.controllerTeam = tied ? null : controllerTeam;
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
  updateShrine(s);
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
