import { CELL, GRID, land } from '../shared/content.js';

export function blockedCells(state, ignore = 0) {
  const blocked = new Set();
  for (const e of state.entities) {
    if (e.id === ignore || e.hp <= 0 || !['building', 'resource'].includes(e.type)) continue;
    const r = e.type === 'building' ? e.radius + 0.4 : 0.8;
    for (let z = Math.floor((e.z - r) / CELL); z <= Math.floor((e.z + r) / CELL); z++)
      for (let x = Math.floor((e.x - r) / CELL); x <= Math.floor((e.x + r) / CELL); x++)
        if (x >= 0 && z >= 0 && x < GRID && z < GRID && Math.hypot(x * CELL + 1 - e.x, z * CELL + 1 - e.z) <= r + 0.6) blocked.add(z * GRID + x);
  }
  return blocked;
}

export function findPath(start, end, blocked, stop = 0) {
  const sx = Math.floor(start.x / CELL), sz = Math.floor(start.z / CELL);
  const ex = Math.floor(end.x / CELL), ez = Math.floor(end.z / CELL);
  const origin = sz * GRID + sx;
  const target = ez * GRID + ex;
  if (!land(end.x, end.z)) return [];
  const open = [origin], previous = new Map(), cost = new Map([[origin, 0]]);
  const score = new Map([[origin, Math.hypot(sx - ex, sz - ez)]]);
  const closed = new Set();
  let best = origin, bestDistance = Infinity;
  while (open.length && closed.size < GRID * GRID) {
    let at = 0;
    for (let i = 1; i < open.length; i++) if (score.get(open[i]) < score.get(open[at])) at = i;
    const current = open.splice(at, 1)[0];
    if (closed.has(current)) continue;
    closed.add(current);
    const x = current % GRID, z = Math.floor(current / GRID);
    const h = Math.hypot(x - ex, z - ez);
    if (h < bestDistance) { bestDistance = h; best = current; }
    if (current === target || Math.hypot(x * CELL + 1 - end.x, z * CELL + 1 - end.z) <= stop || (stop === 0 && blocked.has(target) && h < 1.5)) break;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nx = x + dx, nz = z + dz, next = nz * GRID + nx;
      if (nx < 0 || nz < 0 || nx >= GRID || nz >= GRID || closed.has(next) || blocked.has(next) ||
        !land(nx * CELL + 1, nz * CELL + 1)) continue;
      if (dx && dz && (blocked.has(z * GRID + nx) || blocked.has(nz * GRID + x))) continue;
      const value = cost.get(current) + Math.hypot(dx, dz);
      if (value >= (cost.get(next) ?? Infinity)) continue;
      previous.set(next, current); cost.set(next, value); score.set(next, value + Math.hypot(nx - ex, nz - ez));
      open.push(next);
    }
  }
  if (best === origin) {
    if (origin === target && !blocked.has(origin)) return [{ x: end.x, z: end.z }];
    return blocked.has(origin) ? [] : [{ x: sx * CELL + 1, z: sz * CELL + 1 }];
  }
  const path = [];
  for (let at = best; at !== origin; at = previous.get(at)) path.push({ x: at % GRID * CELL + 1, z: Math.floor(at / GRID) * CELL + 1 });
  return path.reverse();
}

export function spatialIndex(entities, size = 10) {
  const cells = new Map();
  for (const e of entities) {
    const key = `${Math.floor(e.x / size)},${Math.floor(e.z / size)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(e);
  }
  return (point, radius) => {
    const result = [];
    for (let z = Math.floor((point.z - radius) / size); z <= Math.floor((point.z + radius) / size); z++)
      for (let x = Math.floor((point.x - radius) / size); x <= Math.floor((point.x + radius) / size); x++)
        result.push(...(cells.get(`${x},${z}`) || []));
    return result;
  };
}
