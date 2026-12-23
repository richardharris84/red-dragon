import { randomBytes, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { VERSION, STEP } from '../shared/content.js';
import { messageSchema } from '../shared/protocol.js';
import { createGame, stepGame, snapshot, applyCommand } from './simulation.js';
import { RetiredMatchError } from './store.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const derivePassword = promisify(scrypt);
class PasswordBusyError extends Error {}
const send = (socket, value) => { if (socket.readyState === 1) socket.send(JSON.stringify(value)); };
const refuse = (socket, message, code) => send(socket, { type: 'error', message, code });

export class GameService {
  constructor(store, { heartbeatMs = 5000, autoTick = true, capacityMetrics = process.env.CAPACITY_METRICS === 'true' } = {}) {
    this.store = store;
    this.rooms = new Map();
    this.sessions = new Map();
    this.passwordAttempts = new Map(); this.passwordWork = 0;
    this.heartbeatMs = heartbeatMs;
    this.capacityMetrics = capacityMetrics;
    this.stepSamples = [];
    this.lastCapacityMetricAt = Date.now();
    if (autoTick) this.timer = setInterval(() => this.tick(), STEP * 1000);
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
    const now = Date.now();
    if (this.stepSamples.length < 1200 && now - this.lastCapacityMetricAt < 30_000) return;
    const sorted = this.stepSamples.sort((a, b) => a - b);
    const percentile = rank => sorted[Math.ceil(sorted.length * rank) - 1];
    const active = [...this.rooms.values()].filter(runtime => runtime.data.status === 'running');
    console.info('Capacity metric:', JSON.stringify({
      samples: sorted.length,
      stepMs: {
        p50: percentile(0.5),
        p95: percentile(0.95),
        max: sorted.at(-1),
      },
      activeMatches: active.length,
      participants: active.reduce((count, runtime) => count + runtime.data.game.players.length, 0),
      rssBytes: process.memoryUsage().rss,
      memoryLimitBytes: process.constrainedMemory?.() || null,
    }));
    this.stepSamples = [];
    this.lastCapacityMetricAt = now;
  }
  attach(socket) {
    this.sessions.set(socket, { code: null, slot: -1, alive: true, synced: false, lastWindow: Date.now(), messages: 0 });
    socket.on('pong', () => { const session = this.sessions.get(socket); if (session) session.alive = true; });
    socket.on('message', data => this.receive(socket, data));
    socket.on('close', () => this.disconnect(socket));
    socket.on('error', error => console.error('WebSocket transport error:', error.message));
    send(socket, { type: 'hello', version: VERSION, features: ['ai-difficulty', 'guide-progress'] });
  }
  load(code) {
    if (!this.rooms.has(code)) {
      const saved = this.store.load(code);
      if (!saved) return null;
      this.rooms.set(code, { data: saved, fault: null, recovered: Boolean(saved.game) });
    }
    return this.rooms.get(code);
  }
  sockets(code) { return [...this.sessions].filter(([, s]) => s.code === code); }
  missing(runtime) {
    const room = runtime.data;
    if (!room.game || room.status === 'finished') return [];
    return room.slots.map((slot, i) => ({ slot, i })).filter(({ slot, i }) =>
      slot.controller === 'human' && !room.game.players[i].eliminated &&
      !this.sockets(room.code).some(([, session]) => session.slot === i && session.synced)).map(({ i }) => i);
  }
  paused(runtime) { return Boolean(runtime.fault || this.missing(runtime).length); }
  save(runtime) {
    try { this.store.save(runtime.data); return true; }
    catch (error) {
      runtime.fault = 'Checkpoint failed; the match is halted. Contact the operator before restarting.';
      console.error(`Checkpoint failure for room ${runtime.data.code}:`, error.message);
      return false;
    }
  }
  announce(runtime, targets = this.sockets(runtime.data.code)) {
    const room = runtime.data;
    const members = this.sockets(room.code), connected = new Set(members.map(([, session]) => session.slot));
    const missing = this.missing(runtime), paused = Boolean(runtime.fault || missing.length);
    for (const [socket, session] of targets) {
      if (socket.bufferedAmount > 1024 * 1024) {
        socket.close(1013, 'Client is too slow. Reconnect to restore the match.');
        continue;
      }
      const metadata = {
        code: room.code, mode: room.mode, multi: Boolean(room.multi), roomName: room.roomName, creator: room.creator, status: room.status, you: session.slot,
        slots: room.slots.map((slot, i) => ({
          controller: slot.controller, hero: slot.hero, name: slot.name, team: slot.team, ready: slot.ready, difficulty: slot.difficulty || 'normal',
          connected: connected.has(i),
        })),
        paused, missing, fault: runtime.fault, recovered: runtime.recovered,
      };
      send(socket, room.game ? { type: 'state', room: metadata, state: snapshot(room.game, session.slot), needsSync: !session.synced } : { type: 'lobby', room: metadata });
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
    try {
      if (message.type === 'list') { send(socket, { type: 'rooms', rooms: this.store.listLobbies() }); return; }
      if (['create', 'join', 'resume'].includes(message.type)) {
        if (session.code) { refuse(socket, 'Already in a room. Leave before changing rooms.'); return; }
        if (session.entering) { refuse(socket, 'A room request is already in progress.'); return; }
        session.entering = true;
        try { await this.enter(socket, session, message); }
        finally { session.entering = false; }
        return;
      }
      const runtime = this.rooms.get(session.code);
      if (!runtime) { refuse(socket, 'Join a room first.'); return; }
      const room = runtime.data, slot = room.slots[session.slot];
      if (message.type === 'leave') {
        if (room.game) { refuse(socket, 'A running human slot cannot be removed. Reconnect later or abandon the match explicitly.'); return; }
        if (session.slot === room.creator) { refuse(socket, 'The lobby creator must abandon the lobby to leave.'); return; }
        room.slots[session.slot] = { controller: 'open', hero: 'warden', name: 'Open slot', team: slot.team, difficulty: 'easy', ready: false };
        session.code = null; session.slot = -1;
        this.save(runtime); send(socket, { type: 'left' }); this.announce(runtime); return;
      }
      if (message.type === 'abandon') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can abandon this match.'); return; }
        this.store.delete(room.code);
        for (const [peer, s] of this.sockets(room.code)) {
          send(peer, { type: 'abandoned', message: 'The room creator explicitly abandoned this match.' });
          s.code = null; s.slot = -1; s.synced = false;
        }
        this.rooms.delete(room.code); this.passwordAttempts.delete(room.code); return;
      }
      if (runtime.fault) { refuse(socket, runtime.fault); return; }
      if (message.type === 'synced') {
        if (room.game && message.tick === room.game.tick) { session.synced = true; this.announce(runtime); }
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
      if (message.type === 'profile') { slot.name = message.name; slot.hero = message.hero; slot.ready = false; }
      else if (message.type === 'ready') slot.ready = message.ready;
      else if (message.type === 'configure') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the room creator can configure slots.'); return; }
        const target = room.slots[message.slot];
        if (!target || (!room.multi && (message.slot > 2 || message.team > 2 || message.controller === 'closed'))) { refuse(socket, 'Invalid slot settings.'); return; }
        if (room.multi && ((message.slot < 8 && !['open', 'closed', 'human'].includes(message.controller)) ||
            (message.slot >= 8 && !['ai', 'closed'].includes(message.controller)))) { refuse(socket, 'Choose an allowed setting for this slot.'); return; }
        if ((target.controller === 'human') !== (message.controller === 'human')) { refuse(socket, 'Human slots must join or leave themselves.'); return; }
        target.team = message.team;
        if (target.controller !== 'human' && message.difficulty) target.difficulty = message.difficulty;
        if (target.controller !== 'human') Object.assign(target, { controller: message.controller, hero: message.hero, name: message.controller === 'ai' ? `Computer ${room.multi ? message.slot - 7 : message.slot + 1}` : message.controller === 'closed' ? 'Closed slot' : 'Open slot', ready: false });
        room.slots.forEach(s => { s.ready = false; });
      } else if (message.type === 'start') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the creator can start.'); return; }
        if (room.multi) {
          const humans = room.slots.slice(0, 8).map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.controller === 'human');
          if (humans.some(({ slot, index }) => !slot.ready || !this.sockets(room.code).some(([, peer]) => peer.slot === index))) {
            refuse(socket, 'All humans must be connected and ready.'); return;
          }
          const roster = [];
          humans.forEach(({ slot, index }, island) => roster.push({ old: index, slot: { ...slot, island } }));
          const computers = humans.flatMap(({ index }) => [8 + index * 2, 9 + index * 2]
            .filter(aiIndex => room.slots[aiIndex].controller === 'ai'));
          computers.forEach((aiIndex, index) => {
            const island = index % humans.length;
            roster.push({ old: aiIndex, slot: { ...room.slots[aiIndex], island } });
          });
          if (new Set(roster.map(entry => entry.slot.team)).size < 2) { refuse(socket, 'At least two opposing alliances are required.'); return; }
          const game = createGame(roster.map(entry => entry.slot), randomBytes(4).readUInt32LE(), { multiIsland: true });
          const peers = this.sockets(room.code);
          for (const [, peer] of peers) peer.slot = roster.findIndex(entry => entry.old === peer.slot);
          room.creator = roster.findIndex(entry => entry.old === room.creator);
          room.slots = roster.map(entry => entry.slot);
          room.game = game; room.status = 'running';
          peers.forEach(([, peer]) => { peer.synced = false; });
        } else {
        if (room.slots.some(s => s.controller === 'open' || (s.controller === 'human' && !s.ready))) { refuse(socket, 'Fill every slot and have all human players ready.'); return; }
        if (room.slots.some((s, i) => s.controller === 'human' && !this.sockets(room.code).some(([, peer]) => peer.slot === i))) { refuse(socket, 'All humans must be connected.'); return; }
        const counts = room.slots.reduce((map, s) => map.set(s.team, (map.get(s.team) || 0) + 1), new Map());
        if ((room.mode === 'ffa' && counts.size !== 3) || (room.mode === 'teams' && counts.size !== 2)) { refuse(socket, 'Use three distinct teams for FFA or two teams for 2v1.'); return; }
        room.game = createGame(room.slots, randomBytes(4).readUInt32LE());
        room.status = 'running';
        this.sockets(room.code).forEach(([, peer]) => { peer.synced = false; });
        }
      }
      this.save(runtime); this.announce(runtime);
    } catch (error) {
      if (error instanceof RetiredMatchError) { refuse(socket, error.message, 'RETIRED_MATCH'); return; }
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
        controller: message.multi && i >= 8 ? (i % 2 === 0 ? 'ai' : 'closed') : 'open',
        name: message.multi && i >= 8 ? `Computer ${i - 7}` : 'Open slot', hero: 'warden', difficulty: 'easy',
        team: message.multi ? i : message.mode === 'teams' ? (i === 0 ? 0 : 1) : i, ready: false, lastSeq: 0,
      }));
      runtime = { data: { version: VERSION, code, creator: 0, mode: message.mode, multi: Boolean(message.multi), roomName: message.roomName || `${message.name}'s room`, ...(passwordHash ? { passwordHash } : {}), slots, status: 'lobby', game: null }, fault: null, recovered: false };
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
        index = runtime.data.slots.findIndex((slot, i) => slot.controller === 'open' && (!runtime.data.multi || i < 8));
        if (index < 0) { refuse(socket, 'Room is full.'); return; }
      }
    }
    const room = runtime.data;
    let token;
    if (message.type !== 'resume') {
      token = randomBytes(32).toString('hex');
      Object.assign(room.slots[index], { controller: 'human', name: message.name, hero: message.hero, tokenHash: digest(token), ready: false, lastSeq: 0 });
    }
    session.code = room.code; session.slot = index; session.synced = false;
    if (!this.save(runtime)) { refuse(socket, runtime.fault); this.announce(runtime); return; }
    send(socket, { type: 'session', code: room.code, token: token || message.token, slot: index, seq: room.slots[index].lastSeq, recovered: runtime.recovered });
    this.announce(runtime);
  }
  disconnect(socket) {
    const session = this.sessions.get(socket);
    if (!session) return;
    this.sessions.delete(socket);
    if (!session.code) return;
    const runtime = this.rooms.get(session.code);
    if (!runtime) return;
    if (!runtime.data.game) runtime.data.slots[session.slot].ready = false;
    this.save(runtime); this.announce(runtime);
    if (!this.sockets(session.code).length && !runtime.fault) this.rooms.delete(session.code);
  }
  tick() {
    for (const runtime of this.rooms.values()) {
      const room = runtime.data;
      if (room.status !== 'running' || this.paused(runtime)) continue;
      try {
        const stepStarted = this.capacityMetrics ? performance.now() : null;
        stepGame(room.game);
        if (stepStarted !== null) this.recordStepMetric(performance.now() - stepStarted);
        if (room.game.winner !== null) room.status = 'finished';
        const checkpoint = room.multi ? room.game.tick % 20 === 1 : room.game.tick % 20 === 0;
        if (checkpoint || room.status === 'finished') this.save(runtime);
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
  }
  close() {
    clearInterval(this.timer); clearInterval(this.heartbeat);
    for (const runtime of this.rooms.values()) this.save(runtime);
    for (const socket of this.sessions.keys()) socket.terminate();
    this.sessions.clear(); this.rooms.clear();
  }
}
