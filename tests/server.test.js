import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../server/index.js';
import { MatchStore } from '../server/store.js';
import { MatchMetrics } from '../server/match-metrics.js';
import { VERSION } from '../shared/content.js';
import { unpackFog } from '../shared/fog.js';
import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { GameService, scheduleTicks } from '../server/service.js';
import { CheckpointWriter } from '../server/checkpoint-writer.js';

const apps = [], clients = [], dirs = [];
afterEach(async () => {
  clients.splice(0).forEach(client => client.socket.terminate());
  for (const app of apps.splice(0)) await app.close();
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});
async function server(options = {}) {
  const app = await startServer({ port: 0, database: ':memory:', autoTick: false, matchMetrics: new MatchMetrics({}), ...options });
  apps.push(app); return app;
}
async function client(app, options = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`, { origin: 'http://localhost:5173', ...options });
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
async function prepareSolo(app, mode = 'ffa') {
  const setup = await room(app, mode), { host, runtime } = setup;
  for (const slot of [1, 2]) {
    host.send({ type: 'configure', slot, controller: 'ai', hero: 'mage', team: mode === 'ffa' ? slot : 1 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[slot].controller === 'ai');
  }
  host.send({ type: 'ready', ready: true });
  await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
  return { ...setup, runtime };
}
async function startSolo(app, mode = 'ffa') {
  const setup = await prepareSolo(app, mode), { host } = setup;
  host.send({ type: 'start' });
  const state = await host.wait(m => m.type === 'state');
  host.send({ type: 'synced', tick: state.state.tick });
  await host.wait(m => m.type === 'state' && !m.room.paused);
  return setup;
}
it('reports checkpoint worker startup failure and shuts it down', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-dragon-worker-test-')); dirs.push(dir);
  const onFailure = vi.fn();
  const writer = new CheckpointWriter(join(dir, 'missing', 'matches.sqlite'), onFailure);
  await expect(writer.ready).rejects.toThrow();
  expect(onFailure).toHaveBeenCalledOnce();
  await expect(writer.close()).rejects.toThrow();
});
it('starts the checkpoint worker when the server is launched with --input-type', () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-dragon-worker-test-')); dirs.push(dir);
  const path = join(dir, 'matches.sqlite'), store = new MatchStore(path);
  try {
    const code = `import { CheckpointWriter } from './server/checkpoint-writer.js';
      const writer = new CheckpointWriter(${JSON.stringify(path)}, error => console.error(error));
      await writer.ready; await writer.close();`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: process.cwd(), encoding: 'utf8', timeout: 10_000 });
    expect(child.error).toBeUndefined();
    expect(child.stderr).toBe('');
    expect(child.status).toBe(0);
  } finally { store.close(); }
});
it('keeps temporary SQLite checkpoints on their owning connection', async () => {
  const app = await server({ database: '' });
  const { session } = await startSolo(app);
  expect(app.service.checkpointWriter).toBeUndefined();
  for (let i = 0; i < 20; i++) app.service.tick();
  expect(app.store.load(session.code).game.tick).toBe(20);
});
it('rejects invalid legacy exploration values instead of coercing them', async () => {
  const app = await server(), { session } = await startSolo(app);
  const saved = JSON.parse(app.store.db.prepare('SELECT data FROM rooms WHERE code = ?').get(session.code).data);
  saved.game.explored[0][0] = 256;
  app.store.db.prepare('UPDATE rooms SET data = ? WHERE code = ?').run(JSON.stringify(saved), session.code);
  expect(() => app.store.load(session.code)).toThrow('Invalid saved exploration grid.');
});
it('sends one War Room email after creation and keeps room creation successful if delivery fails', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const roomCreated = vi.fn(async () => { throw new Error('SMTP unavailable'); });
    const app = await server({ warRoomNotifier: { roomCreated } });
    const created = await room(app);
    expect(roomCreated).toHaveBeenCalledWith({ code: created.session.code, roomName: "Host's room", commanderName: 'Host', ip: '127.0.0.1' });
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith(
      `War Room email notification failed for ${created.session.code}: SMTP unavailable`,
    ));

    const guest = await client(app);
    guest.send({ type: 'join', code: created.session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(message => message.type === 'session');
    expect(roomCreated).toHaveBeenCalledTimes(1);
  } finally {
    logged.mockRestore();
  }
});
it('X and email failures remain independent and do not prevent creation, joining or resuming', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const roomCreated = vi.fn(async () => { throw new Error('X unavailable'); });
  const email = vi.fn(async () => { throw new Error('SMTP unavailable'); });
  try {
    const app = await server({ xWarRoomNotifier: { roomCreated }, warRoomNotifier: { roomCreated: email } });
    const created = await room(app);
    expect(roomCreated).toHaveBeenCalledWith({
      roomName: "Host's room", commanderName: 'Host', createdAt: expect.any(Number),
    });
    expect(email).toHaveBeenCalledOnce();
    const guest = await client(app);
    guest.send({ type: 'join', code: created.session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(message => message.type === 'session');
    created.host.socket.terminate();
    await vi.waitFor(() => expect([...app.service.sessions.values()].some(s => s.slot === 0)).toBe(false));
    const resumed = await client(app);
    resumed.send({ type: 'resume', code: created.session.code, token: created.session.token });
    await resumed.wait(message => message.type === 'session');
    expect(roomCreated).toHaveBeenCalledOnce();
    expect(email).toHaveBeenCalledOnce();
    expect(logged).toHaveBeenCalledWith('War Room X notification failed; room creation remains successful.');
  } finally { logged.mockRestore(); }
});
it('X skips password-protected rooms and failed saves while email remains enabled', async () => {
  const roomCreated = vi.fn(async () => {}), email = vi.fn(async () => {});
  const app = await server({ xWarRoomNotifier: { roomCreated }, warRoomNotifier: { roomCreated: email } });
  const host = await client(app);
  host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', password: 'private-password' });
  await host.wait(message => message.type === 'session');
  expect(roomCreated).not.toHaveBeenCalled();
  expect(email).toHaveBeenCalledOnce();
  const save = vi.spyOn(app.service, 'save').mockReturnValue(false);
  try {
    const failing = await client(app);
    failing.send({ type: 'create', name: 'Guest', hero: 'mage', mode: 'ffa' });
    await failing.wait(message => message.type === 'error');
    expect(roomCreated).not.toHaveBeenCalled();
    expect(email).toHaveBeenCalledOnce();
  } finally { save.mockRestore(); }
});
it('X requests do not hold up room creation while the provider is slow', async () => {
  let finish;
  const roomCreated = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const app = await server({ xWarRoomNotifier: { roomCreated } });
  const created = await room(app);
  expect(created.session.code).toBeTruthy();
  expect(roomCreated).toHaveBeenCalledOnce();
  finish();
});
describe('verified room admission', () => {
  const turnstile = fetcher => ({
    enabled: true, secret: 'test-secret-not-a-credential', hostnames: ['dragonisles.app'], fetcher, fallback: 'off',
  });
  const verified = action => new Response(JSON.stringify({ success: true, hostname: 'dragonisles.app', action }));
  const create = { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' };

  it('rejects direct unverified creation and joining while keeping listing and resume independent', async () => {
    const fetcher = vi.fn(async (_url, request) => verified(JSON.parse(request.body).response.startsWith('join') ? 'join' : 'create'));
    const app = await server({ turnstile: turnstile(fetcher) }), host = await client(app);
    expect((await host.wait(m => m.type === 'hello')).features).toContain('turnstile-v1');
    host.send(create);
    await host.wait(m => m.code === 'VERIFICATION_REQUIRED');
    expect(app.service.rooms.size).toBe(0);
    host.send({ ...create, verificationToken: 'create-token' });
    const session = await host.wait(m => m.type === 'session');
    const guest = await client(app);
    guest.send({ type: 'list' });
    expect((await guest.wait(m => m.type === 'rooms')).rooms).toHaveLength(1);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.code === 'VERIFICATION_REQUIRED');
    expect(app.service.rooms.get(session.code).data.slots.filter(s => s.controller === 'human')).toHaveLength(1);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage', verificationToken: 'join-token' });
    await guest.wait(m => m.type === 'session');
    host.socket.terminate();
    await vi.waitFor(() => expect([...app.service.sessions.values()].some(s => s.slot === 0)).toBe(false));
    const resumed = await client(app);
    resumed.send({ type: 'resume', code: session.code, token: session.token });
    await resumed.wait(m => m.type === 'session');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('admits a token-less creation with a warning when the backup path is enabled', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = await server({ turnstile: { ...turnstile(vi.fn()), fallback: 'limited' } }), host = await client(app);
    expect((await host.wait(m => m.type === 'hello')).features).toContain('turnstile-fallback-v1');
    host.send(create);
    const notice = await host.wait(m => m.type === 'warning' && m.code === 'VERIFICATION_DEGRADED');
    await host.wait(m => m.type === 'session');
    expect(warn).toHaveBeenCalledWith(notice.message);
    vi.restoreAllMocks();
  });

  it('does not create rooms for sockets that disconnect during verification', async () => {
    let complete;
    const fetcher = vi.fn(() => new Promise(resolve => { complete = resolve; }));
    const app = await server({ turnstile: turnstile(fetcher) }), host = await client(app);
    host.send({ ...create, verificationToken: 'pending-token' });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(app.service.rooms.size).toBe(0);
    host.send({ ...create, verificationToken: 'another-token' });
    await host.wait(m => m.type === 'error' && m.message.includes('already in progress'));
    host.socket.terminate();
    await vi.waitFor(() => expect(app.service.sessions.size).toBe(0));
    complete(verified('create'));
    await new Promise(resolve => setImmediate(resolve));
    expect(app.service.rooms.size).toBe(0);
  });

  it('allows provider-outage admission with a visible warning but retains normal room validation', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = await server({ turnstile: turnstile(async () => new Response('', { status: 503 })) });
    const host = await client(app);
    host.send({ ...create, verificationToken: 'outage-token' });
    await host.wait(m => m.type === 'warning' && m.code === 'VERIFICATION_DEGRADED');
    const session = await host.wait(m => m.type === 'session');
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage', verificationToken: 'different-token' });
    await guest.wait(m => m.type === 'session');
    vi.restoreAllMocks();
  });
});
describe('durable authoritative sessions', () => {
  it('persists race choices and prevents older clients from joining Elf rooms', async () => {
    const app = await server(), { host, session, runtime } = await room(app);
    host.send({ type: 'clientFeatures', races: true });
    host.send({ type: 'profile', name: 'Host', hero: 'warden', race: 'elf' });
    await host.wait(message => message.type === 'lobby' && message.room.slots[0].race === 'elf');
    expect(app.store.load(session.code).slots[0].race).toBe('elf');

    const old = await client(app);
    old.send({ type: 'join', code: session.code, name: 'Old', hero: 'warden' });
    await old.wait(message => message.type === 'error' && message.message.includes('Update your game'));
    expect(runtime.data.slots.filter(slot => slot.controller === 'human')).toHaveLength(1);

    const guest = await client(app);
    guest.send({ type: 'clientFeatures', races: true });
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(message => message.type === 'lobby' && message.room.slots[0].race === 'elf');
    expect(runtime.data.slots[1].race || 'human').toBe('human');
    host.send({ type: 'profile', name: 'Host', hero: 'mage' });
    await host.wait(message => message.type === 'lobby' && message.room.slots[0].hero === 'mage');
    expect(runtime.data.slots[0].race).toBe('elf');
  });
  it('restricts and persists fantasy map selection and blocks incompatible clients', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'clientFeatures', races: true, fantasyMap: true });
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(message => message.type === 'session');
    host.send({ type: 'mapChoice', map: 'fantasy' });
    await host.wait(message => message.type === 'lobby' && message.room.mapKind === 'fantasy');
    expect(app.store.load(session.code).mapKind).toBe('fantasy');
    const old = await client(app);
    old.send({ type: 'join', code: session.code, name: 'Old', hero: 'warden' });
    await old.wait(message => message.type === 'error' && message.message.includes('fantasy map'));
    const guest = await client(app);
    guest.send({ type: 'clientFeatures', races: true, fantasyMap: true });
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(message => message.type === 'lobby' && message.room.mapKind === 'fantasy');
    guest.send({ type: 'mapChoice', map: 'islands' });
    await guest.wait(message => message.type === 'error' && message.message.includes('Only the host'));
  });
  it('corrects timer drift without replaying missed ticks and stops cleanly', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const tick = vi.fn(), stop = scheduleTicks(tick);
    try {
      now = 49;
      vi.advanceTimersByTime(50);
      expect(tick).not.toHaveBeenCalled();
      now = 65;
      vi.advanceTimersByTime(1);
      expect(tick).toHaveBeenCalledTimes(1);
      now = 100;
      vi.advanceTimersByTime(34);
      expect(tick).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(tick).toHaveBeenCalledTimes(2);
      now = 225;
      vi.advanceTimersByTime(50);
      expect(tick).toHaveBeenCalledTimes(3);
      vi.advanceTimersByTime(49);
      expect(tick).toHaveBeenCalledTimes(3);
      now = 275;
      vi.advanceTimersByTime(1);
      expect(tick).toHaveBeenCalledTimes(4);
      stop();
      now = 1000;
      vi.advanceTimersByTime(1000);
      expect(tick).toHaveBeenCalledTimes(4);
    } finally { stop(); clock.mockRestore(); vi.useRealTimers(); }
  });
  it('does not reschedule a tick timer stopped by its callback', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const clock = vi.spyOn(performance, 'now').mockReturnValue(50);
    const tick = vi.fn(() => stop()), stop = scheduleTicks(tick);
    try {
      clock.mockReturnValue(100);
      vi.advanceTimersByTime(50);
      expect(tick).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { stop(); clock.mockRestore(); vi.useRealTimers(); }
  });
  it('expires only lobbies empty for a continuous 15 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const socket = () => {
      const peer = new EventEmitter();
      Object.assign(peer, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(peer);
      return peer;
    };
    const send = (peer, message) => service.receive(peer, JSON.stringify(message));
    const windowMs = 15 * 60 * 1000;
    try {
      const host = socket();
      await send(host, { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' });
      const credentials = host.send.mock.calls.map(([value]) => JSON.parse(value)).find(value => value.type === 'session');
      const guest = socket();
      await send(guest, { type: 'join', code: credentials.code, name: 'Guest', hero: 'mage' });
      service.disconnect(host);
      vi.setSystemTime(Date.now() + windowMs * 2);
      service.expireLobbies();
      expect(store.exists(credentials.code)).toBe(true);

      service.disconnect(guest);
      const disconnected = Date.now();
      vi.setSystemTime(disconnected + windowMs - 1);
      const browser = socket();
      await send(browser, { type: 'list' });
      expect(store.exists(credentials.code)).toBe(true);
      const returning = socket();
      await send(returning, { type: 'resume', code: credentials.code, token: credentials.token });
      vi.setSystemTime(disconnected + windowMs * 2);
      service.expireLobbies();
      expect(store.exists(credentials.code)).toBe(true);

      service.disconnect(returning);
      const lastDisconnect = Date.now();
      vi.setSystemTime(lastDisconnect + windowMs);
      await send(browser, { type: 'list' });
      expect(store.exists(credentials.code)).toBe(false);
      const listing = browser.send.mock.calls.map(([value]) => JSON.parse(value)).filter(value => value.type === 'rooms').at(-1);
      expect(listing.rooms.some(room => room.code === credentials.code)).toBe(false);
    } finally { service.close(); store.close(); vi.useRealTimers(); }
  });

  it('preserves disconnected deadlines across restarts and gives unknown lobbies a fresh window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const store = new MatchStore(':memory:');
    const windowMs = 15 * 60 * 1000;
    let service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const socket = () => {
      const peer = new EventEmitter();
      Object.assign(peer, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(peer);
      return peer;
    };
    try {
      const empty = socket(), connected = socket();
      await service.receive(empty, JSON.stringify({ type: 'create', name: 'Empty', hero: 'warden', mode: 'ffa' }));
      await service.receive(connected, JSON.stringify({ type: 'create', name: 'Connected', hero: 'warden', mode: 'ffa' }));
      const emptyCode = service.sessions.get(empty).code, connectedCode = service.sessions.get(connected).code;
      service.disconnect(empty);
      const disconnected = Date.now();
      service.close();
      vi.setSystemTime(disconnected + windowMs - 1);
      service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
      expect(store.load(emptyCode).emptySince).toBe(disconnected);
      expect(store.load(connectedCode).emptySince).toBe(Date.now());
      vi.setSystemTime(disconnected + windowMs);
      service.expireLobbies();
      expect(store.exists(emptyCode)).toBe(false);
      expect(store.exists(connectedCode)).toBe(true);
      vi.setSystemTime(disconnected + windowMs * 2 - 1);
      service.expireLobbies();
      expect(store.exists(connectedCode)).toBe(false);
    } finally { service.close(); store.close(); vi.useRealTimers(); }
  });

  it('runs expiry automatically without deleting matches or faulted rooms', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 0, 2));
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const old = Date.now() - 15 * 60 * 1000;
    try {
      const lobby = code => ({ version: VERSION, code, status: 'lobby', game: null, emptySince: old });
      store.save(lobby('EMPTY'));
      store.save({ ...lobby('MATCH'), status: 'running' });
      store.save(lobby('FAULT'));
      service.rooms.set('FAULT', { data: lobby('FAULT'), fault: 'Checkpoint failed' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.exists('EMPTY')).toBe(false);
      expect(store.exists('MATCH')).toBe(true);
      expect(store.exists('FAULT')).toBe(true);
    } finally { service.close(); store.close(); vi.useRealTimers(); }
  });

  it('rejects profane commander and war room names at every server entry point', async () => {
    const app = await server(), host = await client(app), guest = await client(app);
    host.send({ type: 'create', name: 'fuck', hero: 'warden', mode: 'ffa', multi: true });
    await host.wait(m => m.type === 'error' && m.code === 'INVALID_NAME');
    host.send({ type: 'create', name: 'Host', roomName: 'f.u.c.k', hero: 'warden', mode: 'ffa', multi: true });
    await host.wait(m => m.type === 'error' && m.code === 'INVALID_NAME' && host.messages.filter(v => v.code === 'INVALID_NAME').length === 2);
    host.send({ type: 'create', name: 'Host', roomName: 'Clean room', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    guest.send({ type: 'join', code: session.code, name: 'fuck', hero: 'mage' });
    await guest.wait(m => m.type === 'error' && m.code === 'INVALID_NAME');
    host.send({ type: 'profile', name: 'fuck', hero: 'mage' });
    await host.wait(m => m.type === 'error' && m.code === 'INVALID_NAME' && host.messages.filter(v => v.code === 'INVALID_NAME').length === 3);
    expect(app.store.load(session.code).slots[0].name).toBe('Host');
  });
  it('starts the authoritative countdown only while eligible, resetting on changes and handling the queue', async () => {
    vi.useFakeTimers();
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const socket = () => {
      const peer = new EventEmitter();
      Object.assign(peer, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(peer);
      return peer;
    };
    const send = (peer, message) => service.receive(peer, JSON.stringify(message));
    try {
      const host = socket();
      await send(host, { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
      const code = service.sessions.get(host).code, runtime = service.rooms.get(code);
      expect(runtime.countdownDeadline - Date.now()).toBe(120_000);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(runtime.data.game).toBeNull();
      const guest = socket();
      await send(guest, { type: 'join', code, name: 'Guest', hero: 'mage' });
      expect(runtime.countdownDeadline).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(runtime.data.game).toBeNull();
      await send(guest, { type: 'ready', ready: true });
      expect(runtime.countdownDeadline - Date.now()).toBe(120_000);
      await vi.advanceTimersByTimeAsync(30_000);
      await send(guest, { type: 'ready', ready: false });
      expect(runtime.countdownDeadline).toBeUndefined();
      await send(guest, { type: 'ready', ready: true });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runtime.data.game).toBeNull();
      await vi.advanceTimersByTimeAsync(59_999);
      expect(runtime.data.game).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(runtime.data.status).toBe('running');
      expect(runtime.data.slots[0].ready).toBe(false);
      const second = socket();
      await send(second, { type: 'create', name: 'Other', hero: 'warden', mode: 'ffa', multi: true });
      const queued = service.rooms.get(service.sessions.get(second).code);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(service.queue).toEqual([queued.data.code]);
      await send(second, { type: 'cancelQueue' });
      expect(queued.countdownDeadline).toBeUndefined();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(queued.data.game).toBeNull();
      await send(second, { type: 'computerRatio', computersPerHuman: 2 });
      expect(queued.countdownDeadline - Date.now()).toBe(120_000);
    } finally {
      service.close(); store.close(); vi.useRealTimers();
    }
  });
  it('starts a full island room 120 seconds after the last join without waiting for readiness', async () => {
    vi.useFakeTimers();
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const socket = () => {
      const peer = new EventEmitter();
      Object.assign(peer, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(peer);
      return peer;
    };
    const send = (peer, message) => service.receive(peer, JSON.stringify(message));
    try {
      const host = socket();
      await send(host, { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
      const code = service.sessions.get(host).code, runtime = service.rooms.get(code);
      await vi.advanceTimersByTimeAsync(30_000);
      const guests = [];
      for (let i = 1; i < 4; i++) {
        const guest = socket(); guests.push(guest);
        await send(guest, { type: 'join', code, name: `Guest ${i}`, hero: 'mage' });
        if (i < 3) expect(runtime.countdownDeadline).toBeUndefined();
        if (i === 1) {
          await send(guest, { type: 'ready', ready: true });
          expect(runtime.countdownDeadline - Date.now()).toBe(120_000);
          await vi.advanceTimersByTimeAsync(30_000);
        }
      }
      expect(runtime.countdownDeadline - Date.now()).toBe(120_000);
      await vi.advanceTimersByTimeAsync(30_000);
      const deadline = runtime.countdownDeadline;
      await send(guests[0], { type: 'ready', ready: true });
      await send(guests[0], { type: 'ready', ready: false });
      expect(runtime.countdownDeadline).toBe(deadline);
      await vi.advanceTimersByTimeAsync(89_999);
      expect(runtime.data.game).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(runtime.data.status).toBe('running');
      expect(runtime.data.game.players).toHaveLength(8);
    } finally {
      service.close(); store.close(); vi.useRealTimers();
    }
  });
  it('enforces four humans, reports lobby capacity, and preserves legacy reconnects', async () => {
    const app = await server(), host = await client(app), humans = [host];
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    for (let i = 1; i < 4; i++) {
      const peer = await client(app); humans.push(peer);
      peer.send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: 'mage' });
      expect((await peer.wait(m => m.type === 'session')).slot).toBe(i);
    }
    const extra = await client(app);
    extra.send({ type: 'list' });
    const listing = await extra.wait(m => m.type === 'rooms');
    expect(listing.rooms.find(room => room.code === session.code)).toMatchObject({ humans: 4, capacity: 4 });
    extra.send({ type: 'join', code: session.code, name: 'Extra', hero: 'mage' });
    await extra.wait(m => m.type === 'error' && m.message === 'Room is full.');
    host.send({ type: 'configure', slot: 4, controller: 'open', hero: 'warden', team: 4 });
    await host.wait(m => m.type === 'error' && m.message.includes('no longer available'));

    const runtime = app.service.rooms.get(session.code), token = 'a'.repeat(64);
    Object.assign(runtime.data.slots[4], {
      controller: 'human', name: 'Legacy', hero: 'mage',
      tokenHash: createHash('sha256').update(token).digest('hex'),
    });
    app.store.save(runtime.data);
    extra.send({ type: 'resume', code: session.code, token });
    expect((await extra.wait(m => m.type === 'session')).slot).toBe(4);
    host.send({ type: 'start' });
    await host.wait(m => m.type === 'error' && m.message.includes('At most 4 humans'));
    expect(runtime.data.game).toBeNull();
    extra.send({ type: 'leave' });
    await extra.wait(m => m.type === 'left');
    host.send({ type: 'computerRatio', computersPerHuman: 2 });
    await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 2);
    host.send({ type: 'start' });
    const state = await host.wait(m => m.type === 'state');
    expect(state.state.players).toHaveLength(12);
    expect(state.state.players.filter(player => player.controller === 'human')).toHaveLength(4);
  });
  it('lets the host start or queue an island match with unready connected guests', async () => {
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, heartbeatMs: 1_000_000 });
    const socket = () => {
      const peer = new EventEmitter();
      Object.assign(peer, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(peer);
      return peer;
    };
    const send = (peer, message) => service.receive(peer, JSON.stringify(message));
    try {
      const firstHost = socket(), firstGuest = socket();
      await send(firstHost, { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
      const first = service.rooms.get(service.sessions.get(firstHost).code);
      await send(firstGuest, { type: 'join', code: first.data.code, name: 'Guest', hero: 'mage' });
      await send(firstHost, { type: 'start' });
      expect(first.data.status).toBe('running');
      const nextHost = socket(), nextGuest = socket();
      await send(nextHost, { type: 'create', name: 'Other', hero: 'warden', mode: 'ffa', multi: true });
      const next = service.rooms.get(service.sessions.get(nextHost).code);
      await send(nextGuest, { type: 'join', code: next.data.code, name: 'Guest', hero: 'mage' });
      await send(nextHost, { type: 'start' });
      expect(service.queue).toEqual([next.data.code]);
      service.endRoom(first, 'Test match ended.');
      expect(next.data.status).toBe('running');
    } finally {
      service.close(); store.close();
    }
  });
  it('negotiates compact fog per client while preserving legacy snapshots', async () => {
    const app = await server(), host = await client(app, { perMessageDeflate: false }), guest = await client(app);
    expect(host.socket.extensions).toBe('');
    expect(guest.socket.extensions).toContain('permessage-deflate');
    const hello = await guest.wait(m => m.type === 'hello');
    expect(hello.features).toContain('fog-rle-v1');
    expect(hello.features).toContain('state-delta-v1');
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.type === 'session');
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'start' });
    const firstHost = await host.wait(m => m.type === 'state');
    const firstGuest = await guest.wait(m => m.type === 'state');
    expect(firstHost.state.fogPacked.startsWith('~')).toBe(false);
    expect(firstGuest.state.fogPacked.startsWith('~')).toBe(false);
    host.send({ type: 'synced', tick: firstHost.state.tick });
    guest.send({ type: 'synced', tick: firstGuest.state.tick, fogRle: true });
    const legacy = await host.wait(m => m.type === 'state' && !m.needsSync);
    const compact = await guest.wait(m => m.type === 'state' && !m.needsSync && m.state.fogPacked.startsWith('~'));
    const cells = compact.state.map.width * compact.state.map.height / 4;
    expect(legacy.state.fogPacked.startsWith('~')).toBe(false);
    expect(compact.state.fogPacked.length).toBeLessThan(firstGuest.state.fogPacked.length / 4);
    expect(unpackFog(compact.state.fogPacked, cells)).toEqual(unpackFog(firstGuest.state.fogPacked, cells));
  });
  it('limits decompressed WebSocket messages and keeps the server available', async () => {
    const app = await server(), peer = await client(app);
    expect(peer.socket.extensions).toContain('permessage-deflate');
    const closed = new Promise(resolve => peer.socket.once('close', resolve));
    peer.send({ type: 'chat', channel: 'all', text: 'x'.repeat(17000) });
    expect(await closed).toBe(1009);
    const next = await client(app);
    next.send({ type: 'list' });
    await next.wait(m => m.type === 'rooms');
  });
  it('rejects oversized command selections and continues accepting valid messages', async () => {
    const app = await server(), peer = await client(app);
    peer.send({ type: 'command', seq: 1, command: { action: 'move', ids: Array(1000).fill(null), point: { x: 1, z: 1 } } });
    await peer.wait(m => m.type === 'error' && m.message === 'Invalid message or unsupported command.');
    peer.send({ type: 'list' });
    await peer.wait(m => m.type === 'rooms');
  });
  it('keeps chat private to authorized recipients across reconnects and team changes', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    const ally = await client(app);
    ally.send({ type: 'join', code: session.code, name: 'Ally', hero: 'mage' });
    const credentials = await ally.wait(m => m.type === 'session');
    host.send({ type: 'configure', slot: 1, controller: 'human', hero: 'mage', team: 0 });
    await ally.wait(m => m.type === 'lobby' && m.room.slots[1].team === 0);
    host.send({ type: 'chat', channel: 'allies', text: 'private plan' });
    await ally.wait(m => m.type === 'chat' && m.entry.text === 'private plan');
    const enemy = await client(app);
    enemy.send({ type: 'join', code: session.code, name: 'Enemy', hero: 'tide' });
    await enemy.wait(m => m.type === 'session');
    expect((await enemy.wait(m => m.type === 'chat-history')).entries).toEqual([]);
    host.send({ type: 'chat', channel: 'allies', text: 'second plan' });
    await ally.wait(m => m.type === 'chat' && m.entry.text === 'second plan');
    enemy.send({ type: 'list' });
    await enemy.wait(m => m.type === 'rooms');
    expect(enemy.messages.some(m => m.type === 'chat' && m.entry.text === 'second plan')).toBe(false);
    const serverSocket = [...app.service.sessions].find(([, s]) => s.code === session.code && s.slot === 1)[0];
    const closed = new Promise(resolve => serverSocket.once('close', resolve));
    ally.socket.close(); await closed;
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: credentials.token });
    const history = await returning.wait(m => m.type === 'chat-history');
    expect(history.entries.map(entry => entry.text)).toEqual(['private plan', 'second plan']);
    host.send({ type: 'configure', slot: 1, controller: 'human', hero: 'mage', team: 2 });
    await returning.wait(m => m.type === 'lobby' && m.room.slots[1].team === 2);
    returning.send({ type: 'chat', channel: 'allies', text: 'new alliance' });
    await enemy.wait(m => m.type === 'chat' && m.entry.text === 'new alliance');
    host.send({ type: 'list' }); await host.wait(m => m.type === 'rooms');
    expect(host.messages.some(m => m.type === 'chat' && m.entry.text === 'new alliance')).toBe(false);
    host.send({ type: 'chat', channel: 'all', text: 'public hello' });
    await enemy.wait(m => m.type === 'chat' && m.entry.text === 'public hello');
    expect(JSON.stringify(app.store.load(session.code))).not.toContain('private plan');
    for (let i = 0; i < 3; i++) host.send({ type: 'chat', channel: 'all', text: `message ${i}` });
    await host.wait(m => m.type === 'error' && m.message.includes('too quickly'));
  });
  it('starts separate islands with closed slots and reconnects a remapped human', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true, roomName: 'Isles' });
    const session = await host.wait(m => m.type === 'session');
    host.send({ type: 'configure', slot: 1, controller: 'closed', hero: 'warden', team: 1 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[1].controller === 'closed');
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    const credentials = await guest.wait(m => m.type === 'session');
    expect(credentials.slot).toBe(2);
    host.send({ type: 'ready', ready: true });
    guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[2].ready);
    host.send({ type: 'start' });
    const initial = await guest.wait(m => m.type === 'state');
    expect(initial.room.you).toBe(1);
    expect(initial.state.players).toHaveLength(4);
    expect(initial.state.map.islands).toHaveLength(2);
    const runtime = app.service.rooms.get(session.code);
    expect(runtime.data.game.players.filter(player => player.controller === 'human')).toHaveLength(2);
    const aiIslandIds = runtime.data.game.players.flatMap((player, index) => player.controller === 'ai' ?
      runtime.data.game.map.islands.filter(island => island.sites.some(site =>
        site.x === runtime.data.game.starts[index].x && site.z === runtime.data.game.starts[index].z)).map(island => island.id) : []);
    expect(aiIslandIds).toHaveLength(2);
    expect(new Set(aiIslandIds).size).toBe(2);
    const lastCell = runtime.data.game.explored[0].length - 1;
    runtime.data.game.explored[0][lastCell] = 1;
    app.store.save(runtime.data);
    const row = app.store.db.prepare('SELECT data FROM rooms WHERE code = ?').get(session.code);
    const packed = JSON.parse(row.data);
    expect(packed.game.explored).toBeUndefined();
    expect(packed.game.exploredPacked).toHaveLength(4);
    expect(app.store.load(session.code).game.explored).toEqual(runtime.data.game.explored);
    packed.game.exploredPacked[0] = 'invalid';
    app.store.db.prepare('UPDATE rooms SET data = ? WHERE code = ?').run(JSON.stringify(packed), session.code);
    expect(() => app.store.load(session.code)).toThrow(/packed exploration/);
    app.store.db.prepare('UPDATE rooms SET data = ? WHERE code = ?').run(row.data, session.code);
    const guestServerSocket = [...app.service.sessions].find(([, connection]) => connection.code === session.code && connection.slot === 1)[0];
    const closed = new Promise(resolve => guestServerSocket.once('close', resolve));
    guest.socket.close(); await closed;
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: credentials.token });
    const restored = await returning.wait(m => m.type === 'state');
    expect(restored.room.you).toBe(1);
    expect(restored.state.you).toBe(1);
  });
  it.each([[4, 1], [4, 2]])('starts %i humans with %i computers each', async (humanCount, computersPerHuman) => {
    const app = await server(), host = await client(app), humans = [host];
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true, roomName: 'Four banners' });
    const session = await host.wait(m => m.type === 'session');
    for (let i = 1; i < humanCount; i++) {
      const peer = await client(app); humans.push(peer);
      peer.send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: 'mage' });
      expect((await peer.wait(m => m.type === 'session')).slot).toBe(i);
    }
    if (computersPerHuman === 2) {
      host.send({ type: 'computerRatio', computersPerHuman });
      await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === computersPerHuman);
    }
    for (const peer of humans) peer.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots.slice(0, humanCount).every(slot => slot.ready));
    host.send({ type: 'start' });
    const started = await host.wait(m => m.type === 'state');
    expect(started.state.players).toHaveLength(humanCount * (1 + computersPerHuman));
    expect(started.state.map.islands).toHaveLength(4);
    const last = await humans[humanCount - 1].wait(m => m.type === 'state');
    expect(last.state.you).toBe(humanCount - 1);
    for (const peer of humans) {
      const state = await peer.wait(m => m.type === 'state');
      peer.send({ type: 'synced', tick: state.state.tick });
    }
    await host.wait(m => m.type === 'state' && !m.room.paused);
    for (let i = 0; i < 4; i++) app.service.tick();
    const updates = await Promise.all(humans.map(peer => peer.wait(m => m.type === 'state' && m.state.tick > 0)));
    expect(updates.every(update => update.state.tick <= 4)).toBe(true);
  });
  it('keeps two computers per human on their assigned islands', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.type === 'session');
    host.send({ type: 'computerRatio', computersPerHuman: 2 });
    await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 2);
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'start' }); await host.wait(m => m.type === 'state');
    const game = app.service.rooms.get(session.code).data.game;
    const islandOf = start => game.map.islands.find(island => island.sites.some(site => site.x === start.x && site.z === start.z)).id;
    const islands = game.starts.map(islandOf);
    expect(islands.slice(2)).toEqual([islands[0], islands[0], islands[1], islands[1]]);
  });
  it('restricts and persists the ratio, resets readiness, and makes computers opponents', async () => {
    const app = await server(), host = await client(app), guest = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    expect((await host.wait(m => m.type === 'lobby')).room.computersPerHuman).toBe(1);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.type === 'session');
    guest.send({ type: 'computerRatio', computersPerHuman: 2 });
    await guest.wait(m => m.type === 'error' && m.message.includes('creator'));
    host.send({ type: 'computerRatio', computersPerHuman: 3 });
    await host.wait(m => m.type === 'error' && m.message.includes('Invalid message'));
    host.send({ type: 'configure', slot: 9, controller: 'ai', hero: 'warden', team: 9 });
    await host.wait(m => m.type === 'error' && m.message.includes('computer ratio'));
    host.send({ type: 'configure', slot: 0, controller: 'human', hero: 'warden', team: 8 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].team === 8);
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'computerRatio', computersPerHuman: 2 });
    const lobby = await guest.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 2);
    expect(lobby.room.slots.slice(0, 2).every(slot => !slot.ready)).toBe(true);
    expect(app.store.load(session.code).computersPerHuman).toBe(2);
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 2 && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'start' });
    const state = await host.wait(m => m.type === 'state');
    expect(state.state.players).toHaveLength(6);
    const players = app.service.rooms.get(session.code).data.game.players;
    expect(players.slice(2).every(player => player.difficulty === 'easy' && ![8, 1].includes(player.team))).toBe(true);
    expect(new Set(players.slice(2).map(player => player.team)).size).toBe(4);
  });
  it('requires an explicit ratio for older saved island lobbies', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    const session = await host.wait(m => m.type === 'session');
    delete app.service.rooms.get(session.code).data.computersPerHuman;
    host.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
    host.send({ type: 'start' });
    await host.wait(m => m.type === 'error' && m.message.includes('choose a human-to-computer ratio'));
    host.send({ type: 'computerRatio', computersPerHuman: 1 });
    await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 1 && !m.room.slots[0].ready);
  });
  it('cancels a queued start when the host changes the computer ratio', async () => {
    const app = await server();
    await startSolo(app);
    const host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true });
    await host.wait(m => m.type === 'session');
    host.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
    host.send({ type: 'start' });
    await host.wait(m => m.type === 'lobby' && m.room.queuePosition === 1);
    host.send({ type: 'computerRatio', computersPerHuman: 2 });
    const lobby = await host.wait(m => m.type === 'lobby' && m.room.computersPerHuman === 2);
    expect(lobby.room.queuePosition).toBe(0);
    expect(lobby.room.slots[0].ready).toBe(false);
    expect(app.service.queue).toEqual([]);
  });
  it('measures all active matches and synchronous tick work when capacity metrics are enabled', async () => {
    const app = await server({ capacityMetrics: true, activeMatchLimit: 2 });
    const first = await startSolo(app), second = await startSolo(app);
    first.runtime.data.game.tick = 19;
    second.runtime.data.game.tick = 19;
    const save = vi.spyOn(app.service, 'save'), announce = vi.spyOn(app.service, 'announce');
    const record = vi.spyOn(app.service, 'recordTickMetric');
    app.service.tick();
    expect(app.service.stepSamples).toHaveLength(2);
    expect(app.service.tickSamples).toHaveLength(1);
    expect(app.service.tickSamples[0]).toBeGreaterThanOrEqual(app.service.stepSamples[0] + app.service.stepSamples[1]);
    expect(save).toHaveBeenCalledTimes(2);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(record.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...save.mock.invocationCallOrder, ...announce.mock.invocationCallOrder));
    save.mockRestore(); announce.mockRestore(); record.mockRestore();
    first.host.socket.terminate(); second.host.socket.terminate();
  });
  it('reports and clears separate tick and simulation metrics only when enabled', async () => {
    const app = await server({ capacityMetrics: true });
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    app.service.lastCapacityMetricAt = Date.now() - 30_000;
    app.service.recordStepMetric(5);
    app.service.recordTickMetric(8);
    expect(log).toHaveBeenCalledOnce();
    const report = JSON.parse(log.mock.calls[0][1]);
    expect(report).toMatchObject({
      samples: 1, simulationSamples: 1,
      stepMs: { p50: 5, p95: 5, max: 5 },
      tickMs: { p50: 8, p95: 8, max: 8 },
    });
    expect(app.service.stepSamples).toHaveLength(0);
    expect(app.service.tickSamples).toHaveLength(0);
    app.service.capacityMetrics = false;
    app.service.recordStepMetric(5);
    app.service.recordTickMetric(8);
    expect(app.service.stepSamples).toHaveLength(0);
    expect(app.service.tickSamples).toHaveLength(0);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });
  it('reports complete server tick windows and resets between matches or pauses', async () => {
    const app = await server({ capacityMetrics: true });
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const game = {};
      for (let time = 0; time < 5000; time += 50) app.service.recordTickRate(game, time);
      app.service.recordTickRate(game, 5000);
      expect(JSON.parse(log.mock.calls[0][1])).toEqual({ durationMs: 5000, ticks: 100, tickRatio: 1 });
      app.service.recordTickRate(game, 15_000);
      expect(log.mock.calls.slice(1).map(call => JSON.parse(call[1]).ticks)).toEqual([1, 0]);
      app.service.recordTickRate(null, 15_050);
      expect(JSON.parse(log.mock.calls[3][1])).toMatchObject({
        ticks: 102, elapsedMs: 15_000, completeWindows: 3, minimumWindowRatio: 0, belowTargetWindows: 2,
      });
      app.service.recordTickRate(game, 20_000);
      app.service.recordTickRate({}, 25_000);
      expect(log).toHaveBeenCalledTimes(5);
      app.service.capacityMetrics = false;
      app.service.recordTickRate(game, 30_000);
      expect(log).toHaveBeenCalledTimes(5);
    } finally { log.mockRestore(); }
  });
  it('continues a match if aggregate analytics delivery fails', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('offline'));
    const matchMetrics = new MatchMetrics({ url: 'https://metrics.example.test/ingest', token: 'test-token-012345678901234567890123456789', fetcher });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = await server({ matchMetrics });
      const { runtime } = await startSolo(app);
      await expect(matchMetrics.flush()).rejects.toThrow('network error');
      const row = app.store.db.prepare('SELECT payload FROM match_metrics_outbox').get();
      expect(JSON.parse(row.payload)).toMatchObject({ joins: 1, starts: 1 });
      app.service.tick();
      expect(runtime.data.game.tick).toBe(1);
      expect(runtime.fault).toBeNull();
      fetcher.mockResolvedValue({ status: 204 });
    } finally { log.mockRestore(); }
  });
  it('refuses to start with invalid analytics configuration', async () => {
    vi.stubEnv('MATCH_ANALYTICS_URL', 'not-an-https-url');
    vi.stubEnv('MATCH_ANALYTICS_TOKEN', 'test-token-012345678901234567890123456789');
    try {
      await expect(startServer({ port: 0, database: ':memory:', autoTick: false })).rejects.toThrow(/HTTPS URL/);
    } finally { vi.unstubAllEnvs(); }
  });
  it('lists persisted lobbies and verifies room passwords without exposing secrets', async () => {
    const app = await server();
    const host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', roomName: 'Dragon Cove', password: 'a secret password' });
    const session = await host.wait(m => m.type === 'session');
    const browser = await client(app);
    browser.send({ type: 'list' });
    const listing = await browser.wait(m => m.type === 'rooms');
    expect(listing.rooms).toContainEqual({ code: session.code, name: 'Dragon Cove', host: 'Host', protected: true, multi: false, humans: 1, capacity: 3 });
    expect(JSON.stringify(listing)).not.toContain('a secret password');
    expect(JSON.stringify(listing)).not.toContain(session.token);
    expect(JSON.stringify(listing)).not.toContain('passwordHash');
    browser.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await browser.wait(m => m.code === 'PASSWORD_REQUIRED');
    browser.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage', password: 'wrong' });
    await browser.wait(m => m.code === 'INVALID_PASSWORD');
    browser.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage', password: 'a secret password' });
    const guest = await browser.wait(m => m.type === 'session');
    expect(guest.slot).toBe(1);
    expect(JSON.stringify(app.store.load(session.code))).not.toContain('a secret password');
  });
  it('assigns concurrent password joins to distinct open slots without reopening closed slots', async () => {
    const app = await server(), host = await client(app);
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa', multi: true, roomName: 'Concurrent', password: 'shared password' });
    const session = await host.wait(m => m.type === 'session');
    for (let slot = 3; slot < 8; slot++) {
      host.send({ type: 'configure', slot, controller: 'closed', hero: 'warden', team: slot });
      await host.wait(m => m.type === 'lobby' && m.room.slots[slot].controller === 'closed');
    }
    const guests = await Promise.all([client(app), client(app), client(app)]);
    for (let i = 0; i < guests.length; i++)
      guests[i].send({ type: 'join', code: session.code, name: `Guest ${i}`, hero: 'mage', password: 'shared password' });
    const results = await Promise.all(guests.map(peer => peer.wait(m => m.type === 'session' || m.type === 'error')));
    expect(results.filter(result => result.type === 'session').map(result => result.slot).sort()).toEqual([1, 2]);
    expect(results.filter(result => result.type === 'error').map(result => result.message)).toEqual(['Room is full.']);
    expect(app.store.load(session.code).slots.slice(3, 8).every(slot => slot.controller === 'closed')).toBe(true);
  });
  it.each([['ffa', 3], ['teams', 3], ['ffa', 2], ['teams', 2]])('runs %s with %i humans and continues while a guest reconnects', async (mode, humanCount) => {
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
    expect(runtime.data.game.tick).toBe(51);
    expect(runtime.data.slots[1].controller).toBe('human');
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: credentials[1].token });
    const restored = await returning.wait(m => m.type === 'state');
    returning.send({ type: 'synced', tick: restored.state.tick });
    await returning.wait(m => m.type === 'state' && !m.room.paused);
    app.service.tick(); expect(runtime.data.game.tick).toBe(52);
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
  it('preserves interrupted checkpoints without resuming or consuming match capacity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-test-')); dirs.push(dir);
    const path = join(dir, 'matches.sqlite');
    let app = await server({ database: path });
    const { session, runtime } = await startSolo(app);
    for (let i = 0; i < 25; i++) app.service.tick();
    const game = runtime.data.game, hero = game.entities.find(e => e.kind === 'hero' && e.owner === 0);
    hero.inventory = ['edge', 'salve']; hero.skills = [1, 1, 1, 0]; hero.level = 4;
    hero.cds[0] = 3; hero.order = { action: 'move', point: { x: 48, z: 25 } };
    const keep = game.entities.find(e => e.kind === 'keep' && e.owner === 0);
    keep.queue.push({ kind: 'worker', time: 6, remaining: 3 });
    game.items.push({ id: game.nextId++, kind: 'boots', x: 48, z: 30 });
    app.store.save(runtime.data);
    const saved = app.store.load(session.code);
    expect(saved.slots[1].difficulty).toBe('easy');
    expect(saved.game.players[1].difficulty).toBe('easy');
    expect(saved.game.tick).toBe(25);
    expect(saved.slots[0].controller).toBe('human');
    runtime.fault = 'Simulated interruption';
    await app.close(); apps.splice(apps.indexOf(app), 1);
    app = await server({ database: path });
    const returning = await client(app);
    returning.send({ type: 'resume', code: session.code, token: session.token });
    await returning.wait(m => m.code === 'INTERRUPTED_MATCH');
    expect(app.store.load(session.code).game).toEqual(saved.game);
    expect(app.service.activeMatches()).toBe(0);
  });
  it('queues starts FIFO, permits cancellation, and releases a slot on host exit', async () => {
    const matchMetrics = { record: vi.fn(), close: vi.fn(async () => {}) };
    const app = await server({ activeMatchLimit: 2, matchMetrics });
    const first = await startSolo(app), second = await startSolo(app);
    const third = await prepareSolo(app), fourth = await prepareSolo(app);
    third.host.send({ type: 'start' });
    await third.host.wait(m => m.type === 'lobby' && m.room.queuePosition === 1);
    fourth.host.send({ type: 'start' });
    await fourth.host.wait(m => m.type === 'lobby' && m.room.queuePosition === 2);
    expect(app.service.activeMatches()).toBe(2);
    third.host.send({ type: 'cancelQueue' });
    await fourth.host.wait(m => m.type === 'lobby' && m.room.queuePosition === 1);
    first.host.send({ type: 'exit' });
    await first.host.wait(m => m.type === 'abandoned');
    await fourth.host.wait(m => m.type === 'state');
    expect(app.service.activeMatches()).toBe(2);
    expect(app.store.load(first.session.code)).toBeNull();
    expect(app.service.queue).toEqual([]);
    expect(second.runtime.data.status).toBe('running');
    expect(matchMetrics.record.mock.calls.filter(([key]) => key === 'joins')).toHaveLength(4);
    expect(matchMetrics.record.mock.calls.filter(([key]) => key === 'starts')).toHaveLength(3);
    expect(matchMetrics.record).toHaveBeenCalledWith('exits');
    expect(matchMetrics.record).toHaveBeenCalledWith('queueAdmissions');
    expect(matchMetrics.record).toHaveBeenCalledWith('queueWaitMs', expect.any(Number));
    expect(matchMetrics.record.mock.calls.every(([, value]) => value === undefined || typeof value === 'number')).toBe(true);
  });
  it('eliminates an exiting guest and cleans up when the last player disconnects', async () => {
    const matchMetrics = new MatchMetrics({
      url: 'https://metrics.example.test/ingest', token: 'test-token-012345678901234567890123456789',
      fetcher: async () => ({ status: 204 }),
    });
    const app = await server({ matchMetrics }), { host, session, runtime } = await room(app);
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    const credentials = await guest.wait(m => m.type === 'session');
    host.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'tide', team: 2 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[2].controller === 'ai');
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'start' }); await guest.wait(m => m.type === 'state');
    guest.send({ type: 'exit' }); await guest.wait(m => m.type === 'left');
    expect(runtime.data.game.players[1].eliminated).toBe(true);
    expect(runtime.data.game.entities.some(entity => entity.owner === 1)).toBe(false);
    const retry = await client(app);
    retry.send({ type: 'resume', code: session.code, token: credentials.token });
    await retry.wait(m => m.code === 'INVALID_SESSION');
    const serverSocket = [...app.service.sessions].find(([, peer]) => peer.code === session.code)[0];
    const closed = new Promise(resolve => serverSocket.once('close', resolve));
    host.socket.close(); await closed;
    expect(app.store.load(session.code)).toBeNull();
    expect(app.service.activeMatches()).toBe(0);
    const payload = JSON.parse(app.store.db.prepare('SELECT payload FROM match_metrics_outbox').get().payload);
    expect(payload).toMatchObject({ joins: 2, starts: 1, exits: 1 });
    expect(app.store.db.prepare('SELECT COUNT(*) AS count FROM josh_messages').get().count).toBeGreaterThan(0);
  });
  it('queues at the one-match default, cancels on readiness changes, and releases capacity on completion', async () => {
    const matchMetrics = { record: vi.fn(), close: vi.fn(async () => {}) };
    const app = await server({ matchMetrics });
    const active = await startSolo(app), waiting = await prepareSolo(app);
    waiting.host.send({ type: 'start' });
    await waiting.host.wait(m => m.type === 'lobby' && m.room.queuePosition === 1);
    waiting.host.messages.length = 0;
    waiting.host.send({ type: 'ready', ready: false });
    await waiting.host.wait(m => m.type === 'lobby' && !m.room.slots[0].ready && !m.room.queuePosition);
    expect(app.service.queue).toEqual([]);
    waiting.host.send({ type: 'ready', ready: true });
    await waiting.host.wait(m => m.type === 'lobby' && m.room.slots[0].ready);
    waiting.host.messages.length = 0;
    waiting.host.send({ type: 'start' });
    await waiting.host.wait(m => m.type === 'lobby' && m.room.queuePosition === 1);
    active.runtime.data.game.winner = 0;
    app.service.tick();
    await waiting.host.wait(m => m.type === 'state');
    expect(active.runtime.data.status).toBe('finished');
    expect(app.store.load(active.session.code).status).toBe('finished');
    expect(app.service.activeMatches()).toBe(1);
    expect(matchMetrics.record).toHaveBeenCalledWith('completions');
    expect(matchMetrics.record).toHaveBeenCalledWith('matchDurationMs', expect.any(Number));
    expect(matchMetrics.record.mock.calls.filter(([key]) => key === 'queueAdmissions')).toHaveLength(1);
  });
  it('preserves an eliminated guest and their reconnect key if exit checkpointing fails', async () => {
    const app = await server(), { host, session, runtime } = await room(app);
    const guest = await client(app);
    guest.send({ type: 'join', code: session.code, name: 'Guest', hero: 'mage' });
    await guest.wait(m => m.type === 'session');
    host.send({ type: 'configure', slot: 2, controller: 'ai', hero: 'tide', team: 2 });
    await host.wait(m => m.type === 'lobby' && m.room.slots[2].controller === 'ai');
    host.send({ type: 'ready', ready: true }); guest.send({ type: 'ready', ready: true });
    await host.wait(m => m.type === 'lobby' && m.room.slots[0].ready && m.room.slots[1].ready);
    host.send({ type: 'start' }); await guest.wait(m => m.type === 'state');
    runtime.data.game.players[1].eliminated = true;
    const tokenHash = runtime.data.slots[1].tokenHash;
    const save = app.store.save.bind(app.store);
    app.store.save = () => { throw new Error('test disk full'); };
    guest.send({ type: 'exit' });
    await guest.wait(m => m.type === 'state' && m.room.fault);
    expect(runtime.data.game.players[1].eliminated).toBe(true);
    expect(runtime.data.slots[1].tokenHash).toBe(tokenHash);
    expect([...app.service.sessions.values()].some(peer => peer.code === session.code && peer.slot === 1)).toBe(true);
    app.store.save = save;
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
  it('does not let a pending disk checkpoint overwrite a newer lifecycle save', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    const { session, runtime } = await startSolo(app);
    app.store.db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < 20; i++) app.service.tick();
      expect(runtime.pendingCheckpoint).toBeTruthy();
      runtime.data.game.players[0].gold = 1234;
      expect(app.service.save(runtime)).toBe(true);
    } finally { app.store.db.exec('COMMIT'); }
    await vi.waitFor(() => expect(runtime.pendingCheckpoint).toBeUndefined(), { timeout: 5000 });
    expect(runtime.fault).toBeNull();
    expect(app.store.load(session.code).game.players[0].gold).toBe(1234);
  });
  it('does not resurrect a deleted and recreated room when a disk checkpoint is pending', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    const { session, runtime } = await startSolo(app);
    app.store.db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < 20; i++) app.service.tick();
      app.service.endRoom(runtime, 'Test room ended.');
      app.store.save({ ...runtime.data, roomName: 'Replacement' });
    } finally { app.store.db.exec('COMMIT'); }
    await app.close(); apps.splice(apps.indexOf(app), 1);
    const reopened = new MatchStore(join(dir, 'matches.sqlite'));
    try { expect(reopened.load(session.code).roomName).toBe('Replacement'); }
    finally { reopened.close(); }
  });
  it('halts visibly when an asynchronous disk checkpoint fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    const { host, session, runtime } = await startSolo(app);
    app.store.db.exec(`CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON rooms
      WHEN json_extract(NEW.data, '$.game.tick') >= 20
      BEGIN SELECT RAISE(FAIL, 'test checkpoint failure'); END`);
    for (let i = 0; i < 20; i++) app.service.tick();
    await vi.waitFor(() => expect(runtime.fault).toMatch(/Checkpoint failed/), { timeout: 5000 });
    await host.wait(message => message.type === 'state' && message.room.fault);
    expect(app.store.load(session.code).game.tick).toBe(0);
    app.service.tick();
    expect(runtime.data.game.tick).toBe(20);
  });
  it('halts when a disk checkpoint is still pending at the next checkpoint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    const { runtime } = await startSolo(app);
    app.service.checkpointWriter.write = () => {};
    for (let i = 0; i < 45; i++) app.service.tick();
    expect(runtime.data.game.tick).toBe(40);
    expect(runtime.fault).toMatch(/Checkpoint failed/);
  });
  it('commits completion metrics atomically after a pending disk checkpoint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const matchMetrics = new MatchMetrics({
      url: 'https://metrics.example.test/ingest', token: 'test-token-012345678901234567890123456789',
      fetcher: async () => ({ status: 204 }),
    });
    const app = await server({ database: join(dir, 'matches.sqlite'), matchMetrics });
    const { session, runtime } = await startSolo(app);
    for (let i = 0; i < 20; i++) app.service.tick();
    expect(runtime.pendingCheckpoint).toBeTruthy();
    runtime.data.game.winner = 0;
    app.service.tick();
    expect(runtime.data.status).toBe('running');
    expect(app.service.activeMatches()).toBe(1);
    await vi.waitFor(() => expect(runtime.data.status).toBe('finished'), { timeout: 5000 });
    expect(app.store.load(session.code).status).toBe('finished');
    const payload = JSON.parse(app.store.db.prepare('SELECT payload FROM match_metrics_outbox WHERE sealed = 0').get().payload);
    expect(payload.completions).toBe(1);
  });
  it('rolls back the final checkpoint when its completion metric cannot be saved', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const matchMetrics = new MatchMetrics({
      url: 'https://metrics.example.test/ingest', token: 'test-token-012345678901234567890123456789',
      fetcher: async () => ({ status: 204 }),
    });
    const app = await server({ database: join(dir, 'matches.sqlite'), matchMetrics });
    const { host, session, runtime } = await startSolo(app);
    app.store.db.exec(`CREATE TRIGGER fail_completion BEFORE UPDATE ON match_metrics_outbox
      WHEN json_extract(NEW.payload, '$.completions') > 0
      BEGIN SELECT RAISE(FAIL, 'test completion metric failure'); END`);
    host.messages.length = 0;
    runtime.data.game.winner = 0;
    app.service.tick();
    await vi.waitFor(() => expect(runtime.fault).toMatch(/Checkpoint failed/), { timeout: 5000 });
    const state = await host.wait(message => message.type === 'state' && message.room.fault);
    expect(state.state.winner).toBeNull();
    expect(runtime.data.status).toBe('running');
    expect(app.store.load(session.code).status).toBe('running');
    const payload = JSON.parse(app.store.db.prepare('SELECT payload FROM match_metrics_outbox WHERE sealed = 0').get().payload);
    expect(payload.completions).toBe(0);
  });
  it('halts active matches if the checkpoint worker exits unexpectedly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const path = join(dir, 'matches.sqlite');
    const app = await server({ database: path });
    const { session, runtime } = await startSolo(app);
    await app.service.checkpointWriter.worker.terminate();
    await vi.waitFor(() => expect(runtime.fault).toMatch(/Checkpoint failed/), { timeout: 5000 });
    await expect(app.close()).rejects.toThrow(/Checkpoint worker exited/);
    apps.splice(apps.indexOf(app), 1);
    const reopened = new MatchStore(path);
    try { expect(reopened.load(session.code).status).toBe('running'); }
    finally { reopened.close(); }
  });
  it('shuts down the checkpoint worker even if room cleanup fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    await startSolo(app);
    const writer = app.service.checkpointWriter;
    app.store.delete = () => { throw new Error('test cleanup failure'); };
    await expect(app.close()).rejects.toThrow('test cleanup failure');
    apps.splice(apps.indexOf(app), 1);
    expect(writer.exitCode).toBe(0);
  });
  it('halts a finishing match when its final checkpoint does not respond', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-checkpoint-test-')); dirs.push(dir);
    const app = await server({ database: join(dir, 'matches.sqlite') });
    const { runtime } = await startSolo(app);
    app.service.checkpointWriter.write = () => {};
    vi.useFakeTimers();
    try {
      runtime.data.game.winner = 0;
      app.service.tick();
      expect(runtime.finishing).toBeTruthy();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runtime.fault).toMatch(/Checkpoint failed/);
      expect(runtime.data.status).toBe('running');
    } finally { vi.useRealTimers(); }
  });
  it('records consented room and match lifecycle events without saving the game credential', async () => {
    const store = new MatchStore(':memory:');
    const delivery = { enqueue: vi.fn(), cancel: vi.fn() };
    const service = new GameService(store, { autoTick: false, privateDelivery: delivery });
    const socket = new EventEmitter();
    Object.assign(socket, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
    const subject = { subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64) };
    const send = message => service.receive(socket, JSON.stringify(message));
    try {
      service.attach(socket);
      expect(JSON.parse(socket.send.mock.calls[0][0]).features).toContain('private-game-analytics-v1');
      await send({ type: 'privateAnalytics', subject: { ...subject, secret: 'b'.repeat(64) } });
      expect(service.sessions.get(socket).privateSubject).toBeUndefined();
      await send({ type: 'privateAnalytics', subject });
      await send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' });
      const session = service.sessions.get(socket), room = service.rooms.get(session.code);
      expect(JSON.stringify(store.load(session.code))).not.toContain(subject.subject_id);
      expect(JSON.stringify(store.load(session.code))).not.toContain(subject.game_secret);
      for (const slot of [1, 2]) await send({ type: 'configure', slot, controller: 'ai', hero: 'mage', team: slot });
      await send({ type: 'ready', ready: true });
      await send({ type: 'start' });
      room.data.game.players[0].milestones = { train: 5, build: 3 };
      room.data.game.players[1].eliminated = true;
      room.data.game.players[2].eliminated = true;
      service.tick();
      await send({ type: 'exit' });
      const events = delivery.enqueue.mock.calls.map(([, event]) => event);
      expect(events.map(event => event.event_type)).toEqual(['room_created', 'match_started', 'match_ended', 'room_exited']);
      expect(events[1]).toMatchObject({ player_count: 1, computer_count: 2, commander: 'Host', mode: 'ffa' });
      expect(events[2]).toMatchObject({ match_id: events[1].match_id, outcome: 'victory', units_completed: 5, buildings_completed: 3 });
      expect(delivery.enqueue.mock.calls.every(([credential]) => credential.game_secret === subject.game_secret)).toBe(true);
    } finally { service.close(); store.close(); }
  });
  it('does not advertise or accept private game analytics when no delivery service is configured', async () => {
    const app = await server(), socket = await client(app);
    const hello = await socket.wait(message => message.type === 'hello');
    expect(hello.features).not.toContain('private-game-analytics-v1');
    socket.send({ type: 'privateAnalytics', subject: {
      subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64),
    } });
    await socket.wait(message => message.type === 'error' && message.message.includes('unavailable'));
    expect(app.service.sessions.values().next().value.privateSubject).toBeUndefined();
  });
  it('disables invalid private analytics configuration without blocking gameplay', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const app = await server({ privateAnalytics: { url: 'http://collector.example.test/game', token: 't'.repeat(40) } });
      const { host } = await room(app);
      expect((await host.wait(message => message.type === 'hello')).features).not.toContain('private-game-analytics-v1');
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Private game analytics is disabled'));
      expect(log.mock.calls.flat().join(' ')).not.toContain('t'.repeat(40));
    } finally { log.mockRestore(); }
  });
  it('enables private game delivery only with explicit server configuration', async () => {
    const fetcher = vi.fn().mockResolvedValue({ status: 204 });
    const app = await server({ privateAnalytics: { url: 'https://collector.example.test/game', token: 't'.repeat(40), fetcher } });
    const host = await client(app);
    const subject = { subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64) };
    expect((await host.wait(message => message.type === 'hello')).features).toContain('private-game-analytics-v1');
    host.send({ type: 'privateAnalytics', subject });
    host.send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' });
    await host.wait(message => message.type === 'session');
    await app.service.privateDelivery.deliver();
    expect(JSON.parse(fetcher.mock.calls[0][1].body).event.event_type).toBe('room_created');
    app.service.stopPrivateSubject(subject);
  });
  it('cancels private events for matching credentials without affecting other subjects', async () => {
    const store = new MatchStore(':memory:');
    const delivery = { enqueue: vi.fn(), cancel: vi.fn() };
    const service = new GameService(store, { autoTick: false, privateDelivery: delivery });
    const peer = () => {
      const socket = new EventEmitter();
      Object.assign(socket, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(socket);
      return socket;
    };
    const subject = { subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64) };
    try {
      const first = peer(), second = peer(), different = peer();
      await service.receive(first, JSON.stringify({ type: 'privateAnalytics', subject }));
      await service.receive(second, JSON.stringify({ type: 'privateAnalytics', subject }));
      await service.receive(different, JSON.stringify({ type: 'privateAnalytics', subject: { ...subject, game_secret: 'b'.repeat(64) } }));
      await service.receive(first, JSON.stringify({ type: 'privateAnalytics', subject: null }));
      expect(delivery.cancel).toHaveBeenCalledWith(subject);
      expect(service.sessions.get(first).privateSubject).toBeUndefined();
      expect(service.sessions.get(second).privateSubject).toBeUndefined();
      expect(service.sessions.get(different).privateSubject.game_secret).toBe('b'.repeat(64));
    } finally { service.close(); store.close(); }
  });
  it('records joins and exits only for participating credentials and does not block rooms on delivery failure', async () => {
    const store = new MatchStore(':memory:');
    const delivery = { enqueue: vi.fn(), cancel: vi.fn() };
    const service = new GameService(store, { autoTick: false, privateDelivery: delivery });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const peer = () => {
      const socket = new EventEmitter();
      Object.assign(socket, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
      service.attach(socket);
      return socket;
    };
    const subject = { subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64) };
    try {
      const host = peer(), guest = peer();
      await service.receive(host, JSON.stringify({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' }));
      const code = service.sessions.get(host).code;
      expect(delivery.enqueue).not.toHaveBeenCalled();
      await service.receive(guest, JSON.stringify({ type: 'privateAnalytics', subject }));
      await service.receive(guest, JSON.stringify({ type: 'join', code, name: 'Guest', hero: 'mage' }));
      await service.receive(guest, JSON.stringify({ type: 'leave' }));
      const events = delivery.enqueue.mock.calls.map(([, event]) => event);
      expect(events.map(event => event.event_type)).toEqual(['room_joined', 'room_exited']);
      expect(events[1].commander).toBe('Guest');
      delivery.enqueue.mockImplementation(() => { throw new Error('test delivery failure'); });
      await service.receive(guest, JSON.stringify({ type: 'join', code, name: 'Guest', hero: 'mage' }));
      expect(service.sessions.get(guest).code).toBe(code);
      expect(log).toHaveBeenCalledWith('Private game analytics event could not be queued.');
    } finally { service.close(); store.close(); log.mockRestore(); }
  });
  it('rolls back room saves and deletions when recording an event fails', () => {
    const store = new MatchStore(':memory:');
    const service = new GameService(store, { autoTick: false, matchMetrics: { record: () => { throw new Error('outbox full'); } } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const runtime = { data: { version: VERSION, code: 'AAAAAA' }, fault: null };
      expect(service.save(runtime, [['joins']])).toBe(false);
      expect(store.load('AAAAAA')).toBeNull();
      store.save(runtime.data);
      expect(() => service.endRoom(runtime, 'closed', [['exits']])).toThrow('outbox full');
      expect(store.load('AAAAAA').code).toBe('AAAAAA');
    } finally { service.close(); store.close(); log.mockRestore(); }
  });
  it('bounds storage without deleting paused matches', () => {
    const store = new MatchStore(':memory:', 1);
    store.save({ version: VERSION, code: 'AAAAAA' });
    expect(() => store.save({ version: VERSION, code: 'BBBBBB' })).toThrow(/full/);
    expect(store.load('AAAAAA').code).toBe('AAAAAA');
    store.close();
  });
  it('deletes old matches while preserving Josh replies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-migration-')); dirs.push(dir);
    const path = join(dir, 'matches.sqlite'), original = JSON.stringify({ version: 1, code: 'AAAAAA', secret: 'preserved' });
    const current = JSON.stringify({ version: VERSION, code: 'BBBBBB' });
    const db = new Database(path);
    db.exec(`CREATE TABLE rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE josh_messages (message TEXT PRIMARY KEY, word TEXT NOT NULL, art TEXT NOT NULL, created_at TEXT NOT NULL);
      PRAGMA user_version = 1;`);
    db.prepare('INSERT INTO rooms VALUES (?, ?, ?)').run('AAAAAA', original, 'old');
    db.prepare('INSERT INTO rooms VALUES (?, ?, ?)').run('BBBBBB', current, 'old');
    db.prepare('INSERT INTO josh_messages VALUES (?, ?, ?, ?)').run('An old reply', 'old', 'dragon', 'old');
    db.close();
    const app = await server({ database: path, maxRooms: 2 });
    expect(app.store.db.pragma('user_version', { simple: true })).toBe(4);
    expect(app.store.db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count).toBe(1);
    expect(app.store.db.prepare('SELECT data FROM rooms WHERE code = ?').get('BBBBBB').data).toBe(current);
    expect(app.store.loadJosh('An old reply')).toMatchObject({ word: 'old', art: 'dragon' });
    expect(app.store.hasCapacity()).toBe(true);
    expect(app.store.load('AAAAAA')).toBeNull();
    const { session } = await room(app);
    expect(session.code).not.toBe('AAAAAA');
  });
  it('rolls back migration if an old match cannot be classified', () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-dragon-migration-')); dirs.push(dir);
    const path = join(dir, 'matches.sqlite');
    let db = new Database(path);
    db.exec(`CREATE TABLE rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO rooms VALUES ('AAAAAA', '{}', 'old');
      PRAGMA user_version = 1;`);
    db.close();
    expect(() => new MatchStore(path)).toThrow(/Invalid saved match version/);
    db = new Database(path);
    expect(db.pragma('user_version', { simple: true })).toBe(1);
    expect(db.pragma('table_info(rooms)').some(column => column.name === 'match_version')).toBe(false);
    expect(db.prepare('SELECT data FROM rooms').get().data).toBe('{}');
    db.close();
  });
});
