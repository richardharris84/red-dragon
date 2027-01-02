export const ISLAND_SCALE = 1.5;
export const MAX_WORLD_SIZE = 512;
const SPACING = 160;
const MARGIN = 72;
const BRIDGE_WIDTH = 8;
export const CAUSEWAY_OPEN_TICKS = 900;
export const CAUSEWAY_CLOSED_TICKS = 600;
export const CAUSEWAY_WARNING_TICKS = 200;
export const SHRINE_ACTIVE_TICKS = 1200;
export const SHRINE_PERIOD_TICKS = 3600;
export const SHRINE_REWARD = { gold: 300, lumber: 120 };

export function causewayPhase(tick) {
  const elapsed = Math.max(0, tick) % (CAUSEWAY_OPEN_TICKS + CAUSEWAY_CLOSED_TICKS);
  return { open: elapsed < CAUSEWAY_OPEN_TICKS,
    closing: elapsed >= CAUSEWAY_OPEN_TICKS - CAUSEWAY_WARNING_TICKS && elapsed < CAUSEWAY_OPEN_TICKS,
    elapsed };
}

export function shrinePhase(tick) {
  const elapsed = Math.max(0, tick) % SHRINE_PERIOD_TICKS;
  return { active: elapsed < SHRINE_ACTIVE_TICKS, elapsed };
}

function shuffle(values, state) {
  for (let i = values.length - 1; i > 0; i--) {
    state.seed = (Math.imul(state.seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(state.seed / 4294967296 * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

export function createIslandLayout(humanCount, seed) {
  if (!Number.isInteger(humanCount) || humanCount < 1 || humanCount > 8)
    throw new RangeError('Island layouts require between one and eight humans.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError('The island seed must be an unsigned 32-bit integer.');

  const positions = [];
  if (humanCount >= 5) {
    for (let z = -1; z <= 1; z++)
      for (let x = -1; x <= 1; x++) positions.push({ x: x * SPACING, z: z * SPACING, empty: x === 0 && z === 0 });
  } else if (humanCount === 2) {
    positions.push({ x: -SPACING / 2, z: 0, empty: false }, { x: SPACING / 2, z: 0, empty: false });
  } else if (humanCount === 4) {
    positions.push(
      { x: 0, z: 0, empty: false }, { x: SPACING, z: 0, empty: false },
      { x: SPACING, z: SPACING, empty: false }, { x: 0, z: SPACING, empty: false },
    );
  } else {
    const radius = humanCount === 1 ? 0 : SPACING / (2 * Math.sin(Math.PI / humanCount));
    for (let i = 0; i < humanCount; i++) {
      const angle = -Math.PI / 2 + i * Math.PI * 2 / humanCount;
      positions.push({ x: Math.cos(angle) * radius, z: Math.sin(angle) * radius, empty: false });
    }
  }

  const minX = Math.min(...positions.map(p => p.x)), minZ = Math.min(...positions.map(p => p.z));
  const state = { seed };
  const islands = positions.map((position, index) => {
    const x = Math.round((position.x - minX + MARGIN) / 2) * 2;
    const z = Math.round((position.z - minZ + MARGIN) / 2) * 2;
    const sites = position.empty ? [] : shuffle([0, 1, 2].map(i => {
      const angle = -Math.PI / 2 + i * Math.PI * 2 / 3;
      return { x: x + Math.cos(angle) * 34, z: z + Math.sin(angle) * 34 };
    }), state);
    return { id: index + 1, x, z, empty: position.empty, sites };
  });
  const bridges = [];
  const connect = (a, b) => bridges.push({ from: a.id, to: b.id, width: BRIDGE_WIDTH });
  if (humanCount >= 5) {
    for (let i = 0; i < islands.length; i++) {
      if (i % 3 < 2) connect(islands[i], islands[i + 1]);
      if (i < 6) connect(islands[i], islands[i + 3]);
    }
  } else {
    const occupied = islands.filter(island => !island.empty);
    for (let i = 1; i < occupied.length; i++) connect(occupied[i - 1], occupied[i]);
    if (occupied.length > 2) connect(occupied[occupied.length - 1], occupied[0]);
    const center = islands.find(island => island.empty);
    if (center) for (const island of occupied) connect(center, island);
  }
  const shrine = islands.find(island => island.empty) || {
    x: Math.round(islands.reduce((sum, island) => sum + island.x, 0) / islands.length),
    z: Math.round(islands.reduce((sum, island) => sum + island.z, 0) / islands.length),
  };
  return {
    width: Math.ceil((Math.max(...islands.map(island => island.x)) + MARGIN) / 2) * 2,
    height: Math.ceil((Math.max(...islands.map(island => island.z)) + MARGIN) / 2) * 2,
    islands, bridges, shrine: { x: shrine.x, z: shrine.z, radius: 10 },
  };
}

export function islandLand(island, x, z) {
  const dx = (x - island.x) / ISLAND_SCALE, dz = (z - island.z) / ISLAND_SCALE;
  if (dx * dx + dz * dz >= 45 * 45) return false;
  const angle = Math.atan2(dz, dx);
  return Math.hypot(dx, dz) < 43 + 2 * Math.sin(angle * 5);
}

export function mapLand(map, x, z, tick = null) {
  if (x < 0 || z < 0 || x >= map.width || z >= map.height) return false;
  if (map.kind === 'fantasy') return x >= 4 && z >= 4 && x < map.width - 4 && z < map.height - 4;
  if (map.islands.some(island => islandLand(island, x, z))) return true;
  return map.bridges.some((bridge, index) => {
    if (tick !== null && !causewayPhase(tick + index * 0).open) return false;
    const a = map.islands[bridge.from - 1], b = map.islands[bridge.to - 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(x - a.x - t * dx, z - a.z - t * dz) <= bridge.width / 2;
  });
}
