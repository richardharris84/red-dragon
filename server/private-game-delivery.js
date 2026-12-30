import { normalizeEvent } from '../private-report/events.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;
const TOKEN = /^[a-z0-9_-]{32,256}$/i;
const MAX_PENDING = 512;
const RETRY_MS = 5000;
const TIMEOUT_MS = 5000;

export class PrivateGameDelivery {
  constructor({ url, token, fetcher = fetch, reportError = message => console.error(message) }) {
    if (!URL.canParse(url)) throw new Error('Private game analytics needs a valid HTTPS collector URL.');
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
        parsed.pathname !== '/game' || typeof token !== 'string' || !TOKEN.test(token))
      throw new Error('Private game analytics needs an HTTPS /game URL and valid server token.');
    this.url = parsed.href;
    this.token = token;
    this.fetcher = fetcher;
    this.reportError = reportError;
    this.queue = [];
    this.closed = false;
  }

  enqueue(credential, event) {
    if (this.closed) throw new Error('Private game analytics delivery is closed.');
    if (!credential || !UUID.test(credential.subject_id) || !SECRET.test(credential.game_secret) ||
        !event || typeof event !== 'object' || Array.isArray(event) ||
        Object.hasOwn(event, 'ip') || Object.hasOwn(event, 'visit_id') || event.event_type === 'visit')
      throw new Error('Invalid private game analytics event or credential.');
    const record = normalizeEvent({ ...event, ip: null, visit_id: credential.subject_id }, Date.now());
    if (this.queue.length >= MAX_PENDING) {
      this.reportError('Private game analytics queue is full; an event was dropped.');
      return false;
    }
    delete record.ip;
    delete record.visit_id;
    const body = JSON.stringify({ subject_id: credential.subject_id, game_secret: credential.game_secret, event: record });
    this.queue.push({ subjectId: credential.subject_id, gameSecret: credential.game_secret, body, cancelled: false });
    this.schedule(0);
    return true;
  }

  schedule(delay) {
    if (this.closed || this.inflight || this.timer || !this.queue.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.deliver();
    }, delay);
    this.timer.unref?.();
  }

  async deliver() {
    if (this.closed || this.inflight || !this.queue.length) return;
    const item = this.queue[0], controller = new AbortController();
    this.inflight = { item, controller };
    let retry = false;
    try {
      let response;
      try {
        response = await this.fetcher(this.url, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
          body: item.body, redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]),
        });
      } catch {
        if (!item.cancelled && !this.closed) {
          retry = true;
          this.reportError('Private game analytics delivery failed (network error); event retained for retry.');
        }
        return;
      }
      if (item.cancelled || this.closed) return;
      if (response.status === 204) this.queue.shift();
      else if (response.status === 429 || response.status >= 500) {
        retry = true;
        this.reportError(`Private game analytics delivery failed (HTTP ${response.status}); event retained for retry.`);
      } else {
        this.queue.shift();
        this.reportError(`Private game analytics delivery failed (HTTP ${response.status}); event dropped.`);
      }
    } finally {
      this.inflight = null;
      this.schedule(retry ? RETRY_MS : 0);
    }
  }

  cancel(credential) {
    if (!credential || !UUID.test(credential.subject_id) || !SECRET.test(credential.game_secret))
      throw new Error('Invalid private analytics credential.');
    const matches = item => item.subjectId === credential.subject_id && item.gameSecret === credential.game_secret;
    for (const item of this.queue) if (matches(item)) item.cancelled = true;
    this.queue = this.queue.filter(item => !item.cancelled);
    if (this.inflight && matches(this.inflight.item)) this.inflight.controller.abort();
    if (!this.queue.length) { clearTimeout(this.timer); this.timer = null; }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.inflight?.controller.abort();
    if (this.queue.length) this.reportError(`Private game analytics stopped; ${this.queue.length} queued event(s) were dropped.`);
    this.queue = [];
  }
}
