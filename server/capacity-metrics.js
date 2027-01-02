import { STEP } from '../shared/content.js';

export function recordStepMetric(service, durationMs) {
  if (!service.capacityMetrics) return;
  service.stepSamples.push(durationMs);
}
export function finishTickRate(service) {
  const window = service.tickRateWindow;
  if (!window) return;
  const elapsedMs = window.last - window.first;
  console.info('Capacity tick summary:', JSON.stringify({
    ticks: window.totalTicks, elapsedMs,
    overallTickRatio: elapsedMs > 0 ? (window.totalTicks - 1) / (elapsedMs / (STEP * 1000)) : null,
    completeWindows: window.completeWindows,
    minimumWindowRatio: window.minTicks === null ? null : window.minTicks / (5 / STEP),
    belowTargetWindows: window.belowTargetWindows,
  }));
  service.tickRateWindow = null;
}
export function recordTickRate(service, game, now) {
  if (!service.capacityMetrics) return;
  if (!game || service.tickRateWindow?.game !== game) service.finishTickRate();
  if (!game) return;
  if (!service.tickRateWindow) service.tickRateWindow = {
    game, start: now, first: now, last: now, ticks: 0, totalTicks: 0,
    completeWindows: 0, belowTargetWindows: 0, minTicks: null,
  };
  const window = service.tickRateWindow;
  while (now >= window.start + 5000) {
    const ratio = window.ticks / (5 / STEP);
    console.info('Capacity tick window:', JSON.stringify({
      durationMs: 5000, ticks: window.ticks, tickRatio: ratio,
    }));
    window.completeWindows++;
    if (ratio < 0.95) window.belowTargetWindows++;
    window.minTicks = window.minTicks === null ? window.ticks : Math.min(window.minTicks, window.ticks);
    window.start += 5000;
    window.ticks = 0;
  }
  window.ticks++;
  window.totalTicks++;
  window.last = now;
}
export function recordTickMetric(service, durationMs) {
  if (!service.capacityMetrics) return;
  service.tickSamples.push(durationMs);
  const now = Date.now();
  if (service.tickSamples.length < 1200 && now - service.lastCapacityMetricAt < 30_000) return;
  const summarize = samples => {
    if (!samples.length) return null;
    const sorted = samples.sort((a, b) => a - b);
    return {
      p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
      p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
      max: sorted.at(-1),
    };
  };
  const active = [...service.rooms.values()].filter(runtime => runtime.data.status === 'running');
  console.info('Capacity metric:', JSON.stringify({
    samples: service.tickSamples.length,
    simulationSamples: service.stepSamples.length,
    stepMs: summarize(service.stepSamples),
    tickMs: summarize(service.tickSamples),
    activeMatches: active.length,
    participants: active.reduce((count, runtime) => count + runtime.data.game.players.length, 0),
    rssBytes: process.memoryUsage().rss,
    memoryLimitBytes: process.constrainedMemory?.() || null,
  }));
  service.stepSamples = [];
  service.tickSamples = [];
  service.lastCapacityMetricAt = now;
}
