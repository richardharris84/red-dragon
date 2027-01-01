// Production queues, construction and resource gathering.
import { STEP, BUILDINGS, distance } from '../../shared/content.js';
import { findPath } from '../navigation.js';
import { walk } from './movement.js';
import { alive, milestone, milestoneAmount, resetOrder, spawnUnit, stats, worldCell, worldLand } from './world.js';

function findSpawn(s, building, blocked) {
  for (let r = building.radius + 2; r < building.radius + 7; r += 2)
    for (let j = 0; j < 12; j++) {
      const point = { x: building.x + Math.cos(j * Math.PI / 6) * r, z: building.z + Math.sin(j * Math.PI / 6) * r };
      if (worldLand(s, point.x, point.z) && !blocked.has(worldCell(s, point.x, point.z)) && !s.entities.some(e => e.type === 'unit' && distance(e, point) < 1)) return point;
    }
  return null;
}

// Returns false while a finished unit is still waiting for room to appear.
export function produce(s, building, blocked) {
  const q = building.queue[0];
  if (!q) return true;
  q.remaining -= STEP;
  if (q.remaining > 0) return true;
  building.queue.shift();
  const owner = building.owner;
  if (q.kind === 'upgrade') { s.players[owner].upgrade++; milestone(s, owner, 'upgrade'); return true; }
  const point = findSpawn(s, building, blocked);
  if (!point) { building.queue.unshift({ ...q, remaining: STEP }); return false; }
  const revived = q.kind === 'hero' ? s.players[owner].heroDead : null;
  const unit = spawnUnit(s, owner, q.kind, point, revived ? { level: revived.level, xp: revived.xp, points: revived.points, skills: [...revived.skills], cds: [0, 0, 0, 0] } : {});
  unit.hp = stats(s, unit).hp;
  if (building.rally) resetOrder(unit, { action: 'move', point: { ...building.rally } });
  milestone(s, owner, 'train');
  if (q.kind === 'worker') milestone(s, owner, 'walkthroughPeasant');
  else if (['guard', 'ranger', 'ram', 'mender'].includes(q.kind)) milestone(s, owner, 'walkthroughArmy');
  if (q.kind === 'hero') s.players[owner].heroDead = null;
  return true;
}

export function construct(s, e, b, blocked) {
  if (!(b?.hp > 0) || !b.construction) { resetOrder(e, null); return; }
  if (!walk(s, e, b, b.radius + 3.5, blocked)) return;
  const progress = Math.min(STEP, b.construction);
  b.construction = Math.max(0, b.construction - progress);
  b.hp = Math.min(BUILDINGS[b.kind].hp, b.hp + progress / BUILDINGS[b.kind].time * BUILDINGS[b.kind].hp * 0.9);
  if (!b.construction) {
    milestone(s, e.owner, 'build');
    if (b.kind === 'barracks') milestone(s, e.owner, 'walkthroughArmory');
    if (b.kind === 'lodge') milestone(s, e.owner, 'walkthroughHouse');
  }
}

export function gather(s, e, target, blocked) {
  if (!target || target.amount <= 0) {
    if (!e.carry) {
      if (e.order.resource === 'lumber') {
        const trees = s.entities.filter(t => t.type === 'resource' && t.kind === 'lumber' && t.amount > 0 &&
          s.explored[e.owner][worldCell(s, t.x, t.z)]).sort((a, b) => distance(a, e) - distance(b, e));
        const next = trees.find(tree => {
          const stop = tree.radius + 3.5;
          if (distance(e, tree) <= stop) return true;
          const path = findPath(e, tree, blocked, stop, s.map);
          return path.length && distance(path[path.length - 1], tree) <= stop;
        });
        if (next) { resetOrder(e, { action: 'gather', target: next.id, resource: 'lumber' }); return; }
      }
      resetOrder(e, null); return;
    }
  }
  if (e.carry && (e.carry.amount >= 20 || !target || target.amount <= 0)) {
    const keeps = s.entities.filter(b => b.owner === e.owner && b.kind === 'keep' && !b.construction && alive(b));
    keeps.sort((a, b) => distance(a, e) - distance(b, e));
    const keep = keeps[0];
    if (!keep) return;
    if (walk(s, e, keep, keep.radius + 3.5, blocked)) {
      s.players[e.owner][e.carry.kind] += e.carry.amount;
      milestoneAmount(s, e.owner, e.carry.kind === 'gold' ? 'walkthroughGold' : 'walkthroughLumber', e.carry.amount);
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
