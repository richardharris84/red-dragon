import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { scheduleTicks } from '../server/service.js';
import { MatchMetrics } from '../server/match-metrics.js';
import { STEP, MAX_HUMANS } from '../shared/content.js';
import { mapLand } from '../shared/islands.js';
import { createGame, placement, spawnBuilding, spawnUnit, supply, updateVision } from '../server/simulation.js';

const origin = 'http://capacity.local';

export class Peer {
  constructor(socket) {
    this.socket = socket;
    this.latest = new Map();
    this.listeners = new Set();
    this.states = 0;
    this.bytes = 0;
    this.acks = 0;
    this.pending = new Map();
    this.commandLatencies = [];
    this.rejections = [];
    this.commandError = null;
    this.synced = false;
    this.features = [];
    this.failure = null;
    socket.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'hello') this.features = message.features || [];
        if (message.type === 'error') {
          if (!this.pending.size || this.commandError || ![
            'Select your own living units.', 'Target is not visible.', 'This player cannot issue commands.',
          ].includes(message.message)) throw new Error(`Server rejected a request: ${message.message}`);
          this.commandError = message.message;
        }
        if (message.type === 'state') {
          this.states++; this.bytes += raw.length;
          if (message.room.fault) throw new Error(`Match fault: ${message.room.fault}`);
          if (message.needsSync && !this.synced) {
            this.synced = true;
            this.send({ type: 'synced', tick: message.state.tick, ...(this.features.includes('fog-rle-v1') ? { fogRle: true } : {}) });
          }
        }
        if (message.type === 'ack') {
          const sentAt = this.pending.get(message.seq);
          if (sentAt === undefined) throw new Error(`Unexpected command acknowledgement: ${message.seq}`);
          if (!message.ok) {
            if (!this.commandError) throw new Error('Server rejected a game command without an expected error.');
            this.rejections.push(this.commandError);
            this.commandError = null;
          } else {
            if (this.commandError) throw new Error('Server accepted a command after reporting an error.');
            this.commandLatencies.push(performance.now() - sentAt);
            this.acks++;
          }
          this.pending.delete(message.seq);
        }
        this.latest.set(message.type, message);
        for (const listener of this.listeners) listener();
      } catch (error) { this.fail(error); }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', (code, reason) => this.fail(new Error(`A test client disconnected unexpectedly (${code}: ${reason.toString()}).`)));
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
  command(command) {
    const seq = (this.lastSeq || 0) + 1;
    this.lastSeq = seq;
    this.pending.set(seq, performance.now());
    this.send({ type: 'command', seq, command });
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

function nearbyPoints(center) {
  const points = [];
  for (let radius = 8; radius <= 50; radius += 2)
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12;
      points.push({ x: center.x + Math.cos(angle) * radius, z: center.z + Math.sin(angle) * radius });
    }
  return points;
}

export async function prepareWorkload(game, scenario) {
  if (scenario === 'opening') return;
  for (const player of game.players) {
    const candidates = nearbyPoints(game.starts[player.id]);
    for (const kind of ['lodge', 'barracks']) {
      const point = candidates.find(candidate => placement(game, kind, candidate));
      if (!point) throw new Error(`Cannot place ${kind} for participant ${player.id}.`);
      spawnBuilding(game, player.id, kind, point);
    }
    const units = ['worker', 'worker', 'worker', 'worker', 'guard', 'ranger',
      ...(scenario === 'battle' ? ['guard', 'guard', 'guard', 'ranger', 'ranger', 'ranger'] : [])];
    for (const kind of units) {
      const point = candidates.find(candidate => mapLand(game.map, candidate.x, candidate.z) &&
        game.entities.every(entity => Math.hypot(entity.x - candidate.x, entity.z - candidate.z) >= entity.radius + 1));
      if (!point) throw new Error(`Cannot place ${kind} for participant ${player.id}.`);
      spawnUnit(game, player.id, kind, point);
    }
    if (supply(game, player.id).used > supply(game, player.id).cap)
      throw new Error(`Fixture exceeds supply for participant ${player.id}.`);
    await new Promise(resolve => setImmediate(resolve));
  }
  updateVision(game);
}

export function tickWindows(timestamps, start, elapsedMs, windowMs = 5000) {
  return Array.from({ length: Math.floor(elapsedMs / windowMs) }, (_, index) => {
    const from = start + index * windowMs, to = from + windowMs;
    return timestamps.filter(timestamp => timestamp >= from && timestamp < to).length / (windowMs / (STEP * 1000));
  });
}

export async function runCapacityCheck({
  durationMs = 60_000, matchCount = 2, humansPerMatch = MAX_HUMANS, secondMatchHumans = null, computersPerHuman = 2,
  scenario = 'opening', scratchDir = tmpdir(),
} = {}) {
  if (!Number.isInteger(durationMs) || durationMs < 1000 || durationMs > 300_000) throw new RangeError('Duration must be between 1 and 300 seconds.');
  if (!Number.isInteger(matchCount) || matchCount < 1 || matchCount > 2) throw new RangeError('Match count must be 1 or 2.');
  if (!Number.isInteger(humansPerMatch) || humansPerMatch < 1 || humansPerMatch > MAX_HUMANS) throw new RangeError(`Human count must be between 1 and ${MAX_HUMANS}.`);
  if (secondMatchHumans !== null && (matchCount !== 2 || !Number.isInteger(secondMatchHumans) || secondMatchHumans < 1 || secondMatchHumans > MAX_HUMANS))
    throw new RangeError(`Second match human count requires two matches and must be between 1 and ${MAX_HUMANS}.`);
  if (![1, 2].includes(computersPerHuman)) throw new RangeError('Computer ratio must be 1 or 2.');
  if (!['opening', 'economy', 'battle'].includes(scenario)) throw new RangeError('Unknown workload scenario.');
  const directory = await mkdtemp(join(resolve(scratchDir), 'red-dragon-capacity-'));
  const database = join(directory, 'capacity.sqlite');
  let app, stopTickTimer, durationTimer;
  const peers = [], rooms = [], ticks = [], tickTimes = [], steps = [];
  let measuring = false, checkpoints = 0, commandTimer, stage = 'starting isolated server';
  const delay = monitorEventLoopDelay({ resolution: 20 });
  try {
    app = await startServer({ port: 0, host: '127.0.0.1', origins: [origin], database, autoTick: false, capacityMetrics: true, activeMatchLimit: matchCount, matchMetrics: new MatchMetrics({}) });
    app.service.recordTickMetric = ms => { if (measuring) { ticks.push(ms); tickTimes.push(performance.now()); } };
    app.service.recordStepMetric = ms => { if (measuring) steps.push(ms); };
    const save = app.service.save.bind(app.service);
    app.service.save = (runtime, metrics) => { if (measuring && !app.service.checkpointWriter) checkpoints++; return save(runtime, metrics); };
    const checkpoint = app.service.checkpoint.bind(app.service);
    app.service.checkpoint = (runtime, finishing) => { if (measuring) checkpoints++; return checkpoint(runtime, finishing); };
    for (let roomIndex = 0; roomIndex < matchCount; roomIndex++) {
      const humanCount = roomIndex === 1 && secondMatchHumans !== null ? secondMatchHumans : humansPerMatch;
      stage = `connecting participants for match ${roomIndex + 1}`;
      const host = await connect(app.port), members = [host];
      peers.push(host);
      host.send({ type: 'create', name: `Host ${roomIndex}`, hero: 'warden', mode: 'ffa', multi: true });
      const session = await host.wait('session');
      for (let i = 1; i < humanCount; i++) {
        const peer = await connect(app.port);
        peers.push(peer); members.push(peer);
        peer.send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: 'mage' });
        await peer.wait('session');
      }
      host.send({ type: 'computerRatio', computersPerHuman });
      await host.wait('lobby', message => message.room.computersPerHuman === computersPerHuman);
      for (const peer of members) peer.send({ type: 'ready', ready: true });
      await host.wait('lobby', message => message.room.slots.slice(0, humanCount).every(slot => slot.ready));
      host.send({ type: 'start' });
      await Promise.all(members.map(peer => peer.wait('state', message => message.state.players.length === humanCount * (1 + computersPerHuman))));
      const runtime = app.service.rooms.get(session.code);
      stage = `preparing ${scenario} fixture for match ${roomIndex + 1}`;
      runtime.data.game = createGame(runtime.data.slots, 42, { multiIsland: true });
      await prepareWorkload(runtime.data.game, scenario);
      for (const peer of members) peer.latest.delete('state');
      app.service.announce(runtime);
      await Promise.all(members.map(peer => peer.wait('state', message => scenario === 'opening' ||
        message.state.entities.filter(entity => entity.owner === message.state.you &&
          ['guard', 'ranger'].includes(entity.kind)).length >= (scenario === 'battle' ? 8 : 2))));
      rooms.push({ members, runtime });
    }
    stage = 'waiting for participants to synchronize';
    await Promise.all(peers.map(peer => peer.wait('state', message => !message.needsSync)));
    const before = peers.map(peer => ({ states: peer.states, bytes: peer.bytes, wireBytes: peer.transport.bytesRead }));
    const combatants = rooms.flatMap(({ runtime }) => runtime.data.game.entities
      .filter(entity => entity.owner >= 0 && ['guard', 'ranger'].includes(entity.kind))
      .map(entity => ({ game: runtime.data.game, id: entity.id, hp: entity.hp })));
    const start = performance.now(), cpuStart = process.cpuUsage();
    stage = 'measuring workload';
    delay.enable(); measuring = true;
    stopTickTimer = scheduleTicks(() => app.service.tick());
    const duration = new Promise(resolveWait => { durationTimer = setTimeout(resolveWait, durationMs); });
    const issueCommands = () => { for (const peer of peers) {
      const { state } = peer.latest.get('state');
      if (state.players[state.you].eliminated) continue;
      const workers = state.entities.filter(entity => entity.owner === state.you && entity.kind === 'worker');
      if (!workers.length) continue;
      const mine = state.entities.filter(entity => entity.type === 'resource' && entity.kind === 'gold')
        .sort((a, b) => Math.hypot(a.x - workers[0].x, a.z - workers[0].z) - Math.hypot(b.x - workers[0].x, b.z - workers[0].z))[0];
      if (!mine) throw new Error('A test player cannot see a gold mine.');
      peer.command({ action: 'gather', ids: workers.map(worker => worker.id), target: mine.id });
      if (scenario === 'battle') {
        const army = state.entities.filter(entity => entity.owner === state.you && ['guard', 'ranger'].includes(entity.kind));
        const room = rooms.find(candidate => candidate.members.includes(peer));
        const game = room.runtime.data.game, team = game.players[state.you].team;
        const enemy = game.entities.filter(entity => entity.kind === 'keep' && entity.team !== team && entity.hp > 0)
          .sort((a, b) => Math.hypot(a.x - game.starts[state.you].x, a.z - game.starts[state.you].z) -
            Math.hypot(b.x - game.starts[state.you].x, b.z - game.starts[state.you].z))[0];
        if (army.length && enemy) peer.command({ action: 'attackMove', ids: army.map(unit => unit.id), point: { x: enemy.x, z: enemy.z } });
      }
    } };
    issueCommands();
    commandTimer = setInterval(() => {
      try { issueCommands(); } catch (error) { for (const peer of peers) peer.fail(error); }
    }, 5000);
    await duration;
    clearInterval(commandTimer); commandTimer = null;
    stage = 'waiting for command acknowledgements';
    await Promise.all(peers.map(peer => peer.wait('ack', message => message.seq === peer.lastSeq)));
    measuring = false; stopTickTimer(); stopTickTimer = null; delay.disable();
    stage = 'validating measured workload';
    const elapsedMs = performance.now() - start, cpu = process.cpuUsage(cpuStart);
    for (const peer of peers) if (peer.failure) throw peer.failure;
    if (app.service.activeMatches() !== matchCount) throw new Error('Not all test matches remained active.');
    const clients = peers.map((peer, i) => ({
      states: peer.states - before[i].states, bytes: peer.bytes - before[i].bytes,
      wireBytes: peer.transport.bytesRead - before[i].wireBytes,
    }));
    if (clients.some(client => client.states === 0)) throw new Error('A test client received no measured state updates.');
    if (!ticks.length || !steps.length || !checkpoints) throw new Error('The run did not capture ticks, simulation steps and checkpoints.');
    const rejections = peers.flatMap(peer => peer.rejections);
    return {
      elapsedMs, matchCount: rooms.length,
      humansPerMatch: secondMatchHumans === null || secondMatchHumans === humansPerMatch ? humansPerMatch : null,
      humansByMatch: rooms.map(({ members }) => members.length), computersPerHuman, scenario,
      survivingHumansByMatch: rooms.map(({ runtime }) => runtime.data.game.players
        .filter(player => player.controller === 'human' && !player.eliminated).length),
      participantsPerMatch: secondMatchHumans === null || secondMatchHumans === humansPerMatch ? humansPerMatch * (1 + computersPerHuman) : null,
      participantsByMatch: rooms.map(({ runtime }) => runtime.data.game.players.length),
      clients: clients.length, snapshots: clients.reduce((sum, client) => sum + client.states, 0),
      snapshotBytes: clients.reduce((sum, client) => sum + client.bytes, 0), checkpoints,
      wireBytes: clients.reduce((sum, client) => sum + client.wireBytes, 0),
      acknowledgedCommands: peers.reduce((sum, peer) => sum + peer.acks, 0),
      rejectedCommands: rejections.length,
      commandRejectionReasons: rejections.reduce((counts, reason) => {
        counts[reason] = (counts[reason] || 0) + 1;
        return counts;
      }, {}),
      tickSamples: ticks.length, tickMs: summary(ticks), simulationSamples: steps.length, stepMs: summary(steps),
      achievedTickRate: ticks.length / (elapsedMs / (STEP * 1000)),
      tickWindowRates: tickWindows(tickTimes, start, elapsedMs),
      commandLatencyMs: summary(peers.flatMap(peer => peer.commandLatencies)),
      combatantsDamagedOrLost: combatants.filter(({ game, id, hp }) => {
        const entity = game.entities.find(candidate => candidate.id === id);
        return !entity || entity.hp < hp;
      }).length,
      eventLoopDelayMs: { p95: delay.percentile(95) / 1e6, max: delay.max / 1e6 },
      cpuMs: (cpu.user + cpu.system) / 1000, rssBytes: process.memoryUsage().rss,
      note: 'Synthetic seeded workloads, not complete matches or production certification. Clients share server CPU. Wire bytes exclude TLS and network overhead.',
    };
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`, { cause: error });
  } finally {
    measuring = false;
    if (stopTickTimer) stopTickTimer();
    if (commandTimer) clearInterval(commandTimer);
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
  const allowed = new Set(['--seconds', '--matches', '--humans', '--second-humans', '--computers', '--scenario', '--scratch-dir']), values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!allowed.has(key) || !value || value.startsWith('--') || values.has(key))
      throw new Error(`Usage: node scripts/capacity-check.js [--seconds 1..300] [--matches 1..2] [--humans 1..${MAX_HUMANS}] [--second-humans 1..${MAX_HUMANS}] [--computers 1..2] [--scenario opening|economy|battle] [--scratch-dir EXISTING_DIRECTORY]`);
    values.set(key, value);
  }
  return {
    durationMs: Number(values.get('--seconds') ?? 60) * 1000,
    matchCount: Number(values.get('--matches') ?? 2),
    humansPerMatch: Number(values.get('--humans') ?? MAX_HUMANS),
    secondMatchHumans: values.has('--second-humans') ? Number(values.get('--second-humans')) : null,
    computersPerHuman: Number(values.get('--computers') ?? 2),
    scenario: values.get('--scenario') ?? 'opening',
    scratchDir: values.get('--scratch-dir') ?? tmpdir(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await runCapacityCheck(parseCapacityOptions(process.argv.slice(2))), null, 2)); }
  catch (error) { console.error(`Capacity check failed: ${error.message}`); process.exitCode = 1; }
}
