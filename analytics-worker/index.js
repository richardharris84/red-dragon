import { timingSafeEqual } from 'node:crypto';
import { METRIC_KEYS, validEventDay, validMetrics } from '../shared/match-metrics.js';

const LIMIT = 2048;
const DAY_MS = 86_400_000;
const reply = (status, text) => new Response(text, { status, headers: { 'Cache-Control': 'no-store' } });

export default {
  async scheduled(controller, env) {
    const time = new Date(controller.scheduledTime);
    if (!Number.isFinite(time.getTime())) throw new Error('Invalid scheduled analytics cleanup time.');
    const cutoff = new Date(Date.UTC(time.getUTCFullYear(), time.getUTCMonth(), time.getUTCDate()) - 179 * DAY_MS).toISOString().slice(0, 10);
    if (!validEventDay(cutoff)) throw new Error('Invalid analytics retention cutoff.');
    const db = env.MATCH_METRICS_DB;
    const results = await db.batch([
      db.prepare('UPDATE match_metric_retention SET cutoff = CASE WHEN cutoff < ? THEN ? ELSE cutoff END WHERE singleton = 1').bind(cutoff, cutoff),
      db.prepare('DELETE FROM match_metric_batches WHERE event_day < (SELECT cutoff FROM match_metric_retention WHERE singleton = 1)'),
    ]);
    if (results[0]?.meta?.changes !== 1) throw new Error('Analytics retention watermark is missing.');
  },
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
    if (!batch || typeof batch !== 'object' || Array.isArray(batch) ||
        Object.keys(batch).length !== 3 || !Object.hasOwn(batch, 'id') || !Object.hasOwn(batch, 'eventDay') ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(batch.id) ||
        !validEventDay(batch.eventDay) || !validMetrics(batch.metrics)) return reply(400, 'Invalid aggregate metrics.');
    const payload = JSON.stringify(Object.fromEntries(METRIC_KEYS.map(key => [key, batch.metrics[key]])));
    try {
      await env.MATCH_METRICS_DB.prepare(`INSERT INTO match_metric_batches (id, event_day, payload)
        SELECT ?, ?, ? FROM match_metric_retention
        WHERE singleton = 1 AND ? >= cutoff AND ? <= date('now') ON CONFLICT(id) DO NOTHING`)
        .bind(batch.id, batch.eventDay, payload, batch.eventDay, batch.eventDay).run();
      const saved = await env.MATCH_METRICS_DB.prepare(`SELECT retention.cutoff, date('now') AS today, batches.event_day, batches.payload
        FROM match_metric_retention AS retention LEFT JOIN match_metric_batches AS batches ON batches.id = ?
        WHERE retention.singleton = 1`)
        .bind(batch.id).first();
      if (!saved || !validEventDay(saved.cutoff) || !validEventDay(saved.today)) return reply(503, 'Analytics storage unavailable.');
      if (batch.eventDay < saved.cutoff) return reply(410, 'Batch is outside retention; operator reconciliation is required.');
      if (batch.eventDay > saved.today) return reply(400, 'Event day is in the future.');
      if (saved.event_day === null) return reply(503, 'Analytics storage unavailable.');
      if (saved.event_day !== batch.eventDay || saved.payload !== payload) return reply(409, 'Batch identifier conflict.');
    } catch {
      return reply(503, 'Analytics storage unavailable.');
    }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  },
};
