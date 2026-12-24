import { describe, expect, it, vi } from 'vitest';
import worker from '../analytics-worker/index.js';
import { MatchMetrics, MatchMetricsConfigError } from '../server/match-metrics.js';
import { emptyMetrics, METRIC_KEYS } from '../shared/match-metrics.js';

const token = 'test-token-012345678901234567890123456789';
const url = 'https://metrics.example.test/ingest';

function request(body, authorization = `Bearer ${token}`) {
  return new Request(url, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('aggregate match analytics', () => {
  it('sends only bounded aggregate counters to the authenticated worker', async () => {
    const writeDataPoint = vi.fn(), fetcher = vi.fn((address, options) =>
      worker.fetch(new Request(address, options), { MATCH_ANALYTICS_TOKEN: token, MATCH_METRICS: { writeDataPoint } }));
    const metrics = new MatchMetrics({ url, token, fetcher });
    try {
      metrics.record('starts'); metrics.record('joins', 2); metrics.record('queueWaitMs', 1250);
      await metrics.flush();
      expect(fetcher).toHaveBeenCalledOnce();
      const batch = JSON.parse(fetcher.mock.calls[0][1].body);
      expect(batch).toEqual({ ...emptyMetrics(), starts: 1, joins: 2, queueWaitMs: 1250 });
      expect(writeDataPoint).toHaveBeenCalledWith({
        indexes: ['aggregate'], blobs: ['v1'], doubles: METRIC_KEYS.map(key => batch[key]),
      });
      expect(metrics.pending).toEqual(emptyMetrics());
    } finally { await metrics.close(); }
  });
  it('keeps bounded counts for retry when delivery fails without exposing the token', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error('network failed')).mockResolvedValue({ ok: true });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const metrics = new MatchMetrics({ url, token, fetcher });
    try {
      metrics.record('starts');
      await metrics.flush();
      expect(metrics.pending.starts).toBe(1);
      metrics.record('joins', 2);
      await metrics.flush();
      expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ ...emptyMetrics(), starts: 1, joins: 2 });
      expect(metrics.pending).toEqual(emptyMetrics());
      expect(JSON.stringify(log.mock.calls)).not.toContain(token);
      expect(log).toHaveBeenCalled();
    } finally { await metrics.close(); log.mockRestore(); }
  });
  it('preserves new counts while a prior batch is in flight', async () => {
    let finish;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ ok: true });
    const metrics = new MatchMetrics({ url, token, fetcher });
    try {
      metrics.record('starts');
      const first = metrics.flush();
      metrics.record('joins');
      const concurrent = metrics.flush();
      expect(fetcher).toHaveBeenCalledOnce();
      finish({ ok: true });
      await Promise.all([first, concurrent]);
      expect(metrics.pending.joins).toBe(1);
      await metrics.flush();
      expect(JSON.parse(fetcher.mock.calls[1][1].body).joins).toBe(1);
    } finally { await metrics.close(); }
  });
  it('rejects invalid configuration and does nothing when disabled', async () => {
    expect(() => new MatchMetrics({ url })).toThrow(MatchMetricsConfigError);
    expect(() => new MatchMetrics({ url: 'http://example.test/ingest', token })).toThrow(MatchMetricsConfigError);
    expect(() => new MatchMetrics({ url, token: 'short' })).toThrow(MatchMetricsConfigError);
    const fetcher = vi.fn(), metrics = new MatchMetrics({ fetcher });
    metrics.record('joins');
    await metrics.flush(); await metrics.close();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects unauthorized, oversized and identifying payloads before writing data', async () => {
    const writeDataPoint = vi.fn(), env = { MATCH_ANALYTICS_TOKEN: token, MATCH_METRICS: { writeDataPoint } };
    expect((await worker.fetch(request(emptyMetrics(), 'Bearer wrong'), env)).status).toBe(401);
    expect((await worker.fetch(request({ ...emptyMetrics(), roomCode: 'PRIVATE' }), env)).status).toBe(400);
    expect((await worker.fetch(request({ ...emptyMetrics(), starts: -1 }), env)).status).toBe(400);
    const oversized = new Request(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: 'x'.repeat(2049) });
    expect((await worker.fetch(oversized, env)).status).toBe(413);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });
});
