import { performance } from 'node:perf_hooks';
import { cpus, platform, release, arch } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { constants as zlibConstants, deflateRawSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { createServer as createViteServer } from 'vite';
import { startServer } from '../server/index.js';
import { MatchMetrics } from '../server/match-metrics.js';
import { scheduleTicks } from '../server/service.js';
import { createGame, snapshot } from '../server/simulation.js';

const SEED = 42;
const MEASUREMENT_MS = 6000;

export function summarize(values) {
  if (!values.length || values.some(value => !Number.isFinite(value) || value < 0))
    throw new Error('No valid measurement samples.');
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1], max: sorted.at(-1) };
}

export function stateFrameBytes(text) {
  const raw = Buffer.from(text);
  let length = raw.length;
  if (length >= 1024) {
    const compressed = deflateRawSync(raw, { level: 1, memLevel: 4,
      flush: zlibConstants.Z_SYNC_FLUSH, finishFlush: zlibConstants.Z_SYNC_FLUSH });
    if (!compressed.subarray(-4).equals(Buffer.from([0, 0, 255, 255])))
      throw new Error('Unexpected WebSocket compression trailer.');
    length = compressed.length - 4;
  }
  return length + (length < 126 ? 2 : length < 65536 ? 4 : 10);
}

export function compareTraffic(statePairs, otherMessages, elapsedMs) {
  if (!statePairs.length || !Number.isFinite(elapsedMs) || elapsedMs <= 0)
    throw new Error('No valid state traffic comparison samples.');
  const full = statePairs.reduce((total, pair) => total + stateFrameBytes(pair.full), 0);
  const delta = statePairs.reduce((total, pair) => total + stateFrameBytes(pair.delta), 0);
  const other = otherMessages.reduce((total, message) => total + stateFrameBytes(message), 0);
  const rate = bytes => bytes / (elapsedMs / 1000);
  return {
    stateComparison: { updates: statePairs.length, fullBytesPerSecond: rate(full),
      deltaBytesPerSecond: rate(delta), reductionPercent: (1 - delta / full) * 100 },
    applicationComparison: { otherMessages: otherMessages.length, fullBytesPerSecond: rate(full + other),
      deltaBytesPerSecond: rate(delta + other), reductionPercent: (1 - (delta + other) / (full + other)) * 100 },
  };
}

export function parseMeasurementOptions(args) {
  if (!args.length) return { quality: 'low' };
  if (args.length === 2 && args[0] === '--quality' && ['low', 'medium', 'high'].includes(args[1]))
    return { quality: args[1] };
  throw new Error('Usage: node scripts/measurement-harness.js [--quality low|medium|high]');
}

export async function runMeasurement({ quality = 'low' } = {}) {
  if (!['low', 'medium', 'high'].includes(quality)) throw new Error('Unsupported benchmark graphics quality.');
  let app, vite, browser, stopTicks;
  const origins = [], tickSamples = [], stepSamples = [], errors = [], statePairs = [], otherMessages = [];
  let measuring = false;
  try {
    app = await startServer({
      port: 0, host: '127.0.0.1', origins, database: ':memory:', autoTick: false,
      capacityMetrics: true, turnstile: { enabled: false }, matchMetrics: new MatchMetrics({}),
      privateAnalytics: {}, warRoomNotifier: { roomCreated: async () => {} },
    });
    const wsUrl = `ws://127.0.0.1:${app.port}/ws`;
    vite = await createViteServer({
      configFile: false, root: resolve('client'), logLevel: 'error',
      define: {
        'import.meta.env.VITE_SERVER_URL': JSON.stringify(wsUrl),
        'import.meta.env.VITE_PRIVATE_ANALYTICS_URL': 'undefined',
        'import.meta.env.VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER': 'undefined',
        'import.meta.env.VITE_TURNSTILE_SITE_KEY': 'undefined',
      },
      server: { host: '127.0.0.1', port: 0, strictPort: false },
    });
    await vite.listen();
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
    origins.push(origin);
    app.service.recordTickMetric = ms => { if (measuring) tickSamples.push(ms); };
    app.service.recordStepMetric = ms => { if (measuring) stepSamples.push(ms); };
    app.service.recordTickRate = () => {};
    const announce = app.service.announce.bind(app.service);
    let prepared = false;
    app.service.announce = (runtime, targets) => {
      if (!prepared && runtime.data.status === 'running' && runtime.data.game) {
        runtime.data.game = createGame(runtime.data.slots, SEED, { multiIsland: true, mapKind: 'islands' });
        prepared = true;
      }
      return announce(runtime, targets);
    };
    browser = await chromium.launch({
      headless: true, ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    let commandSequence, commandIds, acknowledged = false, rejected = false;
    page.on('websocket', socket => {
      socket.on('framesent', frame => {
        const message = JSON.parse(frame.payload.toString());
        if (message.type === 'command' && message.command.action === 'move') {
          commandSequence = message.seq;
          commandIds = message.command.ids;
        }
      });
      socket.on('framereceived', frame => {
        const message = JSON.parse(frame.payload.toString());
        if (message.type === 'ack' && message.seq === commandSequence) {
          acknowledged = message.ok === true;
          rejected = !acknowledged;
        }
      });
    });
    await page.addInitScript(value => localStorage.setItem('red-dragon-graphics-v1', value), quality);
    await page.goto(origin, { waitUntil: 'load' });
    await page.locator('#welcome:not([hidden])').waitFor();
    await page.locator('#player-name').fill('Benchmark');
    await page.locator('#room-name').fill('Measurement');
    await page.locator('#create-button').click();
    await page.locator('#lobby:not([hidden])').waitFor();
    await page.locator('#start-button').click();
    await page.locator('#hud:not([hidden])').waitFor();
    if (await page.locator('#quality').inputValue() !== quality) throw new Error('The requested graphics quality was not applied.');
    if (!prepared) throw new Error('The seeded fixture was not created.');
    stopTicks = scheduleTicks(() => app.service.tick());
    await page.waitForFunction(() => window.redDragon.state.tick >= 30);
    const [socket] = app.service.sessions.keys();
    if (!socket?._socket) throw new Error('The benchmark WebSocket is unavailable.');
    const extension = socket._extensions['permessage-deflate'];
    if (!extension?.params.server_no_context_takeover || (extension.params.server_max_window_bits ?? 15) !== 15 ||
        extension._threshold !== 1024 || extension._options.zlibDeflateOptions?.level !== 1 ||
        extension._options.zlibDeflateOptions?.memLevel !== 4)
      throw new Error('The benchmark WebSocket compression settings differ from the comparison model.');
    const runtime = [...app.service.rooms.values()][0], session = app.service.sessions.get(socket);
    if (!runtime || !session?.synced || !session.stateDelta)
      throw new Error('The benchmark did not negotiate state deltas.');
    const send = socket.send.bind(socket);
    socket.send = (data, ...args) => {
      if (measuring) {
        const message = JSON.parse(data.toString());
        if (message.type === 'state') {
          if (!message.delta || message.needsSync) throw new Error('Unexpected full state during comparison.');
          const full = snapshot(runtime.data.game, session.slot, session.fogRle);
          statePairs.push({ delta: data.toString(), full: JSON.stringify({ ...message, state: full, delta: false }) });
        } else otherMessages.push(data.toString());
      }
      return send(data, ...args);
    };
    const workerId = await page.evaluate(() => window.redDragon.state.entities.find(
      entity => entity.owner === window.redDragon.state.you && entity.kind === 'worker',
    )?.id);
    if (!workerId) throw new Error('The benchmark worker is unavailable.');
    const workerPoint = await page.evaluate(id => window.redDragon.screenPoint(id), workerId);
    if (!workerPoint?.visible) throw new Error('The benchmark worker is not visible.');
    await page.mouse.click(workerPoint.x, workerPoint.y);
    await page.locator('#selection-summary h3').filter({ hasText: 'Peasant' }).waitFor();
    const selection = await page.evaluate(() => window.redDragon.selected);
    if (selection.length !== 1 || selection[0] !== workerId)
      throw new Error('The scripted click did not select the expected worker.');
    await page.locator('[data-action="move"]').click();
    await page.waitForFunction(id => {
      const current = window.redDragon.renderedPosition(id);
      if (!current) return false;
      const previous = window.benchmarkStability;
      if (!previous || Math.hypot(current.x - previous.x, current.z - previous.z) > 0.01) {
        window.benchmarkStability = { ...current, since: performance.now() };
        return false;
      }
      return performance.now() - previous.since >= 250;
    }, workerId, { timeout: 10000 });
    await page.evaluate(id => {
      if (!window.redDragon.renderedPosition(id)) throw new Error('No rendered worker position.');
      const measurement = { frames: [], start: null, motionMs: null, previous: null, position: null };
      window.benchmarkMeasurement = measurement;
      document.querySelector('#world canvas').addEventListener('pointerdown', () => {
        measurement.position = window.redDragon.renderedPosition(id);
        if (!measurement.position) throw new Error('No rendered worker position at input.');
        measurement.start = performance.now();
      }, { once: true });
      function frame(now) {
        if (measurement.start !== null) {
          if (measurement.previous !== null) measurement.frames.push(now - measurement.previous);
          measurement.previous = now;
          const current = window.redDragon.renderedPosition(id);
          if (current && measurement.motionMs === null &&
              Math.hypot(current.x - measurement.position.x, current.z - measurement.position.z) > 0.02)
            measurement.motionMs = now - measurement.start;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }, workerId);
    const beforeBytes = socket._socket.bytesWritten;
    const startTick = runtime.data.game.tick;
    measuring = true;
    const start = performance.now();
    await page.mouse.click(workerPoint.x + 70, workerPoint.y);
    await page.waitForTimeout(MEASUREMENT_MS);
    const elapsedMs = performance.now() - start;
    measuring = false;
    stopTicks(); stopTicks = null;
    const wireBytes = socket._socket.bytesWritten - beforeBytes;
    const result = await page.evaluate(() => {
      const gl = document.querySelector('#world canvas').getContext('webgl2');
      if (!gl) throw new Error('The benchmark WebGL context is unavailable.');
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        ...window.benchmarkMeasurement,
        rendering: window.redDragon.performance(),
        renderer: gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
      };
    });
    if (errors.length) throw new Error(`Browser error: ${errors.join('; ')}`);
    if (!acknowledged || rejected || commandIds?.length !== 1 || commandIds[0] !== workerId)
      throw new Error('The scripted March for the selected worker was not acknowledged.');
    if (page.isClosed() || runtime.fault || runtime.data.game.tick <= startTick)
      throw new Error('The benchmark match did not advance normally.');
    if (!Number.isFinite(result.motionMs) || result.motionMs < 0)
      throw new Error('No rendered motion was observed.');
    if (!Number.isFinite(result.rendering.drawCalls) || result.rendering.drawCalls <= 0)
      throw new Error('No draw calls were observed.');
    if (!wireBytes) throw new Error('No WebSocket traffic was observed.');
    return {
      workload: { seed: SEED, map: 'Dragon Isles', humans: 1, computers: 1, warmupTicks: 30,
        command: 'Select first Peasant, March 70 screen pixels right', measurementMs: MEASUREMENT_MS,
        viewport: '1440x900', graphics: quality, browser: await browser.version(), headless: true },
      environment: { node: process.version, os: `${platform()} ${release()} ${arch()}`, cpu: cpus()[0]?.model },
      elapsedMs, ticks: runtime.data.game.tick - startTick, tickMs: summarize(tickSamples), stepMs: summarize(stepSamples),
      websocketWireBytesPerSecond: wireBytes / (elapsedMs / 1000),
      ...compareTraffic(statePairs, otherMessages, elapsedMs),
      frameMs: summarize(result.frames), drawCalls: result.rendering.drawCalls,
      rendering: { renderer: result.renderer, pixelRatio: result.rendering.pixelRatio,
        drawingWidth: result.rendering.drawingWidth, drawingHeight: result.rendering.drawingHeight },
      inputToRenderedMotionMs: result.motionMs,
      note: 'One loopback browser and server share a machine. Total WebSocket bytes are observed; paired application frame bytes are modeled with negotiated compression and framing, excluding WebSocket control frames. Both exclude TLS. Timings are not a production or physical-device certification.',
    };
  } finally {
    if (stopTicks) stopTicks();
    if (browser) await browser.close();
    if (vite) await vite.close();
    if (app) await app.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await runMeasurement(parseMeasurementOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(`Measurement failed: ${error.message}`); process.exitCode = 1; }
}
