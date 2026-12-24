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

export function validMetrics(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === METRIC_KEYS.length &&
    METRIC_KEYS.every(key => Object.hasOwn(value, key) && Number.isSafeInteger(value[key]) &&
      value[key] >= 0 && value[key] <= METRIC_LIMITS[key]));
}
