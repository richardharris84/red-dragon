import { describe, expect, it } from 'vitest';
import worker, { withAssetExpiry } from '../asset-expiry-worker/index.js';

const now = Date.UTC(2026, 11, 27);
const url = 'https://dragonisles.app/assets/index-AB_cd-12.js';
const request = (path = url, options = {}) => new Request(path, options);
const response = (headers = {}, status = 200) => new Response(status === 200 ? 'asset' : null, {
  status, headers: {
    'cache-control': 'max-age=2592000, immutable', vary: 'Accept-Encoding',
    date: new Date(now).toUTCString(), age: '0', ...headers,
  },
});

describe('asset expiry response', () => {
  it('sets an expiry matching remaining cache freshness without changing the response body', async () => {
    const result = withAssetExpiry(request(), response({ age: '3600', expires: 'old' }), now);
    expect(result.headers.get('expires')).toBe(new Date(now + (2592000 - 3600) * 1000).toUTCString());
    expect(result.headers.get('cache-control')).toBe('max-age=2592000, immutable');
    expect(await result.text()).toBe('asset');
  });

  it.each([
    request(`${url}?v=1`),
    request('https://other.example/assets/index-AB_cd-12.js'),
    request('https://dragonisles.app/index.html'),
    request('https://dragonisles.app/assets/mutable.js'),
    request(url, { method: 'POST' }),
    request(url, { headers: { cookie: 'session=1' } }),
    request(url, { headers: { authorization: 'Bearer test' } }),
    request(url, { headers: { range: 'bytes=0-9' } }),
  ])('does not alter unsafe request %s', input => {
    const original = response({ expires: 'old' });
    expect(withAssetExpiry(input, original, now)).toBe(original);
  });

  it.each([
    response({}, 404),
    response({}, 304),
    response({ 'cache-control': 'max-age=600' }),
    response({ 'cache-control': 'max-age=2592000, immutable, private' }),
    response({ 'cache-control': 'max-age=600, max-age=2592000, immutable' }),
    response({ 'cache-control': 'max-age=2592000, s-maxage=600, immutable' }),
    response({ 'set-cookie': 'session=1' }),
    response({ vary: 'Cookie' }),
    response({ age: 'invalid' }),
  ])('does not alter unsafe response', original => {
    expect(withAssetExpiry(request(), original, now)).toBe(original);
  });

  it('sets the same remaining freshness for a bodyless HEAD response', () => {
    const original = new Response(null, { headers: response({ age: '3600' }).headers });
    const result = withAssetExpiry(request(url, { method: 'HEAD' }), original, now);
    expect(result.body).toBeNull();
    expect(result.headers.get('expires')).toBe(new Date(now + (2592000 - 3600) * 1000).toUTCString());
  });

  it('does not extend the expiry beyond the remaining freshness on old cache hits', () => {
    const result = withAssetExpiry(request(), response({ age: '2592000' }), now);
    expect(result.headers.get('expires')).toBe(new Date(now).toUTCString());
  });

  it('uses the older Date when it implies more age than the Age header', () => {
    const result = withAssetExpiry(request(), response({
      date: new Date(now - 7200000).toUTCString(), age: '3600',
    }), now);
    expect(result.headers.get('expires')).toBe(new Date(now + (2592000 - 7200) * 1000).toUTCString());
  });

  it.each(['age', 'date'])('does not change expiry when %s is missing', header => {
    const original = response({ expires: 'old' });
    original.headers.delete(header);
    expect(withAssetExpiry(request(), original, now)).toBe(original);
  });

  it.each(['invalid', new Date(now + 1000).toUTCString()])('rejects invalid or future Date', date => {
    const original = response({ date, expires: 'old' });
    expect(withAssetExpiry(request(), original, now)).toBe(original);
  });

  it('requests fail-open behavior on unexpected Worker exceptions', async () => {
    const originalFetch = globalThis.fetch;
    let enabled = false;
    try {
      globalThis.fetch = async () => response();
      await worker.fetch(request(), {}, { passThroughOnException() { enabled = true; } });
      expect(enabled).toBe(true);
    } finally { globalThis.fetch = originalFetch; }
  });
});
