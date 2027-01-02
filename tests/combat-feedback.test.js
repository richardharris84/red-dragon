import { describe, expect, it } from 'vitest';
import { classifyCombat, combatFeedbackDurations, healthBarPopScale, knockbackOffset } from '../client/combat-feedback.js';

describe('combat feedback', () => {
  it('classifies attacks, damage and healing from snapshot changes', () => {
    expect(classifyCombat(
      { hp: 100, attackTick: 10 },
      { hp: 72, attackTick: 12 },
      14,
    )).toEqual({ attack: true, damaged: true, healed: false });
    expect(classifyCombat({ hp: 72 }, { hp: 90 }, 20))
      .toEqual({ attack: false, damaged: false, healed: true });
  });

  it('disables hit-stop and knockback for reduced motion', () => {
    expect(combatFeedbackDurations(true)).toEqual({
      telegraph: 0.28, hitStop: 0, knockback: 0, healthPop: 0.14,
    });
    expect(combatFeedbackDurations(false).hitStop).toBeGreaterThan(0);
  });

  it('pops health bars briefly and returns to normal', () => {
    expect(healthBarPopScale(0.11, 0.22)).toBeGreaterThan(1);
    expect(healthBarPopScale(0.22, 0.22)).toBe(1);
  });

  it('pushes a damaged model away from the nearest enemy', () => {
    const entity = { id: 1, team: 0, x: 10, z: 10 };
    expect(knockbackOffset(entity, [
      { id: 2, team: 1, x: 8, z: 10 },
      { id: 3, team: 1, x: 12, z: 12 },
    ])).toEqual({ x: 0.28, z: 0 });
  });
});
