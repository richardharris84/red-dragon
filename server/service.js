import { randomBytes, createHash } from 'node:crypto';
import { VERSION, STEP } from '../shared/content.js';
import { messageSchema } from '../shared/protocol.js';
import { createGame, stepGame, snapshot, applyCommand } from './simulation.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const send = (socket, value) => { if (socket.readyState === 1) socket.send(JSON.stringify(value)); };
const refuse = (socket, message, code) => send(socket, { type: 'error', message, code });

export class GameService {
  constructor(store, { heartbeatMs = 5000, autoTick = true } = {}) {
    this.store = store;
    this.rooms = new Map();
    this.sessions = new Map();
    this.heartbeatMs = heartbeatMs;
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
  announce(runtime) {
    const room = runtime.data;
    for (const [socket, session] of this.sockets(room.code)) {
      if (socket.bufferedAmount > 1024 * 1024) {
        socket.close(1013, 'Client is too slow. Reconnect to restore the match.');
        continue;
      }
      const metadata = {
        code: room.code, mode: room.mode, creator: room.creator, status: room.status, you: session.slot,
        slots: room.slots.map((slot, i) => ({
          controller: slot.controller, hero: slot.hero, name: slot.name, team: slot.team, ready: slot.ready, difficulty: slot.difficulty || 'normal',
          connected: this.sockets(room.code).some(([, s]) => s.slot === i),
        })),
        paused: this.paused(runtime), missing: this.missing(runtime), fault: runtime.fault, recovered: runtime.recovered,
      };
      send(socket, room.game ? { type: 'state', room: metadata, state: snapshot(room.game, session.slot), needsSync: !session.synced } : { type: 'lobby', room: metadata });
    }
  }
  receive(socket, raw) {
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
      if (['create', 'join', 'resume'].includes(message.type)) {
        if (session.code) { refuse(socket, 'Already in a room. Leave before changing rooms.'); return; }
        this.enter(socket, session, message); return;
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
        this.rooms.delete(room.code); return;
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
        if ((target.controller === 'human') !== (message.controller === 'human')) { refuse(socket, 'Human slots must join or leave themselves.'); return; }
        target.team = message.team;
        if (target.controller !== 'human' && message.difficulty) target.difficulty = message.difficulty;
        if (target.controller !== 'human') Object.assign(target, { controller: message.controller, hero: message.hero, name: message.controller === 'ai' ? `Computer ${message.slot + 1}` : 'Open slot', ready: false });
        room.slots.forEach(s => { s.ready = false; });
      } else if (message.type === 'start') {
        if (session.slot !== room.creator) { refuse(socket, 'Only the creator can start.'); return; }
        if (room.slots.some(s => s.controller === 'open' || (s.controller === 'human' && !s.ready))) { refuse(socket, 'Fill every slot and have all human players ready.'); return; }
        if (room.slots.some((s, i) => s.controller === 'human' && !this.sockets(room.code).some(([, peer]) => peer.slot === i))) { refuse(socket, 'All humans must be connected.'); return; }
        const counts = room.slots.reduce((map, s) => map.set(s.team, (map.get(s.team) || 0) + 1), new Map());
        if ((room.mode === 'ffa' && counts.size !== 3) || (room.mode === 'teams' && counts.size !== 2)) { refuse(socket, 'Use three distinct teams for FFA or two teams for 2v1.'); return; }
        room.game = createGame(room.slots, randomBytes(4).readUInt32LE());
        room.status = 'running';
        this.sockets(room.code).forEach(([, peer]) => { peer.synced = false; });
      }
      this.save(runtime); this.announce(runtime);
    } catch (error) {
      console.error('Room operation failed:', error.message);
      refuse(socket, 'Server operation failed. Your saved match was not intentionally reset; contact the operator.');
    }
  }
  enter(socket, session, message) {
    let runtime, index;
    if (message.type === 'create') {
      if (!this.store.hasCapacity()) { refuse(socket, 'Match storage is full; contact the operator. Existing saves were not deleted.'); return; }
      let code;
      do { code = randomBytes(3).toString('hex').toUpperCase(); } while (this.store.exists(code));
      const slots = [0, 1, 2].map(i => ({ controller: 'open', name: 'Open slot', hero: 'warden', difficulty: 'easy', team: message.mode === 'teams' ? (i === 0 ? 0 : 1) : i, ready: false, lastSeq: 0 }));
      runtime = { data: { version: VERSION, code, creator: 0, mode: message.mode, slots, status: 'lobby', game: null }, fault: null, recovered: false };
      this.rooms.set(code, runtime); index = 0;
    } else {
      runtime = this.load(message.code);
      if (!runtime) { refuse(socket, 'Room not found. Check the code or server address.', message.type === 'resume' ? 'INVALID_SESSION' : 'ROOM_NOT_FOUND'); return; }
      if (message.type === 'resume') {
        index = runtime.data.slots.findIndex(slot => slot.tokenHash === digest(message.token));
        if (index < 0) { refuse(socket, 'Reconnect credentials are not valid for this room.', 'INVALID_SESSION'); return; }
        if (this.sockets(message.code).some(([, s]) => s.slot === index)) { refuse(socket, 'That player is already connected. Close the other tab or wait for its connection timeout.', 'SLOT_BUSY'); return; }
      } else {
        if (runtime.data.game) { refuse(socket, 'Match already started. Only its original players can reconnect.'); return; }
        index = runtime.data.slots.findIndex(slot => slot.controller === 'open');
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
        stepGame(room.game);
        if (room.game.winner !== null) room.status = 'finished';
        if (room.game.tick % 20 === 0 || room.status === 'finished') this.save(runtime);
        if (room.game.tick % 4 === 0 || runtime.fault || room.status === 'finished') this.announce(runtime);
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
