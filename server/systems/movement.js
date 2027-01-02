// Path following and unit separation.
import { STEP, CELL, UNITS, distance } from '../../shared/content.js';
import { findPath, spatialIndex } from '../navigation.js';
import { alive, stats, worldCell, worldLand } from './world.js';

export function walk(s, e, goal, stop, blocked) {
  if (distance(e, goal) <= stop) return true;
  e.pathAge -= STEP;
  const key = `${Math.floor(goal.x / CELL)},${Math.floor(goal.z / CELL)}`;
  if (e.pathAge <= 0 || e.pathGoal !== key) {
    e.path = findPath(e, goal, blocked, stop, s.map, true, s.tick);
    e.pathAge = 1 + (e.id % 5) * 0.07; e.pathGoal = key;
  }
  const next = e.path[0];
  if (!next) return false;
  const speed = e.kind === 'hero' ? stats(s, e).speed : UNITS[e.kind].speed;
  const d = distance(e, next), amount = speed * (e.slow > 0 ? 0.5 : 1) * STEP;
  if (d <= amount) { e.x = next.x; e.z = next.z; e.path.shift(); }
  else { e.x += (next.x - e.x) / d * amount; e.z += (next.z - e.z) / d * amount; }
  return false;
}

export function separateUnits(s, blocked, candidates) {
  const moving = s.entities.filter(e => e.type === 'unit' && alive(e)), neighbors = spatialIndex(moving, 3);
  for (const e of moving) for (const other of neighbors(e, 2, candidates)) {
    if (other.id <= e.id) continue;
    const d = distance(e, other), min = (e.radius + other.radius) * 0.8;
    if (d >= min || d < 0.001) continue;
    const push = Math.min(0.12, (min - d) / 2), dx = (e.x - other.x) / d * push, dz = (e.z - other.z) / d * push;
    for (let i = 0; i < 2; i++) {
      const unit = i === 0 ? e : other, sign = i === 0 ? 1 : -1;
      const x = unit.x + dx * sign, z = unit.z + dz * sign;
      if (worldLand(s, x, z) && !blocked.has(worldCell(s, x, z))) { unit.x = x; unit.z = z; }
    }
  }
}
