import { afterEach, describe, expect, it, vi } from 'vitest';
import { PrivateGameDelivery } from '../server/private-game-delivery.js';

const url = 'https://collector.example.test/game', token = 't'.repeat(40);
const subject = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const credential = subject_id => ({ subject_id, game_secret: 'a'.repeat(64) });
const event = () => ({
  id: '00000000-0000-4000-8000-000000000003', schema_version: 1,
  occurred_at_ms: Date.now(), event_type: 'room_created', room_id: 'ROOM',
});

afterEach(() => vi.useRealTimers());

describe('private game event delivery', () => {
  it('requires an HTTPS collector endpoint and a server token', () => {
    for (const address of ['http://collector.example.test/game', 'https://collector.example.test/other',
      'https://collector.example.test/game?x=1', 'https://user@collector.example.test/game']) {
      expect(() => new PrivateGameDelivery({ url: address, token })).toThrow();
    }
    expect(() => new PrivateGameDelivery({ url, token: 'short' })).toThrow();
  });

  it('delivers validated game events without accepting forbidden fields', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValue({ status: 204 });
    const delivery = new PrivateGameDelivery({ url, token, fetcher });
    try {
      expect(() => delivery.enqueue(credential(subject), { ...event(), ip: '192.0.2.1' })).toThrow();
      expect(() => delivery.enqueue(credential(subject), { ...event(), password: 'secret' })).toThrow();
      expect(delivery.enqueue(credential(subject), event())).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [address, options] = fetcher.mock.calls[0];
      expect(address).toBe(url);
      expect(options.headers.authorization).toBe(`Bearer ${token}`);
      expect(JSON.parse(options.body)).toMatchObject({
        subject_id: subject, game_secret: credential(subject).game_secret,
        event: { event_type: 'room_created', room_id: 'ROOM' },
      });
      expect(JSON.parse(options.body).event).not.toHaveProperty('ip');
      expect(JSON.parse(options.body).event).not.toHaveProperty('visit_id');
      expect(delivery.queue).toHaveLength(0);
    } finally { delivery.close(); }
  });

  it('retries transient errors with the same event without logging credentials', async () => {
    vi.useFakeTimers();
    const errors = [], fetcher = vi.fn()
      .mockRejectedValueOnce(new Error(`untrusted error ${credential(subject).game_secret}`))
      .mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ status: 204 });
    const delivery = new PrivateGameDelivery({ url, token, fetcher, reportError: message => errors.push(message) });
    try {
      delivery.enqueue(credential(subject), event());
      await vi.advanceTimersByTimeAsync(0);
      expect(delivery.queue).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      expect(fetcher.mock.calls.map(([, options]) => options.body)).toEqual(Array(3).fill(fetcher.mock.calls[0][1].body));
      expect(delivery.queue).toHaveLength(0);
      expect(errors.join(' ')).not.toContain(credential(subject).game_secret);
      expect(errors.join(' ')).not.toContain(token);
    } finally { delivery.close(); }
  });

  it('cancels queued and in-flight work for a withdrawn subject without affecting others', async () => {
    vi.useFakeTimers();
    const errors = [], fetcher = vi.fn()
      .mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })).mockResolvedValue({ status: 204 });
    const delivery = new PrivateGameDelivery({ url, token, fetcher, reportError: message => errors.push(message) });
    try {
      delivery.enqueue(credential(subject), event());
      delivery.enqueue(credential(subject), event());
      delivery.enqueue(credential(other), event());
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(1);
      delivery.cancel({ ...credential(subject), game_secret: 'b'.repeat(64) });
      expect(delivery.queue).toHaveLength(3);
      delivery.cancel(credential(subject));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetcher.mock.calls[1][1].body).subject_id).toBe(other);
      expect(delivery.queue).toHaveLength(0);
      expect(errors).toEqual([]);
    } finally { delivery.close(); }
  });

  it('reports rejected events and bounds the queue without blocking gameplay', async () => {
    vi.useFakeTimers();
    const errors = [], fetcher = vi.fn().mockResolvedValue({ status: 403 });
    const delivery = new PrivateGameDelivery({ url, token, fetcher, reportError: message => errors.push(message) });
    try {
      delivery.enqueue(credential(subject), event());
      await vi.advanceTimersByTimeAsync(0);
      expect(delivery.queue).toHaveLength(0);
      expect(errors[0]).toContain('HTTP 403');
      for (let i = 0; i < 512; i++) expect(delivery.enqueue(credential(subject), event())).toBe(true);
      expect(delivery.enqueue(credential(subject), event())).toBe(false);
      expect(errors.at(-1)).toContain('queue is full');
      delivery.close();
      expect(errors.at(-1)).toContain('512');
      expect(errors.join(' ')).not.toContain(subject);
      expect(errors.join(' ')).not.toContain(credential(subject).game_secret);
    } finally { delivery.close(); }
  });
});
