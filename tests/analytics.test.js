import { describe, expect, it, vi } from 'vitest';
import { WebAnalytics } from '../client/analytics.js';

function setup({ token = 'site-token', saved = null, search = '', hash = '', referrer = '', duplicate = false } = {}) {
  const entries = new Map(saved === null ? [] : [['red-dragon-web-analytics-consent-v1', saved]]);
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  };
  const scripts = [], handlers = {};
  const document = {
    referrer,
    querySelector: () => duplicate || scripts.length ? {} : null,
    createElement: () => ({ dataset: {}, addEventListener: (type, listener) => { handlers[type] = listener; } }),
    body: { append: script => scripts.push(script) },
  };
  const onError = vi.fn();
  const analytics = new WebAnalytics({ token, storage, document, location: { search, hash }, onError });
  return { analytics, storage, scripts, handlers, onError };
}

describe('optional website analytics', () => {
  it('loads one official beacon only after consent and requires a reload to disable it', () => {
    const { analytics, scripts, handlers, onError, storage } = setup();
    analytics.start();
    expect(scripts).toHaveLength(0);
    analytics.enable(); analytics.enable();
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatchObject({
      type: 'module', src: 'https://static.cloudflareinsights.com/beacon.min.js',
      dataset: { cfBeacon: JSON.stringify({ token: 'site-token', spa: false }) },
    });
    expect(storage.getItem('red-dragon-web-analytics-consent-v1')).toBe('allowed');
    handlers.error();
    expect(onError).toHaveBeenCalledOnce();
    expect(analytics.disable()).toBe(true);
    expect(storage.getItem('red-dragon-web-analytics-consent-v1')).toBeNull();
  });
  it('restores consent but skips pages or referrers with query strings or fragments', () => {
    for (const options of [{ search: '?room=private' }, { hash: '#private' }, { referrer: 'https://example.test/?room=private' }]) {
      const { analytics, scripts } = setup({ saved: 'allowed', ...options });
      analytics.start();
      expect(analytics.enabled).toBe(true);
      expect(scripts).toHaveLength(0);
      expect(analytics.disable()).toBe(false);
    }
    const { analytics, scripts } = setup({ saved: 'allowed' });
    analytics.start();
    expect(scripts).toHaveLength(1);
  });
  it('does not load unconfigured, duplicate, or invalid beacons', () => {
    const empty = setup({ token: '', saved: 'allowed' });
    empty.analytics.start();
    expect(empty.scripts).toHaveLength(0);
    expect(() => empty.analytics.enable()).toThrow('not configured');
    expect(() => setup({ token: 'invalid"token' })).toThrow('Invalid');
    const duplicate = setup({ duplicate: true });
    expect(() => duplicate.analytics.enable()).toThrow('already present');
    expect(duplicate.scripts).toHaveLength(0);
  });
  it('does not enable analytics when the browser cannot save consent', () => {
    const { analytics, scripts } = setup();
    analytics.storage.setItem = () => { throw new Error('Storage unavailable'); };
    expect(() => analytics.enable()).toThrow('Storage unavailable');
    expect(analytics.enabled).toBe(false);
    expect(scripts).toHaveLength(0);
  });
});
