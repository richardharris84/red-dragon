import { randomUUID } from 'node:crypto';
import { emptyMetrics, METRIC_LIMITS, validEventDay, validMetrics } from '../shared/match-metrics.js';

const MAX_BATCHES = 10_000;
export class MatchMetricsConfigError extends Error {}

export function recordDurableMetrics(store, events, eventDay) {
  for (const [key, amount = 1] of events) {
    if (!Object.hasOwn(METRIC_LIMITS, key) || !Number.isSafeInteger(amount) || amount < 0 || amount > METRIC_LIMITS[key])
      throw new Error('Invalid aggregate match metric.');
  }
  if (!events.some(([, value = 1]) => value)) return;
  if (typeof eventDay === 'function') eventDay = eventDay();
  if (!validEventDay(eventDay)) throw new Error('Invalid analytics event day.');
  const db = store.db;
  store.transaction(() => {
    for (const [key, value = 1] of events) {
      if (!value) continue;
      let row = db.prepare('SELECT id, payload, event_day FROM match_metrics_outbox WHERE sealed = 0').get();
      let metrics = row ? JSON.parse(row.payload) : emptyMetrics();
      if (!validMetrics(metrics) || (row && !validEventDay(row.event_day))) throw new Error('Invalid durable analytics payload.');
      if (row && (row.event_day !== eventDay || metrics[key] > METRIC_LIMITS[key] - value)) {
        db.prepare('UPDATE match_metrics_outbox SET sealed = 1 WHERE id = ?').run(row.id);
        row = null; metrics = emptyMetrics();
      }
      metrics[key] += value;
      if (row) db.prepare('UPDATE match_metrics_outbox SET payload = ? WHERE id = ?').run(JSON.stringify(metrics), row.id);
      else {
        if (db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count >= MAX_BATCHES)
          throw new Error('Match analytics outbox is full; delivery must recover before recording more events.');
        db.prepare('INSERT INTO match_metrics_outbox (id, payload, sealed, event_day) VALUES (?, ?, 0, ?)').run(randomUUID(), JSON.stringify(metrics), eventDay);
      }
    }
  });
}

export class MatchMetrics {
  constructor({ url, token, fetcher = fetch, intervalMs = 60_000, timeoutMs = 5000, store, now = () => new Date() } = {}) {
    this.enabled = Boolean(url || token);
    this.now = now;
    if (this.enabled) {
      if (!url || !token) throw new MatchMetricsConfigError('Set both MATCH_ANALYTICS_URL and MATCH_ANALYTICS_TOKEN, or neither.');
      if (!URL.canParse(url)) throw new MatchMetricsConfigError('MATCH_ANALYTICS_URL must be a valid HTTPS URL.');
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash)
        throw new MatchMetricsConfigError('MATCH_ANALYTICS_URL must be an HTTPS URL without credentials, query or fragment.');
      if (!/^[a-z0-9_-]{32,256}$/i.test(token)) throw new MatchMetricsConfigError('MATCH_ANALYTICS_TOKEN must be 32–256 URL-safe characters.');
      this.url = parsed.href; this.token = token; this.fetcher = fetcher; this.timeoutMs = timeoutMs;
      this.timer = setInterval(() => {
        void this.flush().catch(error => console.error(`Match analytics delivery failed: ${error.message}`));
      }, intervalMs);
      this.timer.unref();
    }
    if (store) this.attachStore(store);
  }
  attachStore(store) {
    if (this.store && this.store !== store) throw new Error('Match analytics store is already attached.');
    this.store = store;
    if (!this.enabled && store.db.prepare('SELECT 1 FROM match_metrics_outbox LIMIT 1').get())
      console.warn('Match analytics disabled; existing batches are retained and new events will not be collected until analytics is re-enabled.');
  }
  record(key, value = 1) {
    this.recordMany([[key, value]]);
  }
  recordMany(events) {
    if (!this.enabled) return;
    if (!this.store) throw new Error('Match analytics requires a durable store.');
    recordDurableMetrics(this.store, events, () => this.now().toISOString().slice(0, 10));
  }
  async flush() {
    if (!this.enabled) return;
    if (!this.store) throw new Error('Match analytics requires a durable store.');
    if (this.inflight) return this.inflight;
    const db = this.store.db;
    const row = this.store.transaction(() => {
      db.prepare('UPDATE match_metrics_outbox SET sealed = 1 WHERE sealed = 0').run();
      return db.prepare('SELECT id, payload, event_day FROM match_metrics_outbox WHERE sealed = 1 ORDER BY rowid LIMIT 1').get();
    });
    if (!row) return;
    this.inflight = (async () => {
      let next = row;
      for (let count = 0; next && count < 100; count++) {
        if (next.event_day === null) throw new Error('Undated legacy analytics batch requires operator reconciliation; batch retained.');
        let payload;
        try { payload = JSON.parse(next.payload); }
        catch { throw new Error('Invalid durable analytics payload; batch retained.'); }
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(next.id) || !validEventDay(next.event_day) || !validMetrics(payload))
          throw new Error('Invalid durable analytics batch; batch retained.');
        let response;
        try {
          response = await this.fetcher(this.url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: next.id, eventDay: next.event_day, metrics: payload }),
            redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
          });
        } catch {
          throw new Error('network error; batch retained for retry.');
        }
        if (response.status === 410) throw new Error('HTTP 410; batch is outside retention and requires operator reconciliation; batch retained.');
        if (response.status !== 204) throw new Error(`HTTP ${response.status}; batch retained for retry.`);
        const result = db.prepare('DELETE FROM match_metrics_outbox WHERE id = ? AND payload = ? AND event_day = ? AND sealed = 1').run(next.id, next.payload, next.event_day);
        if (result.changes !== 1) throw new Error('Acknowledged analytics batch changed unexpectedly.');
        next = db.prepare('SELECT id, payload, event_day FROM match_metrics_outbox WHERE sealed = 1 ORDER BY rowid LIMIT 1').get();
      }
    })();
    try { await this.inflight; }
    finally { this.inflight = null; }
  }
  async close() {
    clearInterval(this.timer);
    if (!this.enabled || !this.store) return;
    if (this.inflight) {
      try { await this.inflight; } catch { /* The batch remains durable. */ }
    }
    try { await this.flush(); }
    catch (error) { console.error(`Match analytics delivery failed at shutdown: ${error.message}`); }
  }
}
