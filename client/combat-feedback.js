export function classifyCombat(previous, current, tick) {
  if (!previous || !current) return { attack: false, damaged: false, healed: false };
  const attack = current.attackTick !== undefined &&
    current.attackTick !== previous.attackTick &&
    tick - current.attackTick <= 4;
  const damaged = current.hp < previous.hp;
  const healed = current.hp > previous.hp;
  return { attack, damaged, healed };
}

export function combatFeedbackDurations(reducedMotion) {
  return {
    telegraph: 0.28,
    hitStop: reducedMotion ? 0 : 0.055,
    knockback: reducedMotion ? 0 : 0.16,
    healthPop: reducedMotion ? 0.14 : 0.22,
  };
}

export function healthBarPopScale(elapsed, duration) {
  if (elapsed <= 0 || duration <= 0) return 1;
  const progress = Math.min(1, elapsed / duration);
  return 1 + Math.sin(progress * Math.PI) * 0.28;
}

export function knockbackOffset(entity, enemies, distance = 0.28) {
  let closest = null, closestDistance = Infinity;
  for (const enemy of enemies || []) {
    if (!enemy || enemy.id === entity?.id || enemy.team === entity?.team) continue;
    const dx = entity.x - enemy.x, dz = entity.z - enemy.z;
    const length = Math.hypot(dx, dz);
    if (length < closestDistance) {
      closest = { dx, dz, length };
      closestDistance = length;
    }
  }
  if (!closest || closest.length < 0.001) return { x: 0, z: 0 };
  return { x: closest.dx / closest.length * distance, z: closest.dz / closest.length * distance };
}
