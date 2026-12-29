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
