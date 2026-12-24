import { timingSafeEqual } from 'node:crypto';
import { METRIC_KEYS, validMetrics } from '../shared/match-metrics.js';

const LIMIT = 2048;
const reply = (status, text) => new Response(text, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/ingest') return reply(404, 'Not found.');
    if (request.method !== 'POST') return reply(405, 'Method not allowed.');
    if (!/^[a-z0-9_-]{32,256}$/i.test(env.MATCH_ANALYTICS_TOKEN || '')) return reply(503, 'Analytics is not configured.');
    const expected = Buffer.from(`Bearer ${env.MATCH_ANALYTICS_TOKEN}`), supplied = Buffer.from(request.headers.get('authorization') || '');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401, 'Unauthorized.');
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return reply(415, 'Expected JSON.');
    const length = request.headers.get('content-length');
    if (length && (!/^\d+$/.test(length) || Number(length) > LIMIT)) return reply(413, 'Request too large.');
    if (!request.body) return reply(400, 'Missing body.');
    const reader = request.body.getReader(), chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > LIMIT) { await reader.cancel(); return reply(413, 'Request too large.'); }
      chunks.push(value);
    }
    let batch;
    try { batch = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
    catch { return reply(400, 'Invalid JSON.'); }
    if (!validMetrics(batch)) return reply(400, 'Invalid aggregate metrics.');
    env.MATCH_METRICS.writeDataPoint({ indexes: ['aggregate'], blobs: ['v1'], doubles: METRIC_KEYS.map(key => batch[key]) });
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  },
};
