import { describe, expect, it, vi } from 'vitest';
import { CELL } from '../shared/content.js';
import { createIslandLayout, islandLand, mapLand, MAX_WORLD_SIZE, causewayPhase, shrinePhase } from '../shared/islands.js';
import { clearPlacement } from '../shared/placement.js';
import { blockedCells, findPath, spatialIndex } from '../server/navigation.js';

describe('spatial queries', () => {
  it('reuses caller storage while preserving cell and insertion order', () => {
    const entities = [
      { id: 1, x: 1, z: 1 }, { id: 2, x: -1, z: 1 },
      { id: 3, x: 2, z: 1 }, { id: 4, x: 11, z: 1 },
    ];
    const query = spatialIndex(entities, 10), result = [{ id: 99 }];
    expect(query({ x: 0, z: 0 }, 2, result)).toBe(result);
    expect(result.map(entity => entity.id)).toEqual([2, 1, 3]);
    expect(query({ x: 11, z: 1 }, 0, result)).toBe(result);
    expect(result.map(entity => entity.id)).toEqual([4]);
    expect(query({ x: 50, z: 50 }, 0, result)).toEqual([]);
    const first = query({ x: 1, z: 1 }, 0);
    const second = query({ x: 11, z: 1 }, 0);
    expect(first.map(entity => entity.id)).toEqual([1, 3]);
    expect(second.map(entity => entity.id)).toEqual([4]);
  });
});

describe('island layouts', () => {
  it('times causeways and shrine events with opening warnings', () => {
    expect(causewayPhase(0)).toMatchObject({ open: true, closing: false });
    expect(causewayPhase(800)).toMatchObject({ open: true, closing: true });
    expect(causewayPhase(900)).toMatchObject({ open: false, closing: false });
    expect(causewayPhase(1499)).toMatchObject({ open: false, closing: false });
    expect(causewayPhase(1500)).toMatchObject({ open: true, closing: false });
    expect(shrinePhase(0).active).toBe(true);
    expect(shrinePhase(1199).active).toBe(true);
    expect(shrinePhase(1200).active).toBe(false);
    expect(shrinePhase(3600).active).toBe(true);
    const map = createIslandLayout(2, 1), bridge = map.bridges[0], a = map.islands[bridge.from - 1], b = map.islands[bridge.to - 1];
    const middle = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    expect(mapLand(map, middle.x, middle.z, 0)).toBe(true);
    expect(mapLand(map, middle.x, middle.z, 900)).toBe(false);
    expect(clearPlacement('tower', middle, [], map, [], 0)).toBe(true);
    expect(clearPlacement('tower', middle, [], map, [], 900)).toBe(false);
  });
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('connects %i human islands with balanced land sites', count => {
    const map = createIslandLayout(count, 12345);
    expect(map.width).toBeLessThanOrEqual(MAX_WORLD_SIZE);
    expect(map.height).toBeLessThanOrEqual(MAX_WORLD_SIZE);
    const occupied = map.islands.filter(island => !island.empty);
    expect(occupied).toHaveLength(count >= 5 ? 8 : count);
    expect(map.islands).toHaveLength(count >= 5 ? 9 : count);
    if (count >= 5) expect(map.islands[4]).toMatchObject({ id: 5, empty: true, sites: [] });
    for (const island of occupied) {
      expect(island.sites).toHaveLength(3);
      for (const site of island.sites) expect(islandLand(island, site.x, site.z)).toBe(true);
      for (let i = 0; i < island.sites.length; i++)
        for (let j = i + 1; j < island.sites.length; j++)
          expect(Math.hypot(island.sites[i].x - island.sites[j].x, island.sites[i].z - island.sites[j].z)).toBeGreaterThan(50);
    }
    const reachable = new Set([map.islands[0].id]);
    for (let i = 0; i < map.islands.length; i++)
      for (const { from, to } of map.bridges) {
        if (reachable.has(from)) reachable.add(to);
        if (reachable.has(to)) reachable.add(from);
      }
    expect(reachable.size).toBe(map.islands.length);
    for (const { from, to } of map.bridges) {
      const a = map.islands[from - 1], b = map.islands[to - 1];
      expect(mapLand(map, (a.x + b.x) / 2, (a.z + b.z) / 2)).toBe(true);
    }
  });
  it.each([5, 6, 7, 8])('uses a 3x3 grid with an empty center for %i humans', count => {
    const map = createIslandLayout(count, 1);
    expect(new Set(map.islands.map(island => island.x)).size).toBe(3);
    expect(new Set(map.islands.map(island => island.z)).size).toBe(3);
    expect(map.islands[4].x).toBe(map.islands[1].x);
    expect(map.islands[4].z).toBe(map.islands[3].z);
  });
  it('places two islands side by side and joins them with a bridge', () => {
    const map = createIslandLayout(2, 1), [left, right] = map.islands;
    expect(left.z).toBe(right.z);
    expect(left.x).toBeLessThan(right.x);
    expect(map.bridges.map(({ from, to }) => [from, to])).toEqual([[1, 2]]);
  });
  it('places three islands in a triangle with bridges around its edges', () => {
    const map = createIslandLayout(3, 1), [top, right, left] = map.islands;
    expect(top.z).toBeLessThan(right.z);
    expect(right.z).toBe(left.z);
    expect(left.x).toBeLessThan(top.x);
    expect(top.x).toBeLessThan(right.x);
    expect(map.bridges.map(({ from, to }) => [from, to])).toEqual([[1, 2], [2, 3], [3, 1]]);
  });
  it('places four islands in a 2x2 grid with walkable edge bridges', () => {
    const map = createIslandLayout(4, 1), [topLeft, topRight, bottomRight, bottomLeft] = map.islands;
    expect(topLeft.z).toBe(topRight.z);
    expect(bottomLeft.z).toBe(bottomRight.z);
    expect(topLeft.x).toBe(bottomLeft.x);
    expect(topRight.x).toBe(bottomRight.x);
    expect(topLeft.x).toBeLessThan(topRight.x);
    expect(topLeft.z).toBeLessThan(bottomLeft.z);
    expect(map.bridges.map(({ from, to }) => [from, to])).toEqual([[1, 2], [2, 3], [3, 4], [4, 1]]);
    for (const { from, to } of map.bridges) {
      const start = map.islands[from - 1], end = map.islands[to - 1];
      const path = findPath(start, end, new Set(), 2, map);
      expect(path.length).toBeGreaterThan(0);
      expect(Math.hypot(path.at(-1).x - end.x, path.at(-1).z - end.z)).toBeLessThanOrEqual(2);
      expect(path.every(point => mapLand(map, point.x, point.z))).toBe(true);
    }
  });
  it('finds a land-only route across a bridge using map-specific dimensions', () => {
    const map = createIslandLayout(2, 1);
    const [start, end] = map.islands;
    const blocked = blockedCells({ map, entities: [] });
    const path = findPath(start, end, blocked, 2, map);
    expect(path.length).toBeGreaterThan(0);
    expect(Math.hypot(path.at(-1).x - end.x, path.at(-1).z - end.z)).toBeLessThanOrEqual(2);
    expect(path.every(point => mapLand(map, point.x, point.z))).toBe(true);
  });
  it('routes around a blocked corner before moving diagonally', () => {
    const map = createIslandLayout(1, 1), island = map.islands[0], width = map.width / CELL;
    const start = { x: Math.floor(island.x / CELL) * CELL + 1, z: Math.floor(island.z / CELL) * CELL + 1 };
    const end = { x: start.x + 4, z: start.z + 4 };
    const blocked = new Set([Math.floor(start.z / CELL) * width + Math.floor(start.x / CELL) + 1]);
    expect(findPath(start, end, blocked, 0, map)).toEqual([
      { x: start.x, z: start.z + 2 },
      { x: start.x + 2, z: start.z + 2 },
      end,
    ]);
  });
  it('routes across multiple bridges without gaps', () => {
    const map = createIslandLayout(8, 1), start = map.islands[0], end = map.islands[8];
    const path = findPath(start, end, new Set(), 2, map);
    expect(Math.hypot(path.at(-1).x - end.x, path.at(-1).z - end.z)).toBeLessThanOrEqual(2);
    let previous = start;
    for (const [index, point] of path.entries()) {
      expect(mapLand(map, point.x, point.z)).toBe(true);
      expect(Math.abs(point.x - previous.x)).toBeLessThanOrEqual(index ? 2 : 3);
      expect(Math.abs(point.z - previous.z)).toBeLessThanOrEqual(index ? 2 : 3);
      previous = point;
    }
  });
  it('finds the closest fallback for a blocked building without exploring the whole map', () => {
    const map = createIslandLayout(8, 42), island = map.islands.find(item => !item.empty);
    const [start, end] = island.sites;
    const blocked = blockedCells({ map, entities: [{ id: 1, type: 'building', hp: 100, radius: 6, ...end }] });
    const lookup = vi.spyOn(blocked, 'has');
    const path = findPath(start, end, blocked, 1.5, map);
    expect(path.at(-1)).toEqual({ x: 49, z: 85 });
    expect(lookup.mock.calls.length).toBeLessThan(5000);
  });
  it('still finds the closest reachable fallback when the nearest open cell is inaccessible', () => {
    const map = createIslandLayout(1, 1), island = map.islands[0], width = map.width / CELL;
    const start = { x: island.x - 25, z: island.z }, end = { x: island.x + 25, z: island.z };
    const blocked = new Set(Array.from({ length: map.height / CELL }, (_, z) => z * width + Math.floor(island.x / CELL)));
    blocked.add(Math.floor(end.z / CELL) * width + Math.floor(end.x / CELL));
    const path = findPath(start, end, blocked, 1.5, map);
    expect(path.at(-1)).toEqual({ x: 71, z: 73 });
    expect(path.every(point => point.x < island.x)).toBe(true);
  });
  it('scales the original island dimensions by 1.5 and uses deterministic seeded sites', () => {
    const map = createIslandLayout(1, 123);
    const island = map.islands[0];
    expect(islandLand(island, island.x + 64.49, island.z)).toBe(true);
    expect(islandLand(island, island.x + 64.51, island.z)).toBe(false);
    expect(map).toEqual(createIslandLayout(1, 123));
    expect(new Set(Array.from({ length: 20 }, (_, i) =>
      JSON.stringify(createIslandLayout(1, i * 9876543).islands[0].sites))).size).toBeGreaterThan(1);
  });
  it('rejects invalid counts and seeds', () => {
    expect(() => createIslandLayout(0, 1)).toThrow(RangeError);
    expect(() => createIslandLayout(9, 1)).toThrow(RangeError);
    expect(() => createIslandLayout(1, -1)).toThrow(RangeError);
  });
});
