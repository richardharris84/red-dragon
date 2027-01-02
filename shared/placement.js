import { BUILDINGS, UNITS, RESOURCE_RADII, CELL, GRID, TRADER, cellIndex, distance, land } from './content.js';
import { mapLand } from './islands.js';

const maxBlockerRadius = Math.max(...Object.values(BUILDINGS).map(building => building.radius),
  ...Object.values(UNITS).map(unit => unit.radius), ...Object.values(RESOURCE_RADII));

export function clearPlacement(kind, point, entities, map = null, traders = [TRADER], tick = null) {
  const radius = BUILDINGS[kind].radius;
  if (![[-radius, -radius], [-radius, radius], [radius, -radius], [radius, radius], [0, 0]]
    .every(([dx, dz]) => map ? mapLand(map, point.x + dx, point.z + dz, tick) : land(point.x + dx, point.z + dz))) return false;
  if (traders.some(trader => distance(point, trader) < radius + 4)) return false;
  return !entities.some(e => distance(e, point) < e.radius + radius + (e.type === 'unit' ? 0.25 : 1));
}

export function placementPreview(kind, point, view) {
  const width = view.map ? view.map.width / CELL : GRID;
  const height = view.map ? view.map.height / CELL : GRID;
  const x = Math.floor(point.x / CELL), z = Math.floor(point.z / CELL);
  if (x < 0 || z < 0 || x >= width || z >= height ||
      view.fog[view.map ? z * width + x : cellIndex(point.x, point.z)] !== 2 ||
      !clearPlacement(kind, point, view.entities.filter(e => !e.remembered), view.map, view.traders, view.tick)) return 'invalid';
  const reach = BUILDINGS[kind].radius + maxBlockerRadius + 1;
  for (let z = Math.max(0, Math.floor((point.z - reach) / CELL)); z <= Math.min(height - 1, Math.floor((point.z + reach) / CELL)); z++)
    for (let x = Math.max(0, Math.floor((point.x - reach) / CELL)); x <= Math.min(width - 1, Math.floor((point.x + reach) / CELL)); x++)
      if (view.fog[z * width + x] !== 2) return 'unknown';
  return 'valid';
}
