const STORAGE = 'red-dragon-web-analytics-consent-v1';

export class WebAnalytics {
  constructor({ token, storage, document, location, onError }) {
    if (token && !/^[a-z0-9_-]{1,128}$/i.test(token)) throw new Error('Invalid Cloudflare Web Analytics site token.');
    this.token = token; this.storage = storage; this.document = document; this.location = location; this.onError = onError;
    this.enabled = false; this.injected = false;
  }
  start() {
    if (!this.token) return;
    const saved = this.storage.getItem(STORAGE);
    if (saved !== null && saved !== 'allowed') throw new Error('Invalid saved analytics preference.');
    this.enabled = saved === 'allowed';
    if (this.enabled) this.load();
  }
  eligible() {
    if (this.location.search || this.location.hash) return false;
    if (!this.document.referrer) return true;
    const referrer = new URL(this.document.referrer);
    return !referrer.search && !referrer.hash;
  }
  load() {
    if (this.injected || !this.token || !this.enabled || !this.eligible()) return;
    if (this.document.querySelector('script[data-cf-beacon]')) throw new Error('A Cloudflare analytics beacon is already present.');
    const script = this.document.createElement('script');
    script.type = 'module';
    script.src = 'https://static.cloudflareinsights.com/beacon.min.js';
    script.dataset.cfBeacon = JSON.stringify({ token: this.token, spa: false });
    script.addEventListener('error', () => this.onError('Cloudflare Web Analytics could not load; no website measurement is available.'));
    this.document.body.append(script);
    this.injected = true;
  }
  enable() {
    if (!this.token) throw new Error('Cloudflare Web Analytics is not configured.');
    this.storage.setItem(STORAGE, 'allowed');
    this.enabled = true;
    this.load();
  }
  disable() {
    this.storage.removeItem(STORAGE);
    this.enabled = false;
    return this.injected;
  }
}
