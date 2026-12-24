import { emptyMetrics, METRIC_LIMITS } from '../shared/match-metrics.js';

export class MatchMetricsConfigError extends Error {}

export class MatchMetrics {
  constructor({ url, token, fetcher = fetch, intervalMs = 60_000, timeoutMs = 5000 }) {
    if (!url && !token) { this.enabled = false; return; }
    if (!url || !token) throw new MatchMetricsConfigError('Set both MATCH_ANALYTICS_URL and MATCH_ANALYTICS_TOKEN, or neither.');
    if (!URL.canParse(url)) throw new MatchMetricsConfigError('MATCH_ANALYTICS_URL must be a valid HTTPS URL.');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash)
      throw new MatchMetricsConfigError('MATCH_ANALYTICS_URL must be an HTTPS URL without credentials, query or fragment.');
    if (!/^[a-z0-9_-]{32,256}$/i.test(token)) throw new MatchMetricsConfigError('MATCH_ANALYTICS_TOKEN must be 32–256 URL-safe characters.');
    this.enabled = true; this.url = parsed.href; this.token = token; this.fetcher = fetcher; this.timeoutMs = timeoutMs;
    this.pending = emptyMetrics(); this.inflight = null;
    this.timer = setInterval(() => { void this.flush(); }, intervalMs);
    this.timer.unref();
  }
  record(key, value = 1) {
    if (!this.enabled) return;
    if (!Object.hasOwn(METRIC_LIMITS, key) || !Number.isSafeInteger(value) || value < 0)
      throw new Error('Invalid aggregate match metric.');
    if (value > METRIC_LIMITS[key] - this.pending[key]) {
      console.error(`Match analytics counter ${key} exceeded its bound; excess values were dropped.`);
      this.pending[key] = METRIC_LIMITS[key];
    } else this.pending[key] += value;
  }
  async flush() {
    if (!this.enabled || this.inflight || !Object.values(this.pending).some(Boolean)) return this.inflight;
    const batch = this.pending;
    this.pending = emptyMetrics();
    this.inflight = (async () => {
      let status;
      try {
        const response = await this.fetcher(this.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(batch),
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        status = response.status;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      } catch {
        for (const [key, value] of Object.entries(batch)) this.record(key, value);
        console.error(`Match analytics delivery failed${Number.isInteger(status) ? ` (HTTP ${status})` : ''}; aggregate counts remain queued for retry.`);
      }
    })();
    try { await this.inflight; }
    finally { this.inflight = null; }
  }
  async close() {
    if (!this.enabled) return;
    clearInterval(this.timer);
    if (this.inflight) await this.inflight;
    await this.flush();
    if (Object.values(this.pending).some(Boolean)) console.error('Match analytics counts remain unsent at shutdown.');
  }
}
