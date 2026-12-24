import { afterEach, expect, it, vi } from 'vitest';
import { Connection } from '../client/network.js';
import { VERSION } from '../shared/content.js';
import { packFog } from '../shared/fog.js';

afterEach(() => vi.unstubAllGlobals());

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
  await opening;
  const message = value => socket.onmessage({ data: JSON.stringify(value) });
  message({ type: 'hello', version: VERSION, features: supported ? ['fog-rle-v1'] : [] });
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
