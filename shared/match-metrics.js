export const METRIC_LIMITS = Object.freeze({
  starts: 1_000_000_000,
  completions: 1_000_000_000,
  joins: 1_000_000_000,
  exits: 1_000_000_000,
  queueAdmissions: 1_000_000_000,
  queueWaitMs: 1_000_000_000_000,
  matchDurationMs: 1_000_000_000_000,
});
export const METRIC_KEYS = Object.freeze(Object.keys(METRIC_LIMITS));

export function emptyMetrics() {
  return Object.fromEntries(METRIC_KEYS.map(key => [key, 0]));
}

export function validEventDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validMetrics(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === METRIC_KEYS.length &&
    METRIC_KEYS.every(key => Object.hasOwn(value, key) && Number.isSafeInteger(value[key]) &&
      value[key] >= 0 && value[key] <= METRIC_LIMITS[key]));
}
