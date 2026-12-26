import { describe, expect, it } from 'vitest';
import { buildingFireLevel } from '../client/building-fire.js';
import { BUILDINGS } from '../shared/content.js';

describe('building fire damage', () => {
  const building = { type: 'building', kind: 'lodge', hp: 550, maxHp: 550, construction: 0 };

  it('increases with damage and disappears after healing or loss of vision', () => {
    expect(buildingFireLevel(building)).toBe(0);
    const slight = buildingFireLevel({ ...building, hp: 549 });
    const severe = buildingFireLevel({ ...building, hp: 110 });
    expect(slight).toBeGreaterThan(0);
    expect(severe).toBeGreaterThan(slight);
    expect(buildingFireLevel({ ...building, hp: 110, remembered: true })).toBe(0);
    expect(buildingFireLevel({ ...building, hp: 550 })).toBe(0);
  });

  it('distinguishes construction health from damage throughout construction', () => {
    for (const remaining of [BUILDINGS.lodge.time, BUILDINGS.lodge.time / 2, 0]) {
      const expected = building.maxHp * (1 - 0.9 * remaining / BUILDINGS.lodge.time);
      const site = { ...building, construction: remaining, hp: expected };
      expect(buildingFireLevel(site)).toBe(0);
      expect(buildingFireLevel({ ...site, hp: expected - 1 })).toBeGreaterThan(0);
    }
  });
});
