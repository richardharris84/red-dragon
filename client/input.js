export function edgePan(event, width, height) {
  if (event.pointerType !== 'mouse' || event.buttons || event.clientX < 0 || event.clientY < 0 || event.clientX >= width || event.clientY >= height)
    return { x: 0, z: 0 };
  const zone = Math.min(64, width * 0.12, height * 0.12);
  const ease = distance => {
    const t = Math.max(0, 1 - distance / zone);
    return t * t * (3 - 2 * t);
  };
  const axis = (position, size) => position < zone ? -ease(position) :
    position >= size - zone ? ease(size - position) : 0;
  const x = axis(event.clientX, width), z = axis(event.clientY, height);
  const length = Math.max(1, Math.hypot(x, z));
  return { x: x / length, z: z / length };
}

export function edgePanDistance(zoom, elapsed) {
  return zoom * Math.min(0.1, Math.max(0, elapsed)) * 0.65 * 1.6;
}

export function attackMoveOrder(ids, point, target, team) {
  if (target && !target.remembered && ['unit', 'building'].includes(target.type) && target.team !== team)
    return { action: 'attack', ids, target: target.id };
  return { action: 'attackMove', ids, point };
}

// The order for a right-click or Command-tap: a command to send, a notice to show, or null.
export function contextOrder(units, target, point, player, team) {
  if (!units.length) return null;
  const workers = () => units.filter(e => e.kind === 'worker').map(e => e.id);
  const workerOrder = (action, notice) => {
    const ids = workers();
    return ids.length ? { command: { action, ids, target: target.id } } : { notice };
  };
  if (target?.type === 'resource') return workerOrder('gather', 'Select workers to gather.');
  if (target && !target.type) {
    const hero = units.find(e => e.kind === 'hero');
    return hero ? { command: { action: 'pickup', ids: [hero.id], target: target.id } } : null;
  }
  if (target?.owner === player && target.type === 'building' && target.construction)
    return workerOrder('construct', 'Select a worker to resume construction.');
  const ids = units.map(e => e.id);
  if (target && target.team !== team) return { command: { action: 'attack', ids, target: target.id } };
  return { command: { action: 'move', ids, point } };
}

// The command completed by tapping while a targeting mode is armed, if any.
export function targetedOrder(mode, units, point, target, team) {
  const ids = units.map(e => e.id);
  if (mode.action === 'cast') return { action: 'cast', hero: mode.hero, skill: mode.skill, point };
  if (mode.action === 'rally') return { action: 'rally', building: mode.building, point };
  if (mode.action === 'move' && ids.length) return { action: 'move', ids, point };
  if (mode.action === 'attackMove' && ids.length) return attackMoveOrder(ids, point, target, team);
  return null;
}

// Maps a key press to one intent. `hero` is true when the player's own hero leads the selection.
export function keyIntent({ key: raw, ctrlKey }, { hero, hasUnits, hasSelection }) {
  const key = raw.toLowerCase();
  if (raw === 'Escape') return { type: 'cancel' };
  if (key === ' ' || key === 'space') return { type: 'hero' };
  if (/^[1-9]$/.test(key)) return { type: 'group', key, assign: ctrlKey };
  const skill = ['q', 'w', 'e', 'r'].indexOf(key);
  if (hero && skill >= 0) return { type: 'ability', skill };
  if (hasUnits && key === 'a') return { type: 'action', action: 'attackMove' };
  if (hasUnits && key === 'm') return { type: 'action', action: 'move' };
  if (hasUnits && key === 's') return { type: 'action', action: 'stop' };
  if (raw.startsWith('Arrow')) return { type: 'camera', key: raw };
  if (!hasSelection && ['w', 'a', 's', 'd'].includes(key)) return { type: 'camera', key };
  return null;
}

export class PointerInput {
  constructor() { this.reset(); }
  reset() { this.pointers = new Map(); this.multi = false; this.pinch = null; }
  down(event, mode) {
    this.pointers.set(event.pointerId, {
      x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      touch: event.pointerType === 'touch', button: event.button, mode, dragged: false,
    });
    if (this.pointers.size > 1) {
      this.multi = true; this.pinch = this.measure();
    }
  }
  measure() {
    const [a, b] = [...this.pointers.values()];
    return b ? { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null;
  }
  move(event) {
    const p = this.pointers.get(event.pointerId);
    if (!p) return null;
    const dx = event.clientX - p.x, dy = event.clientY - p.y;
    p.x = event.clientX; p.y = event.clientY;
    if (this.pointers.size > 1) {
      const current = this.measure(), previous = this.pinch;
      this.pinch = current;
      return previous?.distance > 4 ? { type: 'pinch', ratio: current.distance / previous.distance, x: current.x, y: current.y } : null;
    }
    if (this.multi) return null;
    const wasDragged = p.dragged;
    if (Math.hypot(p.x - p.startX, p.y - p.startY) > (p.touch ? 8 : 4)) p.dragged = true;
    if (!p.dragged) return null;
    if (p.button === 1 && !wasDragged) return { type: 'pan', dx: p.x - p.startX, dy: p.y - p.startY };
    if (p.button === 1 || (p.touch && p.mode !== 'selectArea')) return { type: 'pan', dx, dy };
    if (p.button === 0 && (!p.mode || p.mode === 'selectArea'))
      return { type: 'box', x1: p.startX, y1: p.startY, x2: p.x, y2: p.y };
    return null;
  }
  up(event) {
    const p = this.pointers.get(event.pointerId);
    if (!p) return null;
    this.pointers.delete(event.pointerId);
    if (this.multi) { if (!this.pointers.size) this.reset(); return null; }
    if (p.button === 1) return null;
    if (p.dragged) return p.mode === 'selectArea' || (!p.touch && !p.mode) ?
      { type: 'area', x1: p.startX, y1: p.startY, x2: event.clientX, y2: event.clientY, additive: event.shiftKey } : null;
    return { type: p.button === 2 ? 'context' : 'tap', touch: p.touch, additive: event.shiftKey, sameType: !p.touch && event.ctrlKey };
  }
}
