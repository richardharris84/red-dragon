import { afterEach, expect, it, vi } from 'vitest';
import { Connection } from '../client/network.js';
import { VERSION } from '../shared/content.js';
import { packFog } from '../shared/fog.js';

afterEach(() => vi.unstubAllGlobals());

it('sends fresh admission tokens only to the configured server and rejects a connection changed during verification', async () => {
  const sent = [], socket = { readyState: 1, send: value => sent.push(JSON.parse(value)) };
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  const connection = new Connection(() => {}, () => {}, () => {});
  connection.socket = socket; connection.url = 'wss://game.example/ws'; connection.features = ['turnstile-v1'];
  const message = { type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' };
  const getToken = vi.fn(async () => 'fresh-token');
  await expect(connection.enterRoom(message, { trustedServer: 'wss://other.example/ws', getToken })).rejects.toThrow('configured');
  expect(getToken).not.toHaveBeenCalled();
  await connection.enterRoom(message, { trustedServer: connection.url, getToken });
  expect(sent).toEqual([{ ...message, verificationToken: 'fresh-token' }]);
  await expect(connection.enterRoom(message, { trustedServer: connection.url, getToken: async () => {
    connection.generation++; return 'stale-token';
  } })).rejects.toThrow('connection changed');
  expect(sent).toHaveLength(1);
});

it('leaves unprotected local server admission independent of Turnstile', async () => {
  const sent = [];
  vi.stubGlobal('localStorage', { getItem: () => null });
  vi.stubGlobal('WebSocket', { OPEN: 1 });
  const connection = new Connection(() => {}, () => {}, () => {});
  connection.socket = { readyState: 1, send: value => sent.push(JSON.parse(value)) };
  connection.features = [];
  const getToken = vi.fn(), message = { type: 'join', code: 'ABC123', name: 'Guest', hero: 'mage' };
  await connection.enterRoom(message, { getToken });
  expect(getToken).not.toHaveBeenCalled();
  expect(sent).toEqual([message]);
});

it.each([false, true])('negotiates fog compression only when the server supports it: %s', async supported => {
  const sent = [], received = [];
  let socket;
  class TestWebSocket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = TestWebSocket.OPEN; }
    send(value) { sent.push(JSON.parse(value)); }
    close() {}
  }
  vi.stubGlobal('WebSocket', TestWebSocket);
  vi.stubGlobal('location', { protocol: 'http:' });
  vi.stubGlobal('localStorage', { getItem: () => null });
  const connection = new Connection(message => received.push(message), () => {}, message => { throw new Error(message); });
  const opening = connection.open('ws://example.test/ws');
  socket.onopen();
  const message = value => socket.onmessage({ data: JSON.stringify(value) });
  message({ type: 'hello', version: VERSION, features: supported ? ['fog-rle-v1'] : [] });
  await opening;
  const visible = new Uint8Array(1024), explored = new Uint8Array(1024);
  visible[500] = 1; explored[800] = 1;
  const state = { tick: 1, map: { width: 64, height: 64 }, fogPacked: packFog(visible, explored) };
  message({ type: 'state', state, needsSync: true });
  expect(sent).toEqual([{ type: 'synced', tick: 1, ...(supported ? { fogRle: true } : {}) }]);
  state.fogPacked = packFog(visible, explored, supported);
  message({ type: 'state', state, needsSync: false });
  expect(received.at(-1).state.fog[500]).toBe(2);
  expect(received.at(-1).state.fog[800]).toBe(1);
});

it('merges negotiated state deltas after a full snapshot', async () => {
  const sent = [], received = [];
  let socket;
  class TestWebSocket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = TestWebSocket.OPEN; }
    send(value) { sent.push(JSON.parse(value)); }
    close() {}
  }
  vi.stubGlobal('WebSocket', TestWebSocket);
  vi.stubGlobal('location', { protocol: 'http:' });
  vi.stubGlobal('localStorage', { getItem: () => null });
  const connection = new Connection(message => received.push(message), () => {}, message => { throw new Error(message); });
  const opening = connection.open('ws://example.test/ws');
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'hello', version: VERSION, features: ['state-delta-v1'] }) });
  await opening;
  socket.onmessage({ data: JSON.stringify({
    type: 'state', needsSync: true,
    state: { tick: 1, players: [{ id: 0, gold: 450 }], entities: [{ id: 1, x: 10, z: 20 }], items: [], projectiles: [], effects: [] },
  }) });
  socket.onmessage({ data: JSON.stringify({
    type: 'state', needsSync: false, delta: true,
    state: { tick: 2, players: { changed: [{ id: 0, gold: 440 }] }, entities: { changed: [{ id: 1, x: 11 }] }, fogPacked: '~B' },
  }) });
  expect(received.at(-1).state).toMatchObject({ tick: 2, fogPacked: '~B', players: [{ id: 0, gold: 440 }], entities: [{ id: 1, x: 11, z: 20 }] });
  expect(sent.at(-1)).toEqual({ type: 'synced', tick: 1, stateDelta: true });
});

it('negotiates features before resuming a saved session', async () => {
  const sent = [];
  let socket;
  class TestWebSocket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = TestWebSocket.OPEN; }
    send(value) { sent.push(JSON.parse(value)); }
    close() {}
  }
  vi.stubGlobal('WebSocket', TestWebSocket);
  vi.stubGlobal('location', { protocol: 'http:' });
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify({ server: 'ws://example.test/ws', code: 'ABC123', token: 'test-token' }) });
  const connection = new Connection(() => {}, () => {}, message => { throw new Error(message); });
  const reconnecting = connection.reconnect();
  socket.onopen();
  await Promise.resolve();
  expect(sent).toEqual([]);
  socket.onmessage({ data: JSON.stringify({ type: 'hello', version: VERSION, features: ['races-v1', 'fantasy-map-v1'] }) });
  await reconnecting;
  expect(sent).toEqual([
    { type: 'clientFeatures', races: true, fantasyMap: true },
    { type: 'resume', code: 'ABC123', token: 'test-token' },
  ]);
});

it.each([
  { address: 'wss://untrusted.example.test/ws', supported: true, sent: false },
  { address: 'wss://trusted.example.test/ws', supported: false, sent: false },
  { address: 'wss://trusted.example.test/ws', supported: true, sent: true },
])('sends game credentials only to the trusted server with negotiated support', async ({ address, supported, sent: shouldSend }) => {
  const sent = [], errors = [];
  let socket, subject = {
    subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64), secret: 'b'.repeat(64),
  };
  class TestWebSocket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = TestWebSocket.OPEN; }
    send(value) { sent.push(JSON.parse(value)); }
    close() {}
  }
  vi.stubGlobal('WebSocket', TestWebSocket);
  vi.stubGlobal('location', { protocol: 'https:' });
  vi.stubGlobal('localStorage', { getItem: () => null });
  const connection = new Connection(() => {}, () => {}, message => errors.push(message));
  connection.configurePrivateAnalytics('wss://trusted.example.test/ws', () => subject);
  const opening = connection.open(address);
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'hello', version: VERSION, features: supported ? ['private-game-analytics-v1'] : [] }) });
  await opening;
  expect(sent).toEqual(shouldSend ? [{
    type: 'privateAnalytics', subject: { subject_id: subject.subject_id, game_secret: subject.game_secret },
  }] : []);
  subject = null;
  connection.syncPrivateAnalytics();
  expect(sent.slice(shouldSend ? 1 : 0)).toEqual(shouldSend ? [{ type: 'privateAnalytics', subject: null }] : []);
  expect(errors).toEqual([]);
});

it('rejects unsafe trusted server URLs', () => {
  vi.stubGlobal('localStorage', { getItem: () => null });
  const connection = new Connection(() => {}, () => {}, () => {});
  for (const address of ['ws://trusted.example.test/ws', 'wss://trusted.example.test/ws?other=1',
    'wss://trusted.example.test/other', 'wss://user@trusted.example.test/ws']) {
    expect(() => connection.configurePrivateAnalytics(address, () => null)).toThrow();
  }
});

it('clears a sent game credential if the browser choice cannot be read', async () => {
  const sent = [], errors = [];
  let socket, fail = false;
  const subject = { subject_id: '00000000-0000-4000-8000-000000000001', game_secret: 'a'.repeat(64) };
  class TestWebSocket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = TestWebSocket.OPEN; }
    send(value) { sent.push(JSON.parse(value)); }
    close() {}
  }
  vi.stubGlobal('WebSocket', TestWebSocket);
  vi.stubGlobal('location', { protocol: 'https:' });
  vi.stubGlobal('localStorage', { getItem: () => null });
  const connection = new Connection(() => {}, () => {}, message => errors.push(message));
  connection.configurePrivateAnalytics('wss://trusted.example.test/ws', () => {
    if (fail) throw new Error(subject.game_secret);
    return subject;
  });
  const opening = connection.open('wss://trusted.example.test/ws');
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ type: 'hello', version: VERSION, features: ['private-game-analytics-v1'] }) });
  await opening;
  fail = true;
  connection.syncPrivateAnalytics();
  expect(sent.at(-1)).toEqual({ type: 'privateAnalytics', subject: null });
  expect(errors).toHaveLength(1);
  expect(errors[0]).not.toContain(subject.game_secret);
});
