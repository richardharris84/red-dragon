import { expect, it } from 'vitest';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { compareTraffic, parseMeasurementOptions, stateFrameBytes, summarize } from '../scripts/measurement-harness.js';

it('selects an explicitly supported benchmark graphics quality', () => {
  expect(parseMeasurementOptions([])).toEqual({ quality: 'low' });
  expect(parseMeasurementOptions(['--quality', 'medium'])).toEqual({ quality: 'medium' });
  expect(parseMeasurementOptions(['--quality', 'high'])).toEqual({ quality: 'high' });
  expect(() => parseMeasurementOptions(['--quality', 'unsupported'])).toThrow('Usage');
  expect(() => parseMeasurementOptions(['--quality'])).toThrow('Usage');
});

it('summarizes measured samples using nearest-rank percentiles', () => {
  expect(summarize([9, 1, 2, 3])).toEqual({ count: 4, p50: 2, p95: 9, max: 9 });
  expect(() => summarize([])).toThrow('samples');
  expect(() => summarize([1, NaN])).toThrow('samples');
});

it('compares paired application traffic including other messages', () => {
  const result = compareTraffic([{ full: 'f'.repeat(200), delta: 'd'.repeat(10) }], ['x'.repeat(50)], 2000);
  expect(result.stateComparison).toMatchObject({ updates: 1, fullBytesPerSecond: 102, deltaBytesPerSecond: 6 });
  expect(result.applicationComparison).toEqual({ otherMessages: 1, fullBytesPerSecond: 128,
    deltaBytesPerSecond: 32, reductionPercent: 75 });
  expect(() => compareTraffic([], [], 2000)).toThrow('samples');
  expect(() => compareTraffic([{ full: 'f', delta: 'd' }], [], 0)).toThrow('samples');
});

it('matches actual server WebSocket frame bytes with and without compression', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: {
    serverNoContextTakeover: true, clientNoContextTakeover: true,
    zlibDeflateOptions: { level: 1, memLevel: 4 }, threshold: 1024,
  } });
  let client, peer;
  try {
    await once(server, 'listening');
    const connected = once(server, 'connection');
    client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    const opened = once(client, 'open');
    [[peer]] = await Promise.all([connected, opened]);
    client.on('message', () => {});
    for (const payload of ['short', 'x'.repeat(200), 'é'.repeat(1200)]) {
      const before = peer._socket.bytesWritten;
      await new Promise((resolve, reject) => peer.send(payload, error => error ? reject(error) : resolve()));
      expect(peer._socket.bytesWritten - before).toBe(stateFrameBytes(payload));
    }
  } finally {
    client?.terminate();
    peer?.terminate();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
