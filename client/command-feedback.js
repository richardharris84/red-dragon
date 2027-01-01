export function commandPoint(command, entities = [], items = []) {
  if (!command) return null;
  if (Number.isFinite(command.point?.x) && Number.isFinite(command.point?.z))
    return { x: command.point.x, z: command.point.z };
  if (Number.isInteger(command.target)) {
    const target = (command.action === 'pickup' ? items : entities).find(entity => entity.id === command.target);
    if (target) return { x: target.x, z: target.z };
  }
  return null;
}

export function feedbackLifetime(ok) {
  if (ok === true) return 0.35;
  if (ok === false) return 0.8;
  return 1;
}
