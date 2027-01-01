function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function changedFields(before, after) {
  if (!before || !after) return clone(after);
  const changed = { id: after.id };
  const removed = [];
  for (const key of Object.keys(after)) {
    if (key !== 'id' && !sameValue(before[key], after[key])) changed[key] = clone(after[key]);
  }
  for (const key of Object.keys(before)) {
    if (key !== 'id' && !(key in after)) removed.push(key);
  }
  if (removed.length) changed.removedFields = removed;
  return changed;
}

function diffArray(before = [], after = []) {
  const beforeById = new Map(before.map(value => [value.id, value]));
  const afterById = new Map(after.map(value => [value.id, value]));
  const changed = [];
  const removed = [];
  for (const [id, value] of afterById) {
    const old = beforeById.get(id);
    if (!old) changed.push(clone(value));
    else {
      const fields = changedFields(old, value);
      if (Object.keys(fields).length > 1 || fields.removedFields) changed.push(fields);
    }
  }
  for (const id of beforeById.keys()) if (!afterById.has(id)) removed.push(id);
  return { ...(changed.length ? { changed } : {}), ...(removed.length ? { removed } : {}) };
}

export function diffSnapshot(before, after) {
  const delta = {};
  for (const key of Object.keys(after)) {
    if (['entities', 'players', 'items', 'projectiles', 'effects'].includes(key)) continue;
    if (!sameValue(before[key], after[key])) delta[key] = clone(after[key]);
  }
  for (const key of ['entities', 'players', 'items', 'projectiles', 'effects']) {
    const arrayDelta = diffArray(before[key], after[key]);
    if (arrayDelta.changed || arrayDelta.removed) delta[key] = arrayDelta;
  }
  return delta;
}

export function mergeSnapshot(before, delta) {
  const merged = clone(before);
  for (const [key, value] of Object.entries(delta)) {
    if (!['entities', 'players', 'items', 'projectiles', 'effects'].includes(key)) {
      merged[key] = clone(value);
      continue;
    }
    const existing = new Map((merged[key] || []).map(item => [item.id, item]));
    for (const id of value.removed || []) existing.delete(id);
    for (const item of value.changed || []) {
      const old = existing.get(item.id);
      if (!old) existing.set(item.id, clone(item));
      else {
        const next = clone(old);
        for (const [field, fieldValue] of Object.entries(item)) {
          if (!['id', 'removedFields'].includes(field)) next[field] = clone(fieldValue);
        }
        for (const field of item.removedFields || []) delete next[field];
        existing.set(item.id, next);
      }
    }
    merged[key] = [...existing.values()];
  }
  return merged;
}
