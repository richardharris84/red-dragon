import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from 'obscenity';
import { VERSION, STEP, MAX_HUMANS, HUMAN_LOBBY_SLOTS } from '../shared/content.js';
import { messageSchema } from '../shared/protocol.js';
import { createGame, stepGame, snapshot, applyCommand } from './simulation.js';
import { RetiredMatchError } from './store.js';
import { MatchMetrics } from './match-metrics.js';
import { CheckpointWriter } from './checkpoint-writer.js';
import { VerificationError } from './turnstile.js';
import { diffSnapshot } from '../shared/state-delta.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const derivePassword = promisify(scrypt);
class PasswordBusyError extends Error {}
class InterruptedMatchError extends Error {}
const send = (socket, value) => { if (socket.readyState === 1) socket.send(JSON.stringify(value)); };
const refuse = (socket, message, code) => send(socket, { type: 'error', message, code });
const nameMatcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
const hasProfanity = name => nameMatcher.hasMatch(name) || nameMatcher.hasMatch(name.replace(/[\s._-]+/g, ''));
const COUNTDOWN_MS = 60_000;
const EMPTY_LOBBY_TTL_MS = 15 * 60 * 1000;
const cloneSnapshot = value => JSON.parse(JSON.stringify(value));

export function scheduleTicks(tick) {
  const interval = STEP * 1000;
  let deadline = performance.now() + interval, timer, stopped = false;
  const run = () => {
    if (stopped) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) { timer = setTimeout(run, Math.ceil(remaining)); return; }
    tick();
    if (stopped) return;
    const now = performance.now();
    deadline = now - deadline >= interval ? now + interval : deadline + interval;
    timer = setTimeout(run, Math.max(1, Math.ceil(deadline - now)));
  };
  timer = setTimeout(run, interval);
  return () => { stopped = true; clearTimeout(timer); };
}

export class GameService {
  constructor(store, { heartbeatMs = 5000, autoTick = true, capacityMetrics = process.env.CAPACITY_METRICS === 'true', activeMatchLimit = 1, matchMetrics, privateDelivery, warRoomNotifier = null, verifyAdmission = null } = {}) {
    if (!Number.isInteger(activeMatchLimit) || activeMatchLimit < 1) throw new RangeError('Active match limit must be a positive integer.');
    this.store = store;
    this.matchMetrics = matchMetrics;
    if (!store.db.memory && (!matchMetrics || matchMetrics instanceof MatchMetrics)) {
      this.checkpointWriter = new CheckpointWriter(store.path, error => {
        console.error('Checkpoint worker failure:', error.message);
        for (const runtime of this.rooms.values()) {
          if (runtime.data.status === 'running' && !runtime.fault) this.checkpointFailure(runtime, error);
        }
      });
    } else if (!store.db.memory) {
      console.warn('Custom match metrics require synchronous checkpoints.');
    }
    this.privateDelivery = privateDelivery;
    this.warRoomNotifier = warRoomNotifier;
    this.verifyAdmission = verifyAdmission;
    this.rooms = new Map();
    this.sessions = new Map();
    this.activeMatchLimit = activeMatchLimit; this.queue = [];
    this.passwordAttempts = new Map(); this.passwordWork = 0;
    this.heartbeatMs = heartbeatMs;
    this.capacityMetrics = capacityMetrics;
    this.stepSamples = [];
    this.tickSamples = [];
    this.tickRateWindow = null;
    this.lastCapacityMetricAt = Date.now();
    this.store.initializeEmptyLobbies(Date.now());
    if (autoTick) this.stopTickTimer = scheduleTicks(() => this.tick());
    this.expiryTimer = setInterval(() => {
      try { this.expireLobbies(); }
      catch (error) { console.error('Lobby expiry failed:', error.message); }
    }, 60_000);
    this.heartbeat = setInterval(() => {
      for (const [socket, session] of this.sessions) {
        if (!session.alive) {
          this.disconnect(socket);
          socket.terminate();
        } else { session.alive = false; socket.ping(); }
      }
    }, heartbeatMs);
  }
  recordStepMetric(durationMs) {
    if (!this.capacityMetrics) return;
    this.stepSamples.push(durationMs);
  }
  finishTickRate() {
    const window = this.tickRateWindow;
    if (!window) return;
    const elapsedMs = window.last - window.first;
    console.info('Capacity tick summary:', JSON.stringify({
      ticks: window.totalTicks, elapsedMs,
      overallTickRatio: elapsedMs > 0 ? (window.totalTicks - 1) / (elapsedMs / (STEP * 1000)) : null,
      completeWindows: window.completeWindows,
      minimumWindowRatio: window.minTicks === null ? null : window.minTicks / (5 / STEP),
      belowTargetWindows: window.belowTargetWindows,
    }));
    this.tickRateWindow = null;
  }
  recordTickRate(game, now) {
    if (!this.capacityMetrics) return;
    if (!game || this.tickRateWindow?.game !== game) this.finishTickRate();
    if (!game) return;
    if (!this.tickRateWindow) this.tickRateWindow = {
      game, start: now, first: now, last: now, ticks: 0, totalTicks: 0,
      completeWindows: 0, belowTargetWindows: 0, minTicks: null,
    };
    const window = this.tickRateWindow;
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
  recordTickMetric(durationMs) {
    if (!this.capacityMetrics) return;
    this.tickSamples.push(durationMs);
    const now = Date.now();
    if (this.tickSamples.length < 1200 && now - this.lastCapacityMetricAt < 30_000) return;
    const summarize = samples => {
      if (!samples.length) return null;
      const sorted = samples.sort((a, b) => a - b);
      return {
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        max: sorted.at(-1),
      };
    };
    const active = [...this.rooms.values()].filter(runtime => runtime.data.status === 'running');
    console.info('Capacity metric:', JSON.stringify({
      samples: this.tickSamples.length,
      simulationSamples: this.stepSamples.length,
      stepMs: summarize(this.stepSamples),
      tickMs: summarize(this.tickSamples),
      activeMatches: active.length,
      participants: active.reduce((count, runtime) => count + runtime.data.game.players.length, 0),
      rssBytes: process.memoryUsage().rss,
      memoryLimitBytes: process.constrainedMemory?.() || null,
    }));
    this.stepSamples = [];
    this.tickSamples = [];
    this.lastCapacityMetricAt = now;
  }
  attach(socket, ip) {
    this.sessions.set(socket, { ip, code: null, slot: -1, alive: true, synced: false, fogRle: false, stateDelta: false, stateBaseline: null, lastWindow: Date.now(), messages: 0 });
    socket.on('pong', () => { const session = this.sessions.get(socket); if (session) session.alive = true; });
    socket.on('message', data => this.receive(socket, data));
    socket.on('close', () => this.disconnect(socket));
    socket.on('error', error => console.error('WebSocket transport error:', error.message));
    send(socket, { type: 'hello', version: VERSION, features: ['ai-difficulty', 'computer-ratio', 'auto-start-v1', 'guide-progress', 'chat', 'fog-rle-v1', 'state-delta-v1', 'races-v1', 'fantasy-map-v1',
      ...(this.verifyAdmission ? ['turnstile-v1'] : []),
      ...(this.verifyAdmission?.fallback ? ['turnstile-fallback-v1'] : []),
      ...(this.privateDelivery ? ['private-game-analytics-v1'] : [])] });
  }
  privateEvent(session, type, room, extra = {}) {
    if (!this.privateDelivery || !session.privateSubject) return;
    try {
      this.privateDelivery.enqueue(session.privateSubject, {
        id: randomUUID(), schema_version: 1, occurred_at_ms: Date.now(), event_type: type,
        room_id: room.code, commander: room.slots[session.slot].name, mode: room.mode,
        map: room.multi ? room.mapKind || 'islands' : 'classic', ...extra,
      });
    } catch {
      console.error('Private game analytics event could not be queued.');
    }
  }
  stopPrivateSubject(credential) {
    for (const session of this.sessions.values()) {
      if (session.privateSubject?.subject_id === credential.subject_id &&
          session.privateSubject.game_secret === credential.game_secret) delete session.privateSubject;
    }
    try { this.privateDelivery.cancel(credential); }
    catch { console.error('Private game analytics cancellation failed.'); }
  }
  load(code) {
    if (!this.rooms.has(code)) {
      const saved = this.store.load(code);
      if (!saved) return null;
      if (saved.status === 'running') throw new InterruptedMatchError('This match was interrupted by a server restart and cannot resume. Its saved checkpoint was preserved; forget the reconnect key to start a new room.');
      this.rooms.set(code, { data: saved, fault: null, recovered: Boolean(saved.game), chatHistories: new Map(), chatRates: new Map() });
    }
    return this.rooms.get(code);
  }
  expireLobbies(now = Date.now()) {
    const cutoff = now - EMPTY_LOBBY_TTL_MS;
    for (const code of this.store.expiredLobbies(cutoff)) {
      const runtime = this.rooms.get(code);
      if (runtime?.fault || this.sockets(code).length) continue;
      if (!this.store.deleteExpiredLobby(code, cutoff)) continue;
      if (runtime) this.resetCountdown(runtime);
      this.removeFromQueue(code);
      this.rooms.delete(code);
      this.passwordAttempts.delete(code);
    }
  }
  sockets(code) { return [...this.sessions].filter(([, s]) => s.code === code); }
  activeMatches() { return [...this.rooms.values()].filter(runtime => runtime.data.status === 'running' || (runtime.fault && runtime.data.game)).length; }
  notifyQueue() {
    for (const code of this.queue) {
      const runtime = this.rooms.get(code);
      if (runtime) this.announce(runtime);
    }
  }
  removeFromQueue(code) {
    const index = this.queue.indexOf(code);
    if (index < 0) return false;
    const runtime = this.rooms.get(code);
    if (runtime) delete runtime.queuedAt;
    this.queue.splice(index, 1); this.notifyQueue();
    return true;
  }
  startError(runtime) {
    const room = runtime.data;
    if (runtime.fault) return runtime.fault;
    if (room.game) return 'This match has already started.';
    const connected = new Set(this.sockets(room.code).map(([, peer]) => peer.slot));
    if (room.multi) {
      const humans = room.slots.slice(0, HUMAN_LOBBY_SLOTS).map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.controller === 'human');
      if (humans.length > MAX_HUMANS) return `At most ${MAX_HUMANS} humans can start a match. Extra players must leave.`;
      if (!humans.length || humans.some(({ index }) => !connected.has(index))) return 'All humans must be connected.';
      if (![1, 2].includes(room.computersPerHuman)) return 'The host must choose a human-to-computer ratio.';
    } else {
      if (room.slots.some(slot => slot.controller === 'open' || (slot.controller === 'human' && !slot.ready)))
        return 'Fill every slot and have all human players ready.';
      if (room.slots.some((slot, index) => slot.controller === 'human' && !connected.has(index)))
        return 'All humans must be connected.';
      const teams = new Set(room.slots.map(slot => slot.team));
      if ((room.mode === 'ffa' && teams.size !== 3) || (room.mode === 'teams' && teams.size !== 2))
        return 'Use three distinct teams for FFA or two teams for 2v1.';
    }
    return null;
  }
  countdownError(runtime) {
    const error = this.startError(runtime);
    if (error) return error;
    const room = runtime.data;
    const humans = room.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(slot => slot.controller === 'human');
    if (humans.length < MAX_HUMANS && room.slots.slice(0, HUMAN_LOBBY_SLOTS).some((slot, index) =>
      slot.controller === 'human' && index !== room.creator && !slot.ready)) return 'Guests must be ready for an early countdown.';
    return null;
  }
  resetCountdown(runtime) {
    clearTimeout(runtime.countdownTimer);
    delete runtime.countdownTimer;
    delete runtime.countdownDeadline;
    delete runtime.countdownSuspended;
  }
  reconcileCountdown(runtime) {
    if (!runtime.data.multi || runtime.countdownSuspended || this.shuttingDown || this.queue.includes(runtime.data.code) || this.countdownError(runtime)) {
      clearTimeout(runtime.countdownTimer);
      delete runtime.countdownTimer;
      delete runtime.countdownDeadline;
      return;
    }
    if (runtime.countdownTimer) return;
    runtime.countdownDeadline = Date.now() + COUNTDOWN_MS;
    runtime.countdownTimer = setTimeout(() => {
      delete runtime.countdownTimer;
      delete runtime.countdownDeadline;
      if (this.rooms.get(runtime.data.code) !== runtime || this.countdownError(runtime)) { this.announce(runtime); return; }
      try {
        const error = this.requestStart(runtime);
        if (error) {
          runtime.countdownSuspended = true;
          for (const [socket] of this.sockets(runtime.data.code)) refuse(socket, error);
          this.announce(runtime);
        }
      } catch (error) {
        runtime.fault = 'The automatic match start failed. Contact the operator.';
        console.error('Automatic match start failed:', error.message);
        this.announce(runtime);
      }
    }, COUNTDOWN_MS);
  }
  requestStart(runtime) {
    const error = this.startError(runtime);
    if (error) return error;
    if (this.queue.includes(runtime.data.code)) return 'This room is already waiting to start.';
    if (this.activeMatches() >= this.activeMatchLimit || this.queue.length) {
      if (this.queue.length >= 32) return 'The start queue is full. Please try again later.';
      this.resetCountdown(runtime);
      runtime.queuedAt = performance.now();
      this.queue.push(runtime.data.code); this.announce(runtime); this.drainQueue();
    } else {
      this.resetCountdown(runtime);
      this.startMatch(runtime);
    }
    return null;
  }
  startMatch(runtime, queuedAt) {
    const room = runtime.data;
    if (room.multi) {
      const humans = room.slots.slice(0, HUMAN_LOBBY_SLOTS).map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.controller === 'human');
      const roster = [];
      const humanTeams = new Set(humans.map(({ slot }) => slot.team));
      const computerTeams = Array.from({ length: 24 }, (_, team) => team).filter(team => !humanTeams.has(team));
      humans.forEach(({ slot, index }, island) => roster.push({ old: index, slot: { ...slot, island } }));
      humans.forEach(({ index }, island) => {
        for (let offset = 0; offset < room.computersPerHuman; offset++) {
          const ai = HUMAN_LOBBY_SLOTS + index * 2 + offset;
          roster.push({ old: ai, slot: { ...room.slots[ai], controller: 'ai', hero: 'warden', difficulty: 'easy', team: computerTeams.shift(), island } });
        }
      });
      const game = createGame(roster.map(entry => entry.slot), randomBytes(4).readUInt32LE(), { multiIsland: true, mapKind: room.mapKind || 'islands' });
      const peers = this.sockets(room.code);
      for (const [, peer] of peers) peer.slot = roster.findIndex(entry => entry.old === peer.slot);
      room.creator = roster.findIndex(entry => entry.old === room.creator);
      room.slots = roster.map(entry => entry.slot);
      room.game = game;
    } else room.game = createGame(room.slots, randomBytes(4).readUInt32LE());
    room.status = 'running';
    this.sockets(room.code).forEach(([, peer]) => { peer.synced = false; });
    const metrics = [['starts']];
    if (queuedAt !== undefined) metrics.push(['queueAdmissions'], ['queueWaitMs', Math.max(0, Math.floor(performance.now() - queuedAt))]);
    if (this.save(runtime, metrics)) {
      runtime.startedAt = performance.now();
      if (this.privateDelivery) {
        runtime.privateMatchId = randomUUID();
        runtime.privateStartedAt = Date.now();
        const player_count = room.slots.filter(slot => slot.controller === 'human').length;
        const computer_count = room.slots.filter(slot => slot.controller === 'ai').length;
        for (const [, session] of this.sockets(room.code))
          this.privateEvent(session, 'match_started', room, { match_id: runtime.privateMatchId, player_count, computer_count });
      }
    }
    this.announce(runtime);
  }
  drainQueue() {
    if (this.shuttingDown) return;
    while (this.queue.length && this.activeMatches() < this.activeMatchLimit) {
      const code = this.queue.shift(), runtime = this.rooms.get(code);
      if (!runtime) continue;
      const queuedAt = runtime.queuedAt;
      delete runtime.queuedAt;
      const error = this.startError(runtime);
      if (error) {
        for (const [socket] of this.sockets(code)) refuse(socket, `Queued start cancelled: ${error}`);
        this.announce(runtime);
        continue;
      }
      try {
        this.startMatch(runtime, queuedAt);
      }
      catch (error) {
        runtime.fault = 'The queued match could not start. Contact the operator.';
        console.error('Queued match start failed:', error.message);
        this.announce(runtime);
      }
    }
    this.notifyQueue();
  }
  endRoom(runtime, message, metrics = []) {
    const code = runtime.data.code;
    this.store.transaction(() => {
      this.store.delete(code);
      this.recordMetrics(metrics);
    });
    this.resetCountdown(runtime);
    this.removeFromQueue(code);
    for (const [peer, session] of this.sockets(code)) {
      this.privateEvent(session, 'room_exited', runtime.data);
      send(peer, { type: 'abandoned', message });
      session.code = null; session.slot = -1; session.synced = false;
    }
    this.rooms.delete(code); this.passwordAttempts.delete(code);
    this.drainQueue();
  }
  missing(runtime) {
    const room = runtime.data;
    if (!room.game || room.status === 'finished') return [];
    return room.slots.map((slot, i) => ({ slot, i })).filter(({ slot, i }) =>
      slot.controller === 'human' && !room.game.players[i].eliminated &&
      !this.sockets(room.code).some(([, session]) => session.slot === i && session.synced)).map(({ i }) => i);
  }
  paused(runtime) { return Boolean(runtime.fault || runtime.finishing); }
  recordMetrics(metrics) {
    if (this.matchMetrics?.recordMany) this.matchMetrics.recordMany(metrics);
    else for (const [key, value] of metrics) {
      if (value === undefined) this.matchMetrics?.record(key);
      else this.matchMetrics?.record(key, value);
    }
  }
  save(runtime, metrics = []) {
    try {
      const revision = this.store.transaction(() => {
        const savedRevision = this.store.save(runtime.data);
        this.recordMetrics(metrics);
        return savedRevision;
      });
      runtime.checkpointRevision = revision;
      return true;
    }
    catch (error) {
      this.checkpointFailure(runtime, error, false);
      return false;
    }
  }
  checkpointFailure(runtime, error, announce = true) {
    runtime.fault = 'Checkpoint failed; the match is halted. Contact the operator before restarting.';
    console.error(`Checkpoint failure for room ${runtime.data.code}:`, error.message);
    if (announce && this.rooms.get(runtime.data.code) === runtime) this.announce(runtime);
  }
  checkpoint(runtime, finishing = false) {
    if (runtime.pendingCheckpoint) {
      this.checkpointFailure(runtime, new Error('The previous checkpoint did not finish before the next checkpoint.'));
      return;
    }
    const revision = runtime.checkpointRevision;
    const pending = { revision, finishing };
    runtime.pendingCheckpoint = pending;
    const metrics = finishing ? runtime.finishing.metrics : [];
    try {
      if (!revision) throw new Error('The match has no durable checkpoint revision.');
      const eventDay = metrics.length && this.matchMetrics?.enabled
        ? this.matchMetrics.now().toISOString().slice(0, 10) : null;
      const explored = runtime.data.game.explored.map(grid => {
        if (grid instanceof Uint8Array) return grid;
        if (!Array.isArray(grid)) throw new Error('Invalid saved exploration grid.');
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] !== 0 && grid[i] !== 1) throw new Error('Invalid saved exploration value.');
        }
        return Uint8Array.from(grid);
      });
      const room = {
        ...runtime.data,
        ...(finishing ? { status: 'finished' } : {}),
        game: { ...runtime.data.game, explored },
      };
      this.checkpointWriter.write(room, revision, metrics, eventDay, (error, written) => {
        if (runtime.pendingCheckpoint !== pending) return;
        delete runtime.pendingCheckpoint;
        if (this.shuttingDown || this.rooms.get(runtime.data.code) !== runtime) return;
        if (error) { this.checkpointFailure(runtime, error); return; }
        if (runtime.fault) return;
        if (!written && runtime.checkpointRevision === revision) {
          this.checkpointFailure(runtime, new Error('The saved match was unexpectedly changed or removed.'));
          return;
        }
        if (finishing) {
          if (!written) { this.checkpointFailure(runtime, new Error('The final checkpoint was superseded.')); return; }
          runtime.data.status = 'finished';
          clearTimeout(runtime.finishing.timer);
          delete runtime.finishing;
          this.completeMatch(runtime);
          this.announce(runtime);
          this.drainQueue();
        } else if (runtime.finishing) this.checkpoint(runtime, true);
      });
    } catch (error) {
      delete runtime.pendingCheckpoint;
      this.checkpointFailure(runtime, error);
    }
  }
  completeMatch(runtime) {
    const room = runtime.data;
    if (runtime.startedAt === undefined) return;
    if (runtime.privateMatchId) {
      for (const [, session] of this.sockets(room.code)) {
        const player = room.game.players[session.slot];
        this.privateEvent(session, 'match_ended', room, {
          match_id: runtime.privateMatchId,
          outcome: room.game.winner === -1 ? 'draw' : room.game.winner === player.team ? 'victory' : 'defeat',
          duration_ms: Math.max(0, Date.now() - runtime.privateStartedAt),
          units_completed: player.milestones?.train || 0,
          buildings_completed: player.milestones?.build || 0,
        });
      }
      delete runtime.privateMatchId;
      delete runtime.privateStartedAt;
    }
    delete runtime.startedAt;
  }
  announce(runtime, targets = this.sockets(runtime.data.code)) {
    const room = runtime.data;
    this.reconcileCountdown(runtime);
    const members = this.sockets(room.code), connected = new Set(members.map(([, session]) => session.slot));
    const missing = this.missing(runtime), paused = this.paused(runtime);
    for (const [socket, session] of targets) {
      if (socket.bufferedAmount > 1024 * 1024) {
        socket.close(1013, 'Client is too slow. Reconnect to restore the match.');
        continue;
      }
      const metadata = {
        code: room.code, mode: room.mode, multi: Boolean(room.multi), roomName: room.roomName, creator: room.creator, status: room.status, you: session.slot,
        computersPerHuman: room.computersPerHuman ?? null, mapKind: room.mapKind || 'islands',
        slots: room.slots.map((slot, i) => ({
          controller: slot.controller, hero: slot.hero, race: slot.race || 'human', name: slot.name, team: slot.team, ready: slot.ready, difficulty: slot.difficulty || 'normal',
          connected: connected.has(i),
        })),
        paused, missing, fault: runtime.fault, recovered: runtime.recovered, queuePosition: this.queue.indexOf(room.code) + 1,
        startInMs: runtime.countdownDeadline ? Math.max(0, runtime.countdownDeadline - Date.now()) : null,
      };
        if (room.game) {
          const full = snapshot(room.game, session.slot, session.fogRle);
          if (runtime.finishing) full.winner = null;
          let state = full, delta = false;
          if (session.synced && session.stateDelta && session.stateBaseline) {
            state = diffSnapshot(session.stateBaseline, full);
            delta = true;
          }
          send(socket, { type: 'state', room: metadata, state, needsSync: !session.synced, delta });
          session.stateBaseline = cloneSnapshot(full);
        } else send(socket, { type: 'lobby', room: metadata });
    }
  }
  async receive(socket, raw) {
    const session = this.sessions.get(socket);
    if (!session) return;
    const now = Date.now();
    if (now - session.lastWindow > 1000) { session.lastWindow = now; session.messages = 0; }
    if (++session.messages > 45) { refuse(socket, 'Too many requests. Slow down.'); return; }
    let value;
    try { value = JSON.parse(raw.toString()); }
    catch { refuse(socket, 'Invalid JSON message.'); return; }
    const parsed = messageSchema.safeParse(value);
    if (!parsed.success) { refuse(socket, 'Invalid message or unsupported command.'); return; }
    const message = parsed.data;
    if (message.type === 'clientFeatures') { session.races = message.races; session.fantasyMap = message.fantasyMap === true; return; }
    if (message.type === 'privateAnalytics') {
      if (!this.privateDelivery) { refuse(socket, 'Private game analytics is unavailable.'); return; }
      if (message.subject) {
        if (session.privateSubject && (session.privateSubject.subject_id !== message.subject.subject_id ||
            session.privateSubject.game_secret !== message.subject.game_secret)) this.stopPrivateSubject(session.privateSubject);
        session.privateSubject = message.subject;
      }
      else if (session.privateSubject) this.stopPrivateSubject(session.privateSubject);
      return;
    }
    if (['create', 'join', 'profile'].includes(message.type) &&
      (hasProfanity(message.name) || (message.type === 'create' && message.roomName && hasProfanity(message.roomName)))) {
      refuse(socket, 'Commander and war room names must not contain profanity.', 'INVALID_NAME'); return;
    }
    try {
      if (['list', 'create', 'join', 'resume'].includes(message.type)) this.expireLobbies();
      if (message.type === 'list') { send(socket, { type: 'rooms', rooms: this.store.listLobbies() }); return; }
      if (['create', 'join', 'resume'].includes(message.type)) {
        if (session.code) { refuse(socket, 'Already in a room. Leave before changing rooms.'); return; }
        if (session.entering) { refuse(socket, 'A room request is already in progress.'); return; }
        session.entering = true;
        try {
          if (message.type !== 'resume' && this.verifyAdmission) {
            const result = await this.verifyAdmission(message.verificationToken, message.type, session.ip);
            if (this.sessions.get(socket) !== session) return;
            if (result.degraded) {
              // Diagnostic only: the client logs this code to its console instead of showing it.
              const notice = 'Bot verification is temporarily unavailable. You may continue; normal room checks still apply.';
              console.warn(notice);
              send(socket, { type: 'warning', code: 'VERIFICATION_DEGRADED', message: notice });
            }
          }
          await this.enter(socket, session, message);
        }
        finally { session.entering = false; }
        return;
      }
      const runtime = this.rooms.get(session.code);
      if (!runtime) { refuse(socket, 'Join a room first.'); return; }
      const room = runtime.data, slot = room.slots[session.slot];
      if (message.type === 'chat') {
        let rate = runtime.chatRates.get(slot.tokenHash);
        if (!rate || now - rate.start >= 10000) { rate = { start: now, count: 0 }; runtime.chatRates.set(slot.tokenHash, rate); }
        if (rate.count >= 5) { refuse(socket, 'Chat is sending too quickly. Please wait.'); return; }
        rate.count++;
        const entry = { name: slot.name, channel: message.channel, text: message.text };
        const recipients = room.slots.filter(member => member.controller === 'human' && member.tokenHash &&
          (message.channel === 'all' || member.team === slot.team));
        for (const recipient of recipients) {
          const history = runtime.chatHistories.get(recipient.tokenHash) || [];
          history.push(entry);
          if (history.length > 50) history.shift();
          runtime.chatHistories.set(recipient.tokenHash, history);
        }
        for (const [peer, peerSession] of this.sockets(room.code))
          if (recipients.includes(room.slots[peerSession.slot])) send(peer, { type: 'chat', entry });
        return;
      }
      if (runtime.finishing && !(session.slot === room.creator && ['exit', 'abandon'].includes(message.type))) {
        refuse(socket, 'The match is finishing its final checkpoint. Please try again.'); return;
      }
      if (message.type === 'cancelQueue') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can cancel a queued start.'); return; }
        if (!this.removeFromQueue(room.code)) { refuse(socket, 'This room is not waiting to start.'); return; }
        runtime.countdownSuspended = true;
        this.announce(runtime); return;
      }
      if (message.type === 'exit' || message.type === 'leave') {
        if (message.type === 'leave' && room.game) { refuse(socket, 'Use Exit to leave an active match.'); return; }
        if (message.type === 'leave' && session.slot === room.creator) { refuse(socket, 'The lobby creator must end the room to leave.'); return; }
        if (session.slot === room.creator) {
          this.endRoom(runtime, 'The host ended the room and match.', [['exits']]);
          return;
        }
        if (runtime.fault) { refuse(socket, runtime.fault); return; }
        if (room.game) {
          const player = room.game.players[session.slot], eliminated = player.eliminated, entities = room.game.entities, tokenHash = slot.tokenHash;
          player.eliminated = true;
          room.game.entities = entities.filter(entity => entity.owner !== session.slot);
          delete slot.tokenHash;
          if (!this.save(runtime, [['exits']])) {
            player.eliminated = eliminated; room.game.entities = entities; slot.tokenHash = tokenHash;
            this.announce(runtime); return;
          }
          runtime.chatHistories.delete(tokenHash); runtime.chatRates.delete(tokenHash);
        } else {
          room.slots[session.slot] = { controller: 'open', hero: 'warden', name: 'Open slot', team: slot.team, difficulty: 'easy', ready: false };
          if (!this.save(runtime, [['exits']])) { room.slots[session.slot] = slot; this.announce(runtime); return; }
          runtime.chatHistories.delete(slot.tokenHash); runtime.chatRates.delete(slot.tokenHash);
        }
        this.resetCountdown(runtime);
        this.removeFromQueue(room.code);
        this.privateEvent(session, 'room_exited', room, { commander: slot.name });
        session.code = null; session.slot = -1; session.synced = false;
        send(socket, { type: 'left' }); this.announce(runtime);
        if (room.game && !this.sockets(room.code).length) this.endRoom(runtime, 'All players left the match.');
        return;
      }
      if (message.type === 'abandon') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can abandon this match.'); return; }
        this.endRoom(runtime, 'The room creator explicitly abandoned this match.', [['exits']]);
        return;
      }
      if (runtime.fault) { refuse(socket, runtime.fault); return; }
      if (message.type === 'synced') {
        if (room.game && message.tick <= room.game.tick) {
          session.synced = true;
          session.fogRle = message.fogRle === true;
          session.stateDelta = message.stateDelta === true;
          session.stateBaseline = cloneSnapshot(snapshot(room.game, session.slot, session.fogRle));
          this.announce(runtime);
        }
        return;
      }
      if (message.type === 'resign') {
        if (!room.game || room.status !== 'running' || this.paused(runtime)) { refuse(socket, 'Resign only during an active, unpaused match.'); return; }
        room.game.players[session.slot].eliminated = true;
        room.game.entities = room.game.entities.filter(e => e.owner !== session.slot);
        this.save(runtime); this.announce(runtime); return;
      }
      if (message.type === 'command') {
        if (!room.game || room.status !== 'running' || this.paused(runtime)) { refuse(socket, 'Commands are unavailable while the match is paused or inactive.'); return; }
        if (message.seq <= slot.lastSeq) { refuse(socket, 'Duplicate or stale command.'); return; }
        slot.lastSeq = message.seq;
        const result = applyCommand(room.game, session.slot, message.command);
        if (!result.ok) refuse(socket, result.error);
        send(socket, { type: 'ack', seq: message.seq, ok: result.ok }); return;
      }
      if (room.game) { refuse(socket, 'Lobby settings are locked after the match starts.'); return; }
      if (message.type === 'profile') {
        if (message.race === 'elf' && (!session.races || this.sockets(room.code).some(([, peer]) => !peer.races))) {
          refuse(socket, 'All connected players must update their game before choosing Elves.'); this.announce(runtime); return;
        }
        this.resetCountdown(runtime); this.removeFromQueue(room.code);
        slot.name = message.name; slot.hero = message.hero; slot.race = message.race || slot.race || 'human'; slot.ready = false;
      }
      else if (message.type === 'ready') {
        const full = room.multi && room.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(member => member.controller === 'human').length >= MAX_HUMANS;
        if (!full) { this.resetCountdown(runtime); this.removeFromQueue(room.code); }
        slot.ready = message.ready;
      }
      else if (message.type === 'computerRatio') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can choose the computer ratio.'); return; }
        if (!room.multi) { refuse(socket, 'Computer ratio is only available in island rooms.'); return; }
        this.resetCountdown(runtime);
        this.removeFromQueue(room.code);
        room.computersPerHuman = message.computersPerHuman;
        room.slots.slice(HUMAN_LOBBY_SLOTS).forEach((computer, index) => {
          Object.assign(computer, { controller: index % 2 < message.computersPerHuman ? 'ai' : 'closed',
            name: `Computer ${index + 1}`, hero: 'warden', difficulty: 'easy', team: index + HUMAN_LOBBY_SLOTS, ready: false });
        });
        room.slots.forEach(s => { s.ready = false; });
      }
      else if (message.type === 'mapChoice') {
        if (session.slot !== room.creator || !room.multi) { refuse(socket, 'Only the host can choose the multiplayer map.'); return; }
        if (message.map === 'fantasy' && (!session.fantasyMap || this.sockets(room.code).some(([, peer]) => !peer.fantasyMap))) {
          refuse(socket, 'All connected players must update their game before choosing the fantasy map.'); this.announce(runtime); return;
        }
        this.resetCountdown(runtime); this.removeFromQueue(room.code);
        room.mapKind = message.map; room.slots.forEach(s => { s.ready = false; });
      }
      else if (message.type === 'configure') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can configure slots.'); return; }
        const target = room.slots[message.slot];
        if (!target || (!room.multi && (message.slot > 2 || message.team > 2 || message.controller === 'closed'))) { refuse(socket, 'Invalid slot settings.'); return; }
        if (room.multi && message.slot >= HUMAN_LOBBY_SLOTS) { refuse(socket, 'Choose the computer ratio instead of configuring individual computers.'); return; }
        if (room.multi && message.slot >= MAX_HUMANS && target.controller !== 'human') { refuse(socket, 'This human slot is no longer available.'); return; }
        if (room.multi && !['open', 'closed', 'human'].includes(message.controller)) { refuse(socket, 'Choose an allowed setting for this slot.'); return; }
        if ((target.controller === 'human') !== (message.controller === 'human')) { refuse(socket, 'Human slots must join or leave themselves.'); return; }
        this.resetCountdown(runtime);
        this.removeFromQueue(room.code);
        target.team = message.team;
        if (target.controller !== 'human' && message.difficulty) target.difficulty = message.difficulty;
        if (target.controller !== 'human') Object.assign(target, { controller: message.controller, hero: message.hero, name: message.controller === 'ai' ? `Computer ${room.multi ? message.slot - 7 : message.slot + 1}` : message.controller === 'closed' ? 'Closed slot' : 'Open slot', ready: false });
        room.slots.forEach(s => { s.ready = false; });
      } else if (message.type === 'start') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the creator can start.'); return; }
        const error = this.requestStart(runtime);
        if (error) { refuse(socket, error); return; }
        return;
      }
        this.save(runtime); this.announce(runtime);
    } catch (error) {
      if (error instanceof VerificationError) { refuse(socket, error.message, error.code); return; }
      if (error instanceof RetiredMatchError) { refuse(socket, error.message, 'RETIRED_MATCH'); return; }
      if (error instanceof InterruptedMatchError) { refuse(socket, error.message, 'INTERRUPTED_MATCH'); return; }
      if (error instanceof PasswordBusyError) { refuse(socket, error.message, 'PASSWORD_BUSY'); return; }
      console.error('Room operation failed:', error.message);
      refuse(socket, 'Server operation failed. Your saved match was not intentionally reset; contact the operator.');
    }
  }
  async passwordKey(password, salt) {
    if (this.passwordWork >= 4) throw new PasswordBusyError('Password verification is busy. Please try again.');
    this.passwordWork++;
    try { return await derivePassword(password, salt, 64); }
    finally { this.passwordWork--; }
  }
  async enter(socket, session, message) {
    let runtime, index;
    if (message.type === 'create') {
      let passwordHash;
      if (message.password) {
        const salt = randomBytes(16).toString('hex');
        passwordHash = { salt, hash: (await this.passwordKey(message.password, salt)).toString('hex') };
        if (!this.sessions.has(socket)) return;
      }
      if (!this.store.hasCapacity()) { refuse(socket, 'Match storage is full; contact the operator. Existing saves were not deleted.'); return; }
      let code;
      do { code = randomBytes(3).toString('hex').toUpperCase(); } while (this.store.exists(code));
      const slots = Array.from({ length: message.multi ? 24 : 3 }, (_, i) => ({
        controller: message.multi && i >= HUMAN_LOBBY_SLOTS ? (i % 2 === 0 ? 'ai' : 'closed') :
          message.multi && i >= MAX_HUMANS ? 'closed' : 'open',
        name: message.multi && i >= HUMAN_LOBBY_SLOTS ? `Computer ${i - HUMAN_LOBBY_SLOTS + 1}` :
          message.multi && i >= MAX_HUMANS ? 'Closed slot' : 'Open slot', hero: 'warden', difficulty: 'easy',
        team: message.multi ? i : message.mode === 'teams' ? (i === 0 ? 0 : 1) : i, ready: false, lastSeq: 0,
      }));
      runtime = { data: { version: VERSION, code, creator: 0, mode: message.mode, multi: Boolean(message.multi), ...(message.multi ? { computersPerHuman: 1 } : {}), roomName: message.roomName || `${message.name}'s room`, ...(passwordHash ? { passwordHash } : {}), slots, status: 'lobby', game: null }, fault: null, recovered: false, chatHistories: new Map(), chatRates: new Map() };
      this.rooms.set(code, runtime); index = 0;
    } else {
      runtime = this.load(message.code);
      if (!runtime) { refuse(socket, 'Room not found. Check the code or server address.', message.type === 'resume' ? 'INVALID_SESSION' : 'ROOM_NOT_FOUND'); return; }
      if (message.type === 'resume') {
        index = runtime.data.slots.findIndex(slot => slot.tokenHash === digest(message.token));
        if (index < 0) { refuse(socket, 'Reconnect credentials are not valid for this room.', 'INVALID_SESSION'); return; }
        if (this.sockets(message.code).some(([, s]) => s.slot === index)) { refuse(socket, 'That player is already connected. Close the other tab or wait for its connection timeout.', 'SLOT_BUSY'); return; }
      } else {
        if (runtime.data.passwordHash) {
          if (!message.password) { refuse(socket, 'This room requires a password.', 'PASSWORD_REQUIRED'); return; }
          const now = Date.now();
          for (const [code, attempt] of this.passwordAttempts) if (now - attempt.start >= 60000) this.passwordAttempts.delete(code);
          const attempts = this.passwordAttempts.get(message.code);
          if (attempts && now - attempts.start < 60000 && attempts.count >= 8) { refuse(socket, 'Too many password attempts for this room. Try again later.', 'PASSWORD_RATE_LIMIT'); return; }
          const current = attempts && now - attempts.start < 60000 ? attempts : { start: now, count: 0 };
          current.count++; this.passwordAttempts.set(message.code, current);
          const savedHash = runtime.data.passwordHash;
          const actual = await this.passwordKey(message.password, savedHash.salt);
          if (!this.sessions.has(socket)) return;
          const expected = Buffer.from(savedHash.hash, 'hex');
          if (expected.length !== actual.length || !timingSafeEqual(actual, expected)) { refuse(socket, 'Incorrect room password.', 'INVALID_PASSWORD'); return; }
          runtime = this.load(message.code);
          if (!runtime || runtime.data.passwordHash?.hash !== savedHash.hash) { refuse(socket, 'Room changed. Refresh the room list.'); return; }
        }
        if (runtime.data.game) { refuse(socket, 'Match already started. Only its original players can reconnect.'); return; }
        if (runtime.data.multi && runtime.data.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(slot => slot.controller === 'human').length >= MAX_HUMANS) {
          refuse(socket, 'Room is full.'); return;
        }
        index = runtime.data.slots.findIndex((slot, i) => slot.controller === 'open' && (!runtime.data.multi || i < MAX_HUMANS));
        if (index < 0) { refuse(socket, 'Room is full.'); return; }
      }
    }
    const room = runtime.data;
    if (runtime.finishing) { refuse(socket, 'The match is finishing its final checkpoint. Please try again.'); return; }
    if (!session.races && room.slots.some(slot => slot.controller === 'human' && slot.race === 'elf')) {
      refuse(socket, 'Update your game before joining a room with Elves.'); return;
    }
    if (!session.fantasyMap && room.mapKind === 'fantasy') {
      refuse(socket, 'Update your game before joining a room using the fantasy map.'); return;
    }
    if (!room.game) delete room.emptySince;
    let token;
    if (message.type !== 'resume') {
      token = randomBytes(32).toString('hex');
      Object.assign(room.slots[index], { controller: 'human', name: message.name, hero: message.hero, tokenHash: digest(token), ready: false, lastSeq: 0 });
      this.resetCountdown(runtime);
      this.removeFromQueue(room.code);
    }
    session.code = room.code; session.slot = index; session.synced = false;
    this.resetCountdown(runtime);
    if (!this.save(runtime, message.type !== 'resume' ? [['joins']] : [])) {
      session.code = null; session.slot = -1;
      refuse(socket, runtime.fault); this.announce(runtime); return;
    }
    if (message.type === 'create' && this.warRoomNotifier)
      void this.warRoomNotifier.roomCreated({ code: room.code, roomName: room.roomName, commanderName: message.name, ip: session.ip })
        .catch(error => console.error(`War Room email notification failed for ${room.code}: ${error.message}`));
    this.privateEvent(session, message.type === 'create' ? 'room_created' : 'room_joined', room);
    send(socket, { type: 'session', code: room.code, token: token || message.token, slot: index, seq: room.slots[index].lastSeq, recovered: runtime.recovered });
    send(socket, { type: 'chat-history', entries: runtime.chatHistories.get(room.slots[index].tokenHash) || [] });
    this.announce(runtime);
  }
  disconnect(socket) {
    const session = this.sessions.get(socket);
    if (!session) return;
    this.sessions.delete(socket);
    if (!session.code) return;
    const runtime = this.rooms.get(session.code);
    if (!runtime) return;
    this.privateEvent(session, 'disconnected', runtime.data);
    this.resetCountdown(runtime);
    this.removeFromQueue(session.code);
    if (!runtime.data.game) runtime.data.slots[session.slot].ready = false;
    if (runtime.data.game && !this.sockets(session.code).length && !runtime.fault) {
      try { this.endRoom(runtime, 'All players disconnected.'); }
      catch (error) {
        runtime.fault = 'Room cleanup failed. Contact the operator.';
        console.error('Room cleanup failed:', error.message);
      }
      return;
    }
    if (!runtime.data.game && !this.sockets(session.code).length) runtime.data.emptySince = Date.now();
    if (!runtime.fault && !runtime.finishing) this.save(runtime);
    this.announce(runtime);
    if (!this.sockets(session.code).length && !runtime.fault && !runtime.chatHistories.size) this.rooms.delete(session.code);
  }
  tick() {
    let finished = false, advanced = false, measuredGame = null, multipleGames = false;
    const tickStarted = this.capacityMetrics ? performance.now() : null;
    for (const runtime of this.rooms.values()) {
      const room = runtime.data;
      if (room.status !== 'running' || this.paused(runtime)) continue;
      advanced = true;
      try {
        const stepStarted = this.capacityMetrics ? performance.now() : null;
        stepGame(room.game);
        if (measuredGame) multipleGames = true;
        else measuredGame = room.game;
        if (stepStarted !== null) this.recordStepMetric(performance.now() - stepStarted);
        const completed = room.game.winner !== null;
        const checkpoint = room.multi ? room.game.tick % 20 === 1 : room.game.tick % 20 === 0;
        const completionMetrics = completed && runtime.startedAt !== undefined
          ? [['completions'], ['matchDurationMs', Math.max(0, Math.floor(performance.now() - runtime.startedAt))]] : [];
        if (this.checkpointWriter) {
          if (completed) {
            runtime.finishing = { metrics: completionMetrics };
            runtime.finishing.timer = setTimeout(() => {
              if (!runtime.fault) this.checkpointFailure(runtime, new Error('The final checkpoint did not finish in time.'));
            }, 20 * STEP * 1000);
            if (!runtime.pendingCheckpoint) this.checkpoint(runtime, true);
          } else if (checkpoint) this.checkpoint(runtime);
        } else {
          if (completed) { room.status = 'finished'; finished = true; }
          if (checkpoint || completed) this.save(runtime, completionMetrics);
          if (completed && !runtime.fault) this.completeMatch(runtime);
        }
        if (runtime.fault || room.status === 'finished') this.announce(runtime);
        else if (room.multi) {
          const peers = this.sockets(room.code), phase = room.game.tick % 4;
          this.announce(runtime, peers.filter((_, i) => i % 4 === phase));
        } else if (room.game.tick % 4 === 0) this.announce(runtime);
      } catch (error) {
        runtime.fault = 'Simulation halted after an internal error. Contact the operator; no automatic reset was performed.';
        console.error(`Simulation error for ${room.code}:`, error.message);
        this.announce(runtime);
      }
    }
    if (finished) this.drainQueue();
    if (tickStarted !== null) {
      const completedAt = performance.now();
      if (advanced) this.recordTickMetric(completedAt - tickStarted);
      this.recordTickRate(multipleGames ? null : measuredGame, completedAt);
    }
  }
  close() {
    this.shuttingDown = true;
    this.stopTickTimer?.(); clearInterval(this.heartbeat); clearInterval(this.expiryTimer);
    for (const runtime of this.rooms.values()) {
      this.resetCountdown(runtime);
      clearTimeout(runtime.finishing?.timer);
    }
    let cleanupError;
    try {
      for (const runtime of this.rooms.values()) {
        if (runtime.data.game && !runtime.fault) this.endRoom(runtime, 'Server stopped; the match has ended.');
        else if (!runtime.fault) this.save(runtime);
      }
    } catch (error) { cleanupError = error; }
    for (const socket of this.sessions.keys()) socket.terminate();
    this.sessions.clear(); this.rooms.clear();
    const workerClose = this.checkpointWriter?.close();
    if (workerClose) return workerClose.then(() => {
      if (cleanupError) throw cleanupError;
    }, error => {
      if (cleanupError) throw new AggregateError([cleanupError, error], 'Room cleanup and checkpoint worker shutdown failed.');
      throw error;
    });
    if (cleanupError) throw cleanupError;
  }
}
