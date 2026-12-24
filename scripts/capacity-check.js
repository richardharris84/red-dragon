import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { MatchMetrics } from '../server/match-metrics.js';
import { STEP } from '../shared/content.js';

const origin = 'http://capacity.local';

class Peer {
  constructor(socket) {
    this.socket = socket;
    this.latest = new Map();
    this.listeners = new Set();
    this.states = 0;
    this.bytes = 0;
    this.acks = 0;
    this.synced = false;
    this.features = [];
    this.failure = null;
    socket.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'hello') this.features = message.features || [];
        if (message.type === 'error') throw new Error(`Server rejected a request: ${message.message}`);
        if (message.type === 'state') {
          this.states++; this.bytes += raw.length;
          if (message.room.fault) throw new Error(`Match fault: ${message.room.fault}`);
          if (message.needsSync && !this.synced) {
            this.synced = true;
            this.send({ type: 'synced', tick: message.state.tick, ...(this.features.includes('fog-rle-v1') ? { fogRle: true } : {}) });
          }
        }
        if (message.type === 'ack') {
          if (!message.ok) throw new Error('Server rejected a game command.');
          this.acks++;
        }
        this.latest.set(message.type, message);
        for (const listener of this.listeners) listener();
      } catch (error) { this.fail(error); }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('A test client disconnected unexpectedly.')));
  }
  fail(error) {
    this.failure ??= error;
    for (const listener of this.listeners) listener();
  }
  send(message) {
    if (this.failure) throw this.failure;
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error('Test client is not connected.');
    this.socket.send(JSON.stringify(message));
  }
  wait(type, predicate = () => true) {
    return new Promise((resolveWait, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer); this.listeners.delete(check);
        if (error) reject(error); else resolveWait(value);
      };
      const check = () => {
        if (this.failure) return finish(this.failure);
        const value = this.latest.get(type);
        if (value && predicate(value)) finish(null, value);
      };
      const timer = setTimeout(() => finish(new Error(`Timed out waiting for ${type}.`)), 60_000);
      this.listeners.add(check);
      check();
    });
  }
}

async function connect(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
  const peer = new Peer(socket);
  socket.on('upgrade', response => { peer.transport = response.socket; });
  await new Promise((resolveOpen, reject) => {
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('Test client connection timed out.')); }, 60_000);
    socket.once('open', () => { clearTimeout(timer); resolveOpen(); });
    socket.once('error', error => { clearTimeout(timer); reject(error); });
  });
  return peer;
}

function summary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { p50: sorted[Math.ceil(sorted.length * 0.5) - 1], p95: sorted[Math.ceil(sorted.length * 0.95) - 1], max: sorted.at(-1) };
}

export async function runCapacityCheck({ durationMs = 60_000, matchCount = 2, humansPerMatch = 8, scratchDir = tmpdir() } = {}) {
  if (!Number.isInteger(durationMs) || durationMs < 1000 || durationMs > 300_000) throw new RangeError('Duration must be between 1 and 300 seconds.');
  if (!Number.isInteger(matchCount) || matchCount < 1 || matchCount > 2) throw new RangeError('Match count must be 1 or 2.');
  if (!Number.isInteger(humansPerMatch) || humansPerMatch < 2 || humansPerMatch > 8) throw new RangeError('Human count must be between 2 and 8.');
  const directory = await mkdtemp(join(resolve(scratchDir), 'red-dragon-capacity-'));
  const database = join(directory, 'capacity.sqlite');
  let app, interval, durationTimer;
  const peers = [], rooms = [], ticks = [], steps = [];
  let measuring = false, checkpoints = 0;
  const delay = monitorEventLoopDelay({ resolution: 20 });
  try {
    app = await startServer({ port: 0, host: '127.0.0.1', origins: [origin], database, autoTick: false, capacityMetrics: true, activeMatchLimit: matchCount, matchMetrics: new MatchMetrics({}) });
    app.service.recordTickMetric = ms => { if (measuring) ticks.push(ms); };
    app.service.recordStepMetric = ms => { if (measuring) steps.push(ms); };
    const save = app.service.save.bind(app.service);
    app.service.save = runtime => { if (measuring) checkpoints++; return save(runtime); };
    for (let roomIndex = 0; roomIndex < matchCount; roomIndex++) {
      const host = await connect(app.port), members = [host];
      peers.push(host);
      host.send({ type: 'create', name: `Host ${roomIndex}`, hero: 'warden', mode: 'ffa', multi: true });
      const session = await host.wait('session');
      for (let i = 1; i < humansPerMatch; i++) {
        const peer = await connect(app.port);
        peers.push(peer); members.push(peer);
        peer.send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: 'mage' });
        await peer.wait('session');
      }
      for (let i = 0; i < humansPerMatch; i++) {
        const slot = 9 + i * 2;
        host.send({ type: 'configure', slot, controller: 'ai', hero: 'warden', team: slot });
        await host.wait('lobby', message => message.room.slots[slot].controller === 'ai');
      }
      for (const peer of members) peer.send({ type: 'ready', ready: true });
      await host.wait('lobby', message => message.room.slots.slice(0, humansPerMatch).every(slot => slot.ready));
      host.send({ type: 'start' });
      await Promise.all(members.map(peer => peer.wait('state', message => message.state.players.length === humansPerMatch * 3)));
      rooms.push(members);
    }
    await Promise.all(peers.map(peer => peer.wait('state', message => !message.needsSync)));
    const before = peers.map(peer => ({ states: peer.states, bytes: peer.bytes, wireBytes: peer.transport.bytesRead }));
    const start = performance.now(), cpuStart = process.cpuUsage();
    delay.enable(); measuring = true;
    interval = setInterval(() => app.service.tick(), STEP * 1000);
    const duration = new Promise(resolveWait => { durationTimer = setTimeout(resolveWait, durationMs); });
    for (const peer of peers) {
      const { state } = peer.latest.get('state');
      const workers = state.entities.filter(entity => entity.owner === state.you && entity.kind === 'worker');
      if (!workers.length) throw new Error('A test player has no workers.');
      const mine = state.entities.filter(entity => entity.type === 'resource' && entity.kind === 'gold')
        .sort((a, b) => Math.hypot(a.x - workers[0].x, a.z - workers[0].z) - Math.hypot(b.x - workers[0].x, b.z - workers[0].z))[0];
      if (!mine) throw new Error('A test player cannot see a gold mine.');
      peer.send({ type: 'command', seq: 1, command: { action: 'gather', ids: workers.map(worker => worker.id), target: mine.id } });
    }
    await Promise.all([duration, ...peers.map(peer => peer.wait('ack', message => message.seq === 1))]);
    measuring = false; clearInterval(interval); interval = null; delay.disable();
    const elapsedMs = performance.now() - start, cpu = process.cpuUsage(cpuStart);
    for (const peer of peers) if (peer.failure) throw peer.failure;
    if (app.service.activeMatches() !== matchCount) throw new Error('Not all test matches remained active.');
    const clients = peers.map((peer, i) => ({
      states: peer.states - before[i].states, bytes: peer.bytes - before[i].bytes,
      wireBytes: peer.transport.bytesRead - before[i].wireBytes,
    }));
    if (clients.some(client => client.states === 0)) throw new Error('A test client received no measured state updates.');
    if (!ticks.length || !steps.length || !checkpoints) throw new Error('The run did not capture ticks, simulation steps and checkpoints.');
    return {
      elapsedMs, matchCount: rooms.length, humansPerMatch, participantsPerMatch: humansPerMatch * 3,
      clients: clients.length, snapshots: clients.reduce((sum, client) => sum + client.states, 0),
      snapshotBytes: clients.reduce((sum, client) => sum + client.bytes, 0), checkpoints,
      wireBytes: clients.reduce((sum, client) => sum + client.wireBytes, 0),
      acknowledgedCommands: peers.reduce((sum, peer) => sum + peer.acks, 0),
      tickSamples: ticks.length, tickMs: summary(ticks), simulationSamples: steps.length, stepMs: summary(steps),
      achievedTickRate: ticks.length / (elapsedMs / (STEP * 1000)),
      eventLoopDelayMs: { p95: delay.percentile(95) / 1e6, max: delay.max / 1e6 },
      cpuMs: (cpu.user + cpu.system) / 1000, rssBytes: process.memoryUsage().rss,
      note: 'Humans issue opening gather orders then remain idle; this is not production certification. Client parsing shares server CPU. Received wire bytes include WebSocket framing and other messages but exclude TLS and network overhead; remote delivery is not represented.',
    };
  } finally {
    measuring = false;
    if (interval) clearInterval(interval);
    if (durationTimer) clearTimeout(durationTimer);
    delay.disable();
    try { if (app) await app.close(); }
    finally {
      for (const suffix of ['', '-wal', '-shm']) await rm(`${database}${suffix}`, { force: true });
      await rmdir(directory);
    }
  }
}

export function parseCapacityOptions(args) {
  const allowed = new Set(['--seconds', '--matches', '--humans', '--scratch-dir']), values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!allowed.has(key) || !value || value.startsWith('--') || values.has(key))
      throw new Error('Usage: node scripts/capacity-check.js [--seconds 1..300] [--matches 1..2] [--humans 2..8] [--scratch-dir EXISTING_DIRECTORY]');
    values.set(key, value);
  }
  return {
    durationMs: Number(values.get('--seconds') ?? 60) * 1000,
    matchCount: Number(values.get('--matches') ?? 2),
    humansPerMatch: Number(values.get('--humans') ?? 8),
    scratchDir: values.get('--scratch-dir') ?? tmpdir(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await runCapacityCheck(parseCapacityOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(`Capacity check failed: ${error.message}`); process.exitCode = 1; }
}
