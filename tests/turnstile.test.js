import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTurnstileVerifier } from '../server/turnstile.js';
import { getTurnstileToken } from '../client/turnstile.js';

const config = { enabled: true, secret: 'test-secret-not-a-credential', hostnames: ['dragonisles.app'] };
const success = (extra = {}) => new Response(JSON.stringify({ success: true, hostname: 'dragonisles.app', action: 'create', ...extra }));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('browser bot check failures', () => {
  // The script loader caches window.turnstile, so one fake reads the current case's codes.
  let codes;
  const turnstile = {
    render: (container, options) => { queueMicrotask(() => { codes.forEach(code => options['error-callback'](code)); options.callback('token'); }); return 'widget'; },
    execute() {}, remove() {},
  };
  const run = next => {
    codes = next;
    vi.stubGlobal('window', { turnstile });
    vi.stubGlobal('document', { createElement: () => ({ remove() {} }), head: { append: script => queueMicrotask(() => script.onload()) } });
    return getTurnstileToken('sitekey', 'create', {}, new AbortController().signal);
  };

  it('lets transient errors retry and reports the code when it gives up', async () => {
    await expect(run(['600010', '300030'])).resolves.toBe('token');
    await expect(run(['600010', '600010', '600010'])).rejects.toThrow('code 600010');
    await expect(run(['110200'])).rejects.toThrow('code 110200');
  });
});

describe('server-authoritative bot checks', () => {
  it('requires explicit valid configuration when enabled', () => {
    expect(createTurnstileVerifier({ enabled: false })).toBeNull();
    expect(() => createTurnstileVerifier({ enabled: 'yes' })).toThrow('true or false');
    expect(() => createTurnstileVerifier({ ...config, secret: '' })).toThrow('requires a secret');
    expect(() => createTurnstileVerifier({ ...config, hostnames: ['https://dragonisles.app'] })).toThrow('exact');
  });

  it('verifies tokens once, binds hostname/action, and does not forward a claimed client IP', async () => {
    const fetcher = vi.fn(async () => success());
    const verify = createTurnstileVerifier({ ...config, fetcher });
    await expect(verify('valid-token', 'create')).resolves.toEqual({ degraded: false });
    const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(JSON.parse(request.body)).toEqual({ secret: config.secret, response: 'valid-token' });
    await expect(verify('valid-token', 'create')).rejects.toThrow('already used');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, '', ' ', 'x'.repeat(2049)])('rejects missing or malformed input without contacting the provider: %s', async token => {
    const fetcher = vi.fn();
    await expect(createTurnstileVerifier({ ...config, fetcher })(token, 'create')).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    () => success({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    () => success({ hostname: 'other.example' }),
    () => success({ action: 'join' }),
    () => new Response('not json'),
    () => new Response('', { status: 400 }),
    () => new Response('', { status: 429 }),
  ])('does not fail open for rejection, invalid metadata, malformed responses, or throttling', async response => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(createTurnstileVerifier({ ...config, fetcher: async () => response() })('token', 'create')).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    async () => { throw new TypeError('fetch failed'); },
    async () => { throw new DOMException('timeout', 'TimeoutError'); },
    async () => new Response('', { status: 503 }),
    async () => ({ status: 200, ok: true, json: async () => { throw new DOMException('timeout', 'AbortError'); } }),
    async () => ({ status: 200, ok: true, json: async () => { throw new TypeError('terminated'); } }),
  ])('admits during a server-observed provider outage and warns without logging credentials', async fetcher => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const verify = createTurnstileVerifier({ ...config, fetcher });
    await expect(verify('private-widget-token', 'create')).resolves.toEqual({ degraded: true });
    await expect(verify('second-token', 'join')).resolves.toEqual({ degraded: true });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-widget-token');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(config.secret);
    await expect(verify('private-widget-token', 'create')).rejects.toThrow('already used');
  });

  it('reserves pending tokens and rejects excess work instead of treating local overload as an outage', async () => {
    const complete = [];
    const verify = createTurnstileVerifier({ ...config, fetcher: () => new Promise(resolve => complete.push(resolve)) });
    const work = Array.from({ length: 4 }, (_, i) => verify(`token-${i}`, 'create'));
    await expect(verify('token-0', 'create')).rejects.toThrow('already used');
    await expect(verify('token-5', 'create')).rejects.toMatchObject({ code: 'VERIFICATION_BUSY' });
    complete.forEach(resolve => resolve(success()));
    await Promise.all(work);
  });

  it('expires local replay tracking after the provider token lifetime', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => success());
    const verify = createTurnstileVerifier({ ...config, fetcher });
    await verify('token', 'create');
    vi.setSystemTime(Date.now() + 300_001);
    fetcher.mockResolvedValueOnce(success({ success: false }));
    await expect(verify('token', 'create')).rejects.toThrow('failed or expired');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
