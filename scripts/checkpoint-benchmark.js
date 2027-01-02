import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { GameService, scheduleTicks } from '../server/service.js';
import { createGame } from '../server/simulation.js';
import { MatchStore } from '../server/store.js';
import { VERSION } from '../shared/content.js';

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
}

async function measure(directory, asynchronous) {
  const database = join(directory, asynchronous ? 'worker.sqlite' : 'sync.sqlite');
  const store = new MatchStore(database);
  let service;
  try {
    service = new GameService(store, { autoTick: false, capacityMetrics: true });
    await service.checkpointWriter.ready;
    if (!asynchronous) {
      await service.checkpointWriter.close();
      service.checkpointWriter = null;
    }
    const slots = Array.from({ length: 12 }, (_, i) => ({
      controller: i < 4 ? 'human' : 'ai', island: i < 4 ? i : Math.floor((i - 4) / 2),
      name: `Player ${i}`, hero: 'warden', team: i, difficulty: 'easy',
    }));
    const runtime = {
      data: { version: VERSION, code: 'TEST', status: 'running', multi: true, slots, game: createGame(slots, 42, { multiIsland: true }) },
      fault: null, chatHistories: new Map(), chatRates: new Map(),
    };
    service.rooms.set(runtime.data.code, runtime);
    if (!service.save(runtime)) throw new Error('Initial checkpoint failed.');
    const checkpoint = [], other = [], checkpointWork = [];
    let step = 0;
    service.recordTickMetric = ms => (runtime.data.game.tick % 20 === 1 ? checkpoint : other).push({ tick: ms, step, overhead: ms - step });
    service.recordStepMetric = ms => { step = ms; };
    service.recordTickRate = () => {};
    const method = asynchronous ? 'checkpoint' : 'save';
    const write = service[method].bind(service);
    service[method] = (...args) => {
      const start = performance.now();
      try { return write(...args); }
      finally { checkpointWork.push(performance.now() - start); }
    };
    await new Promise((resolve, reject) => {
      let stop;
      const timeout = setTimeout(() => { stop(); reject(new Error('Benchmark timed out.')); }, 25_000);
      stop = scheduleTicks(() => {
        service.tick();
        if (runtime.fault || runtime.data.game.tick >= 160) {
          clearTimeout(timeout); stop();
          if (runtime.fault) reject(new Error(runtime.fault));
          else resolve();
        }
      });
    });
    const group = samples => ({
      tickMs: summary(samples.map(sample => sample.tick)),
      stepMs: summary(samples.map(sample => sample.step)),
      overheadMs: summary(samples.map(sample => sample.overhead)),
    });
    return { checkpoint: group(checkpoint), other: group(other), checkpointWorkMs: summary(checkpointWork) };
  } finally {
    try { if (service) await service.close(); }
    finally {
      store.close();
      for (const suffix of ['', '-wal', '-shm']) await rm(`${database}${suffix}`, { force: true });
    }
  }
}

const directory = await mkdtemp(join(tmpdir(), 'red-dragon-checkpoint-benchmark-'));
try {
  const synchronous = await measure(directory, false);
  const asynchronous = await measure(directory, true);
  console.log(JSON.stringify({
    workload: '20 Hz, 160 ticks, seed 42, four humans and eight computers, no clients, local SQLite WAL/FULL; one run per mode',
    synchronous, asynchronous,
  }, null, 2));
} finally {
  await rmdir(directory);
}
