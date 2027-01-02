import { CELL, GRID, land } from '../shared/content.js';
import { causewayPhase, islandLand, mapLand } from '../shared/islands.js';

// Match terrain is immutable; dynamic obstacles are tracked separately.
const terrainByMap = new WeakMap();
const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

// A* working memory is reused between searches. A cell's entry is current only when its stamp matches the search.
let scratch = { size: 0 };
function searchBuffers(size) {
  if (scratch.size < size) {
    // Each closed cell can push at most one heap entry per neighbor.
    const entries = size * neighbors.length + 1;
    scratch = {
      size, search: 0, seen: new Uint32Array(size), closed: new Uint32Array(size), cost: new Float64Array(size),
      previous: new Int32Array(size), heapIndex: new Int32Array(entries), heapScore: new Float64Array(entries),
    };
  }
  scratch.search++;
  return scratch;
}

export function blockedCells(state, ignore = 0) {
  const blocked = new Set();
  const width = state.map ? state.map.width / CELL : GRID;
  const height = state.map ? state.map.height / CELL : GRID;
  for (const e of state.entities) {
    if (e.id === ignore || e.hp <= 0 || !['building', 'resource'].includes(e.type)) continue;
    const r = e.type === 'building' ? e.radius + 0.4 : 0.8;
    for (let z = Math.floor((e.z - r) / CELL); z <= Math.floor((e.z + r) / CELL); z++)
      for (let x = Math.floor((e.x - r) / CELL); x <= Math.floor((e.x + r) / CELL); x++)
        if (x >= 0 && z >= 0 && x < width && z < height && Math.hypot(x * CELL + 1 - e.x, z * CELL + 1 - e.z) <= r + 0.6) blocked.add(z * width + x);
  }
  return blocked;
}

export function findPath(start, end, blocked, stop = 0, map = null, useBridges = true, tick = null) {
  if (map && map.kind !== 'fantasy' && useBridges) {
    const first = map.islands.find(island => islandLand(island, start.x, start.z));
    const last = map.islands.find(island => islandLand(island, end.x, end.z));
    if (first && last && first !== last) {
      const queue = [first.id], previousIsland = new Map([[first.id, null]]);
      for (let i = 0; i < queue.length && !previousIsland.has(last.id); i++) {
        const id = queue[i];
        for (const bridge of map.bridges) {
          if (tick !== null && !causewayPhase(tick).open) continue;
          const next = bridge.from === id ? bridge.to : bridge.to === id ? bridge.from : null;
          if (next === null || previousIsland.has(next)) continue;
          previousIsland.set(next, { id, bridge }); queue.push(next);
        }
      }
      if (previousIsland.has(last.id)) {
        const bridges = [];
        for (let id = last.id; id !== first.id;) {
          const step = previousIsland.get(id);
          bridges.push(step.bridge); id = step.id;
        }
        bridges.reverse();
        const waypoints = bridges.map(bridge => {
          const a = map.islands[bridge.from - 1], b = map.islands[bridge.to - 1];
          return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
        });
        waypoints.push(end);
        const route = [];
        let current = start, complete = true;
        for (let i = 0; i < waypoints.length; i++) {
          const goal = waypoints[i], distance = i === waypoints.length - 1 ? stop : 1.5;
          if (Math.hypot(current.x - goal.x, current.z - goal.z) <= distance) continue;
          const segment = findPath(current, goal, blocked, distance, map, false, tick);
          const reached = segment.at(-1);
          if (!reached || Math.hypot(reached.x - goal.x, reached.z - goal.z) > distance) { complete = false; break; }
          route.push(...segment); current = reached;
        }
        if (complete) return route;
      }
    }
  }
  const width = map ? map.width / CELL : GRID, height = map ? map.height / CELL : GRID;
  const walkable = (x, z) => map ? mapLand(map, x, z, tick) : land(x, z);
  let terrain = tick === null && map ? terrainByMap.get(map) : null;
  if (map && tick === null && !terrain) {
    terrain = new Uint8Array(width * height);
    terrainByMap.set(map, terrain);
  }
  const walkableCell = (x, z) => {
    if (!terrain) return walkable(x * CELL + 1, z * CELL + 1);
    const index = z * width + x;
    if (!terrain[index]) terrain[index] = walkable(x * CELL + 1, z * CELL + 1) ? 2 : 1;
    return terrain[index] === 2;
  };
  const sx = Math.floor(start.x / CELL), sz = Math.floor(start.z / CELL);
  const ex = Math.floor(end.x / CELL), ez = Math.floor(end.z / CELL);
  const origin = sz * width + sx;
  const target = ez * width + ex;
  if (!walkable(end.x, end.z)) return [];
  let closestPossible = null;
  if (blocked.has(target)) {
    let nearest = (sx - ex) ** 2 + (sz - ez) ** 2;
    for (let radius = 0; radius <= 8; radius++) {
      for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
        const x = ex + dx, z = ez + dz;
        if (x < 0 || z < 0 || x >= width || z >= height || blocked.has(z * width + x) || !walkableCell(x, z)) continue;
        nearest = Math.min(nearest, dx * dx + dz * dz);
      }
      if ((radius + 1) ** 2 > nearest) { closestPossible = nearest; break; }
    }
  }
  const { search, seen, closed, cost, previous, heapIndex, heapScore } = searchBuffers(width * height);
  let open = 0;
  const enqueue = (index, score) => {
    let at = open++;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (heapScore[parent] <= score) break;
      heapIndex[at] = heapIndex[parent]; heapScore[at] = heapScore[parent]; at = parent;
    }
    heapIndex[at] = index; heapScore[at] = score;
  };
  const dequeue = () => {
    const first = heapIndex[0];
    const lastIndex = heapIndex[--open], lastScore = heapScore[open];
    if (open) {
      let at = 0;
      while (at * 2 + 1 < open) {
        let child = at * 2 + 1;
        if (child + 1 < open && heapScore[child + 1] < heapScore[child]) child++;
        if (heapScore[child] >= lastScore) break;
        heapIndex[at] = heapIndex[child]; heapScore[at] = heapScore[child]; at = child;
      }
      heapIndex[at] = lastIndex; heapScore[at] = lastScore;
    }
    return first;
  };
  seen[origin] = search; cost[origin] = 0;
  enqueue(origin, Math.hypot(sx - ex, sz - ez));
  let best = origin, bestDistance = Infinity, closedCount = 0;
  while (open && closedCount < width * height) {
    const current = dequeue();
    if (closed[current] === search) continue;
    closed[current] = search; closedCount++;
    const x = current % width, z = Math.floor(current / width);
    const h = Math.hypot(x - ex, z - ez);
    if (h < bestDistance) { bestDistance = h; best = current; }
    if (current === target || Math.hypot(x * CELL + 1 - end.x, z * CELL + 1 - end.z) <= stop || (stop === 0 && blocked.has(target) && h < 1.5)) break;
    // No traversable cell can be closer, so an exhaustive search cannot improve the fallback.
    if (closestPossible !== null && (x - ex) ** 2 + (z - ez) ** 2 === closestPossible) break;
    for (const [dx, dz] of neighbors) {
      const nx = x + dx, nz = z + dz, next = nz * width + nx;
      if (nx < 0 || nz < 0 || nx >= width || nz >= height || closed[next] === search || blocked.has(next) ||
        !walkableCell(nx, nz)) continue;
      if (dx && dz && (blocked.has(z * width + nx) || blocked.has(nz * width + x) ||
          (map && (!walkableCell(nx, z) || !walkableCell(x, nz))))) continue;
      const value = cost[current] + (dx && dz ? Math.SQRT2 : 1);
      if (seen[next] === search && value >= cost[next]) continue;
      seen[next] = search; previous[next] = current; cost[next] = value;
      enqueue(next, value + Math.hypot(nx - ex, nz - ez));
    }
  }
  if (best === origin) {
    if (origin === target && !blocked.has(origin)) return [{ x: end.x, z: end.z }];
    return blocked.has(origin) ? [] : [{ x: sx * CELL + 1, z: sz * CELL + 1 }];
  }
  const path = [];
  for (let at = best; at !== origin; at = previous[at]) path.push({ x: at % width * CELL + 1, z: Math.floor(at / width) * CELL + 1 });
  return path.reverse();
}

// A numeric key avoids building a string for every cell visited by a query.
const cellKey = (x, z) => z * 65536 + x;

// Queries clear a supplied result buffer before filling it.
export function spatialIndex(entities, size = 10) {
  const cells = new Map();
  for (const e of entities) {
    const key = cellKey(Math.floor(e.x / size), Math.floor(e.z / size));
    const cell = cells.get(key);
    if (cell) cell.push(e); else cells.set(key, [e]);
  }
  return (point, radius, result = []) => {
    result.length = 0;
    for (let z = Math.floor((point.z - radius) / size); z <= Math.floor((point.z + radius) / size); z++)
      for (let x = Math.floor((point.x - radius) / size); x <= Math.floor((point.x + radius) / size); x++) {
        const cell = cells.get(cellKey(x, z));
        if (cell) for (const entity of cell) result.push(entity);
      }
    return result;
  };
}
