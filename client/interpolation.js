export class SnapshotBuffer {
  constructor(delayMs = 300, capacity = 32) {
    if (!Number.isFinite(delayMs) || delayMs < 0) throw new RangeError('Interpolation delay must be non-negative.');
    if (!Number.isInteger(capacity) || capacity < 2) throw new RangeError('Snapshot capacity must be at least two.');
    this.delayMs = delayMs;
    this.capacity = capacity;
    this.snapshots = [];
  }
  clear() {
    this.snapshots.length = 0;
  }
  push(view, receivedAt = performance.now()) {
    if (!view || !Array.isArray(view.entities)) throw new TypeError('Invalid snapshot.');
    if (!Number.isFinite(receivedAt)) throw new RangeError('Invalid snapshot time.');
    if (this.snapshots.at(-1)?.view.tick === view.tick) this.snapshots[this.snapshots.length - 1] = { view, receivedAt };
    else this.snapshots.push({ view, receivedAt });
    if (this.snapshots.length > this.capacity) this.snapshots.splice(0, this.snapshots.length - this.capacity);
    return this.sample(receivedAt);
  }
  sample(now = performance.now()) {
    if (!this.snapshots.length) return null;
    const target = now - this.delayMs;
    const oldest = this.snapshots[0];
    if (target <= oldest.receivedAt) return oldest.view;
    const latest = this.snapshots.at(-1);
    if (target >= latest.receivedAt) return latest.view;
    let before = oldest, after = latest;
    for (let index = 1; index < this.snapshots.length; index++) {
      const snapshot = this.snapshots[index];
      if (snapshot.receivedAt <= target) before = snapshot;
      if (snapshot.receivedAt >= target) { after = snapshot; break; }
    }
    if (before === after) return before.view;
    const span = after.receivedAt - before.receivedAt;
    const progress = span > 0 ? (target - before.receivedAt) / span : 1;
    const beforeEntities = new Map(before.view.entities.map(entity => [entity.id, entity]));
    const entities = after.view.entities.map(entity => {
      const previous = beforeEntities.get(entity.id);
      if (!previous) return entity;
      return { ...entity, x: previous.x + (entity.x - previous.x) * progress, z: previous.z + (entity.z - previous.z) * progress };
    });
    return { ...after.view, entities };
  }
}
