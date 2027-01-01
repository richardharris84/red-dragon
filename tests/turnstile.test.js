import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTurnstileVerifier } from '../server/turnstile.js';
import { getTurnstileToken } from '../client/turnstile.js';

const config = { enabled: true, secret: 'test-secret-not-a-credential', hostnames: ['dragonisles.app'], fallback: 'off' };
const success = (extra = {}) => new Response(JSON.stringify({ success: true, hostname: 'dragonisles.app', action: 'create', ...extra }));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('browser bot check failures', () => {
  // The script loader caches window.turnstile, so one fake reads the current case's codes.
  let codes, widgetOptions;
  const turnstile = {
    render: (container, options) => {
      widgetOptions = options;
      if (codes) queueMicrotask(() => { codes.forEach(code => options['error-callback'](code)); options.callback('token'); });
      return 'widget';
    },
    execute() {}, remove: vi.fn(),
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

  it('shows the widget and releases a stalled check after 15 seconds', async () => {
    vi.useFakeTimers();
    turnstile.remove.mockClear();
    const pending = run(null);
    const rejected = expect(pending).rejects.toThrow('did not respond');
    await vi.advanceTimersByTimeAsync(0);
    expect(widgetOptions.appearance).toBe('always');
    await vi.advanceTimersByTimeAsync(14999);
    expect(turnstile.remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(turnstile.remove).toHaveBeenCalledWith('widget');
  });

  it('allows extra time for an interactive challenge', async () => {
    vi.useFakeTimers();
    const pending = run(null);
    await vi.advanceTimersByTimeAsync(0);
    widgetOptions['before-interactive-callback']();
    await vi.advanceTimersByTimeAsync(30000);
    widgetOptions.callback('token');
    await expect(pending).resolves.toBe('token');
  });

  it('bounds interactive checks even if the interaction callback repeats', async () => {
    vi.useFakeTimers();
    const pending = run(null);
    const rejected = expect(pending).rejects.toThrow('did not respond');
    await vi.advanceTimersByTimeAsync(0);
    widgetOptions['before-interactive-callback']();
    await vi.advanceTimersByTimeAsync(60000);
    widgetOptions['before-interactive-callback']();
    await vi.advanceTimersByTimeAsync(60000);
    await rejected;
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

  it('limits admissions without a token per address and overall, then recovers', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetcher = vi.fn(async () => success({ success: false }));
    const verify = createTurnstileVerifier({ ...config, fallback: 'limited', fetcher });
    for (let i = 0; i < 3; i++) await expect(verify(undefined, 'create', 'a')).resolves.toEqual({ degraded: true });
    await expect(verify(undefined, 'create', 'a')).rejects.toMatchObject({ code: 'VERIFICATION_BUSY' });
    for (let i = 0; i < 17; i++) await verify(undefined, 'join', `b${i}`);
    await expect(verify(undefined, 'join', 'c')).rejects.toMatchObject({ code: 'VERIFICATION_BUSY' });
    await expect(verify('', 'create', 'd')).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
    await expect(verify('rejected-token', 'create', 'd')).rejects.toThrow('failed or expired');
    vi.setSystemTime(Date.now() + 600_000);
    await expect(verify(undefined, 'create', 'a')).resolves.toEqual({ degraded: true });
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
