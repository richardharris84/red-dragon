import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server/index.js';
import { MatchStore } from '../server/store.js';

const apps = [], clients = [], dirs = [];
afterEach(async () => {
  clients.splice(0).forEach(client => client.socket.terminate());
  for (const app of apps.splice(0)) await app.close();
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});
async function server(options = {}) {
  const app = await startServer({ port: 0, database: ':memory:', autoTick: false, ...options });
  apps.push(app); return app;
}
async function client(app) {
  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`, { origin: 'http://localhost:5173' });
  const messages = [], waiting = [];
  socket.on('message', raw => {
    const value = JSON.parse(raw);
    messages.push(value);
    for (const waiter of [...waiting]) if (waiter.predicate(value)) {
      waiting.splice(waiting.indexOf(waiter), 1); clearTimeout(waiter.timer); waiter.resolve(value);
    }
  });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  const result = {
    socket, messages, send: message => socket.send(JSON.stringify(message)),
    wait: predicate => {
      const found = messages.find(predicate);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: null };
        waiter.timer = setTimeout(() => { waiting.splice(waiting.indexOf(waiter), 1); reject(new Error('Timed out waiting for server message')); }, 5000);
        waiting.push(waiter);
      });
    },
  };
  clients.push(result); return result;
}
async function room(app, mode = 'ffa') {
  const host = await client(app);
  host.send({ type: 'create', name: 'Host', hero: 'warden', mode });
  const session = await host.wait(m => m.type === 'session');
  return { host, session, runtime: app.service.rooms.get(session.code) };
}
async function startSolo(app, mode = 'ffa') {
  const setup = await room(app, mode), { host, runtime } = setup;
  for (const slot of [1, 2]) {
    host.send({ type: 'configure', slot, controller: 'ai', hero: 'mage', team: mode === 'ffa' ? slot : 1 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[slot].controller === 'ai');
  }
  host.send({ type: 'ready', ready: true });
  await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
  host.send({ type: 'start' });
  const state = await host.wait(m => m.type === 'state');
  host.send({ type: 'synced', tick: state.state.tick });
  await host.wait(m => m.type === 'state' && !m.room.paused);
  return { ...setup, runtime };
}
describe('durable authoritative sessions', () => {
  it.each([['ffa', 3], ['teams', 3], ['ffa', 2], ['teams', 2]])('runs %s with %i humans and pauses for a missing guest', async (mode, humanCount) => {
    const app = await server(), { host, session, runtime } = await room(app, mode);
    const humans = [host], credentials = [session];
    for (let i = 1; i < humanCount; i++) {
      const peer = await client(app); humans.push(peer);
      peer.send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: i === 1 ? 'mage' : 'tide' });
      credentials.push(await peer.wait(m => m.type === 'session'));
    }
    if (humanCount === 2) {
      host.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'tide', team: mode === 'ffa' ? 2 : 1 });
      await host.wait(m => m.type === 'lobby' && m.room.slots[2].controller === 'ai');
    }
    for (const [i, human] of humans.entries()) {
      human.send({ type: 'ready', ready: true });
      await human.wait(m => m.type === 'lobby' && m.room.slots[i].ready);
    }
    host.send({ type: 'start' });
    for (const human of humans) {
      const initial = await human.wait(m => m.type === 'state');
      human.send({ type: 'synced', tick: initial.state.tick });
    }
    await host.wait(m => m.type === 'state' && !m.room.paused);
    app.service.tick(); expect(runtime.data.game.tick).toBe(1);
    const guest = humans[1];
    const serverSocket = [...app.service.sessions].find(([, connection]) => connection.code === session.code && connection.slot === 1)[0];
    const closed = new Promise(resolve => serverSocket.once('close', resolve));
    guest.socket.close(); await closed;
    for (let i = 0; i < 50; i++) app.service.tick();
    expect(runtime.data.game.tick).toBe(1);
    expect(runtime.data.slots[1].controller).toBe('human');
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: credentials[1].token });
    const restored = await returning.wait(m => m.type === 'state');
    returning.send({ type: 'synced', tick: restored.state.tick });
    await returning.wait(m => m.type === 'state' && !m.room.paused);
    app.service.tick(); expect(runtime.data.game.tick).toBe(2);
  });
  it.each(['ffa', 'teams'])('starts %s with AI and rejects stale commands', async mode => {
    const app = await server(), { host, runtime } = await startSolo(app, mode);
    for (let i = 0; i < 25; i++) app.service.tick();
    expect(runtime.data.game.tick).toBe(25);
    const hero = runtime.data.game.entities.find(e => e.owner === 0 && e.kind === 'hero');
    const command = { type: 'command', seq: 1, command: { action: 'move', ids: [hero.id], point: { x: 48, z: 25 } } };
    host.send(command);
    expect((await host.wait(m => m.type === 'ack' && m.seq === 1)).ok).toBe(true);
    host.send({ type: 'command', seq: 2, command: { action: 'move', ids: [999999], point: { x: 48, z: 25 } } });
    expect((await host.wait(m => m.type === 'ack' && m.seq === 2)).ok).toBe(false);
    host.send(command);
    await host.wait(m => m.type === 'error' && m.message.includes('stale'));
    expect(runtime.data.slots[0].lastSeq).toBe(2);
  });
  it('reserves disconnected humans indefinitely and restores every system from SQLite', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-test-')); dirs.push(dir);
    const path = join(dir, 'matches.sqlite');
    let app = await server({ database: path });
    const { host, session, runtime } = await startSolo(app);
    for (let i = 0; i < 25; i++) app.service.tick();
    const game = runtime.data.game, hero = game.entities.find(e => e.kind === 'hero' && e.owner === 0);
    hero.inventory = ['edge', 'salve']; hero.skills = [1, 1, 1, 0]; hero.level = 4;
    hero.cds[0] = 3; hero.order = { action: 'move', point: { x: 48, z: 25 } };
    const keep = game.entities.find(e => e.kind === 'keep' && e.owner === 0);
    keep.queue.push({ kind: 'worker', time: 6, remaining: 3 });
    game.items.push({ id: game.nextId++, kind: 'boots', x: 48, z: 30 });
    const serverSocket = [...app.service.sessions].find(([, connection]) => connection.code === session.code)[0];
    const disconnected = new Promise(resolve => serverSocket.once('close', resolve));
    host.socket.close();
    await disconnected;
    const saved = app.store.load(session.code);
    expect(saved.slots[1].difficulty).toBe('easy');
    expect(saved.game.players[1].difficulty).toBe('easy');
    expect(saved.game.tick).toBe(25);
    expect(saved.slots[0].controller).toBe('human');
    for (let i = 0; i < 5000; i++) app.service.tick();
    expect(app.store.load(session.code).game).toEqual(saved.game);
    await app.close(); apps.splice(apps.indexOf(app), 1);
    app = await server({ database: path });
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: session.token });
    const restored = await returning.wait(m => m.type === 'state');
    expect(restored.room.paused).toBe(true);
    expect(restored.room.recovered).toBe(true);
    const restoredGame = app.service.rooms.get(session.code).data.game;
    expect(restoredGame).toEqual(saved.game);
    for (let i = 0; i < 50; i++) app.service.tick();
    expect(restoredGame.tick).toBe(25);
    returning.send({ type: 'synced', tick: 25 });
    await returning.wait(m => m.type === 'state' && !m.room.paused);
    app.service.tick(); expect(restoredGame.tick).toBe(26);
  });
  it('does not admit invalid tokens or duplicate slot connections', async () => {
    const app = await server(), { session } = await room(app);
    const bad = await client(app);
    bad.send({ type: 'resume', code: session.code, token: 'x'.repeat(64) });
    await bad.wait(m => m.type === 'error' && m.message.includes('credentials'));
    const duplicate = await client(app);
    duplicate.send({ type: 'resume', code: session.code, token: session.token });
    await duplicate.wait(m => m.type === 'error' && m.message.includes('already connected'));
  });
  it('defaults new AI to Easy, validates creator-only difficulty changes, and clears readiness', async () => {
    const app = await server(), { host, session, runtime } = await room(app);
    expect(runtime.data.slots[2].difficulty).toBe('easy');
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.type === 'session');
    guest.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'warden', team: 2, difficulty: 'normal' });
    await guest.wait(m => m.type === 'error' && m.message.includes('creator'));
    expect(runtime.data.slots[2].difficulty).toBe('easy');
    host.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
    host.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'warden', team: 2, difficulty: 'normal' });
    await host.wait(m => m.type === 'lobby' && m.room.slots[2].difficulty === 'normal');
    expect(runtime.data.slots[0].ready).toBe(false);
    expect(app.store.load(session.code).slots[2].difficulty).toBe('normal');
    host.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'warden', team: 2, difficulty: 'impossible' });
    await host.wait(m => m.type === 'error' && m.message.includes('Invalid message'));
    expect(runtime.data.slots[2].difficulty).toBe('normal');
  });
  it('keeps old saved slots Normal when difficulty is absent', async () => {
    const app = await server(), { host, runtime } = await room(app);
    delete runtime.data.slots[1].difficulty;
    host.send({ type: 'configure', slot: 1, controller: 'ai', hero: 'mage', team: 1 });
    const lobby = await host.wait(m => m.type === 'lobby' && m.room.slots[1].controller === 'ai');
    expect(lobby.room.slots[1].difficulty).toBe('normal');
    expect(runtime.data.slots[1].difficulty).toBeUndefined();
  });
  it('halts and reports a checkpoint failure instead of claiming durability', async () => {
    const app = await server(), { host, runtime } = await startSolo(app);
    const save = app.store.save.bind(app.store);
    app.store.save = () => { throw new Error('test disk full'); };
    for (let i = 0; i < 25; i++) app.service.tick();
    expect(runtime.data.game.tick).toBe(20);
    expect(runtime.fault).toMatch(/Checkpoint failed/);
    await host.wait(m => m.type === 'state' && m.room.fault);
    app.store.save = save;
  });
  it('bounds storage without deleting paused matches', () => {
    const store = new MatchStore(':memory:', 1);
    store.save({ version: 1, code: 'AAAAAA' });
    expect(() => store.save({ version: 1, code: 'BBBBBB' })).toThrow(/full/);
    expect(store.load('AAAAAA').code).toBe('AAAAAA');
    store.close();
  });
});
