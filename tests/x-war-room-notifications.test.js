import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import twitterText from 'twitter-text';
import { MatchStore } from '../server/store.js';
import { createXWarRoomMedia, createXWarRoomNotifier, configureXWarRoomNotifier, formatXWarRoom } from '../server/x-war-room-notifications.js';
import { createXTokenProvider, exchangeXToken, readXTokens, validateXTokens, writeXTokens, X_SCOPES } from '../server/x-auth.js';

const stores = [], directories = [];
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function store(path = ':memory:') {
  const value = new MatchStore(path);
  stores.push(value);
  return value;
}
function privatePath() {
  const directory = mkdtempSync(join(tmpdir(), 'red-dragon-x-'));
  directories.push(directory);
  return join(directory, 'private', 'tokens.json');
}
const event = () => ({ roomName: 'Dragon Cove', commanderName: 'Mara', createdAt: Date.now() });
const success = () => new Response(JSON.stringify({ data: { id: '123456' } }));
function notifier(options = {}) {
  const fetcher = vi.fn(async () => success()), log = vi.fn();
  const tokenProvider = { accessToken: vi.fn(async () => 'test-token') };
  const mediaProvider = { mediaId: vi.fn(async () => '987654') };
  const instance = createXWarRoomNotifier({ store: store(), fetcher, tokenProvider, mediaProvider, log, ...options });
  return { instance, fetcher, log, tokenProvider, mediaProvider };
}

it('X posts only the allowlisted text with a homepage link, never private event fields', async () => {
  const { instance, fetcher } = notifier();
  await instance.roomCreated({ ...event(), code: 'PRIVATE_CODE', ip: '203.0.113.7', password: 'PRIVATE_PASSWORD' });
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe('https://api.x.com/2/tweets');
  const payload = JSON.parse(request.body);
  expect(Object.keys(payload)).toEqual(['text', 'media']);
  expect(payload.media).toEqual({ media_ids: ['987654'] });
  expect(payload.text).toContain('Room: Dragon Cove\nCommander: Mara');
  expect(twitterText.extractUrls(payload.text)).toEqual(['https://dragonisles.app/']);
  expect(payload.text).not.toMatch(/PRIVATE|203\.0\.113\.7/);
});

it('X preserves full names and drops trailing hashtags to meet the weighted limit', () => {
  const roomName = '龍'.repeat(48), commanderName = '海'.repeat(24);
  const text = formatXWarRoom({ roomName, commanderName });
  expect(text).toContain(`Room: ${roomName}\nCommander: ${commanderName}`);
  expect(twitterText.parseTweet(text).valid).toBe(true);
  expect(text).not.toContain('#JavaScript');
  expect(() => formatXWarRoom({ roomName: '龍'.repeat(200), commanderName })).toThrow('length');
});

it('X normalizes name formatting and skips user-supplied links and addresses', async () => {
  expect(formatXWarRoom({ roomName: 'Cove\n#Special', commanderName: '@Mara' })).toContain('Room: Cove Special\nCommander: (at)Mara');
  const { instance, fetcher, log } = notifier();
  for (const roomName of ['https://example.com/', '203.0.113.7', '2001:db8::1', 'IP:2001:db8::1', '\u200b'])
    await instance.roomCreated({ ...event(), roomName });
  expect(fetcher).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith('War Room X notification: unsafe names.');
});

it('X starts immediately with two concurrent operations and skips excess without a queue', async () => {
  let release;
  const response = new Promise(resolve => { release = resolve; });
  const fetcher = vi.fn(() => response);
  const { instance, log } = notifier({ fetcher });
  const first = instance.roomCreated(event());
  const second = instance.roomCreated({ ...event(), roomName: 'Second Cove' });
  await instance.roomCreated({ ...event(), roomName: 'Third Cove' });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(log).toHaveBeenCalledWith('War Room X notification: concurrency limit; skipped without queueing.');
  release(success());
  await Promise.all([first, second]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('X skips stale arrivals and rechecks the deadline after authorization', async () => {
  let now = Date.now();
  const tokenProvider = { accessToken: vi.fn(async () => { now += 60_000; return 'test-token'; }) };
  const { instance, fetcher } = notifier({ now: () => now, tokenProvider });
  await instance.roomCreated({ ...event(), createdAt: now - 60_000 });
  expect(tokenProvider.accessToken).not.toHaveBeenCalled();
  await instance.roomCreated({ ...event(), createdAt: now });
  expect(tokenProvider.accessToken).toHaveBeenCalledOnce();
  expect(fetcher).not.toHaveBeenCalled();
});

it('X aborts ambiguous POSTs at 15 seconds without retries or delayed delivery', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const { instance, log } = notifier({ fetcher });
  const sending = instance.roomCreated(event());
  await vi.advanceTimersByTimeAsync(15_000);
  await sending;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith('War Room X notification: ambiguous POST outcome; no retry.');
});

it('X persists duplicate suppression and the 20-attempt cap across restart and UTC rollover', () => {
  const path = privatePath().replace('tokens.json', 'attempts.sqlite');
  const first = store(path);
  for (let index = 0; index < 20; index++)
    expect(first.reserveXPost('2027-01-01', String(index))).toBe('reserved');
  first.close(); stores.splice(stores.indexOf(first), 1);
  const reopened = store(path);
  expect(reopened.reserveXPost('2027-01-01', '0')).toContain('duplicate');
  expect(reopened.reserveXPost('2027-01-01', '21')).toContain('daily');
  expect(reopened.reserveXPost('2027-01-02', '0')).toBe('reserved');
  expect(reopened.reserveXPost('2027-01-01', '22')).toContain('backwards');
});

it('X counts failed attempts and suppresses simultaneous duplicate announcements', async () => {
  const database = store();
  const fetcher = vi.fn(async () => new Response('{}', { status: 500 }));
  const { instance } = notifier({ store: database, fetcher });
  await Promise.all([instance.roomCreated(event()), instance.roomCreated(event())]);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(database.db.prepare('SELECT COUNT(*) AS count FROM x_post_attempts').get().count).toBe(1);
});

it('X honors provider cooldown and cancellation without queueing', async () => {
  let now = Date.now();
  const fetcher = vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }));
  const { instance } = notifier({ fetcher, now: () => now });
  await instance.roomCreated({ ...event(), createdAt: now });
  now += 60_000;
  await instance.roomCreated({ ...event(), roomName: 'Next', createdAt: now });
  expect(fetcher).toHaveBeenCalledOnce();
  await instance.close();
  now += 120_000;
  await instance.roomCreated({ ...event(), roomName: 'Later', createdAt: now });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('X shutdown aborts an in-flight request and never sends later announcements', async () => {
  const fetcher = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const { instance, log } = notifier({ fetcher });
  const sending = instance.roomCreated(event());
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await instance.close();
  await sending;
  await instance.roomCreated({ ...event(), roomName: 'Later' });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith('War Room X notification: ambiguous POST outcome; no retry.');
});

it.each([401, 403])('X disables posting after HTTP %s without leaking provider details', async status => {
  const fetcher = vi.fn(async () => new Response('PRIVATE_PROVIDER_BODY', { status }));
  const { instance, log } = notifier({ fetcher });
  await instance.roomCreated(event());
  await instance.roomCreated({ ...event(), roomName: 'Next' });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_PROVIDER_BODY');
});

it('X refresh serializes concurrent callers and persists rotated credentials across provider restart', async () => {
  const tokenPath = privatePath();
  await writeXTokens(tokenPath, { accessToken: 'expired', refreshToken: 'old-refresh', expiresAt: 0, accountId: '1234', scopes: X_SCOPES });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({
    access_token: 'renewed', refresh_token: 'rotated', expires_in: 7200,
    token_type: 'bearer', scope: X_SCOPES.join(' '),
  })));
  const options = { clientId: 'test-id', clientSecret: 'test-secret', tokenPath, fetcher };
  const provider = createXTokenProvider(options), signal = AbortSignal.timeout(15_000);
  expect(await Promise.all([provider.accessToken(signal), provider.accessToken(signal)])).toEqual(['renewed', 'renewed']);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(new URLSearchParams(fetcher.mock.calls[0][1].body).get('refresh_token')).toBe('old-refresh');
  expect((await readXTokens(tokenPath)).refreshToken).toBe('rotated');
  expect((await readXTokens(tokenPath)).scopes).toContain('media');
  expect(await createXTokenProvider(options).accessToken(signal)).toBe('renewed');
  expect(fetcher).toHaveBeenCalledOnce();
});

it('X fails closed on invalid token responses and missing private credentials', async () => {
  const tokenPath = privatePath();
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ access_token: 'incomplete' })));
  await expect(exchangeXToken({ clientId: 'id', clientSecret: 'secret', parameters: {}, fetcher })).rejects.toThrow('incomplete credentials');
  const provider = createXTokenProvider({ clientId: 'id', clientSecret: 'secret', tokenPath, fetcher });
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('failed');
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('disabled');
  expect(configureXWarRoomNotifier(store(), {})).toBeNull();
  expect(() => configureXWarRoomNotifier(store(), { X_POSTING_ENABLED: 'true' })).toThrow('protected');
  expect(() => configureXWarRoomNotifier(store(), { X_POSTING_ENABLED: 'yes' })).toThrow('true or false');
});

it('X never uses a rotated access token when private persistence fails', async () => {
  const tokenPath = privatePath();
  await writeXTokens(tokenPath, { accessToken: 'expired', refreshToken: 'old', expiresAt: 0, accountId: '1234', scopes: X_SCOPES });
  const fetcher = vi.fn(async () => {
    renameSync(tokenPath, `${tokenPath}.old`);
    mkdirSync(tokenPath);
    return new Response(JSON.stringify({
      access_token: 'new', refresh_token: 'rotated', expires_in: 7200,
      token_type: 'bearer', scope: X_SCOPES.join(' '),
    }));
  });
  const provider = createXTokenProvider({ clientId: 'id', clientSecret: 'secret', tokenPath, fetcher });
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('failed');
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('disabled');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(readdirSync(join(tokenPath, '..')).some(name => name.endsWith('.tmp'))).toBe(false);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const mediaSuccess = (id = '987654', expires = 120) => new Response(JSON.stringify({
  data: { id, expires_after_secs: expires },
}));

it('X uploads the exact JPEG as multipart media and reuses its ID until the expiry margin', async () => {
  let now = Date.now();
  const fetcher = vi.fn(async () => mediaSuccess(String(900 + fetcher.mock.calls.length)));
  const expectedImage = await readFile(new URL('../server/assets/war-room-announcement.jpg', import.meta.url));
  const media = createXWarRoomMedia({ fetcher, now: () => now });
  const signal = new AbortController().signal;
  expect(await media.mediaId('test-token', signal)).toBe('901');
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe('https://api.x.com/2/media/upload');
  expect(request).toMatchObject({ method: 'POST', signal, headers: { Authorization: 'Bearer test-token' } });
  expect(request.headers['Content-Type']).toBeUndefined();
  expect(request.body.get('media_category')).toBe('tweet_image');
  const image = request.body.get('media');
  expect(image.type).toBe('image/jpeg');
  expect(Buffer.from(await image.arrayBuffer()).equals(expectedImage)).toBe(true);
  now += 89_999;
  expect(await media.mediaId('test-token', signal)).toBe('901');
  expect(fetcher).toHaveBeenCalledOnce();
  now++;
  expect(await media.mediaId('test-token', signal)).toBe('902');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('X shares one upload between concurrent announcements and attaches it to both posts', async () => {
  let release;
  const uploading = new Promise(resolve => { release = resolve; });
  const fetcher = vi.fn(async url => url.endsWith('/media/upload') ? uploading : success());
  const mediaProvider = createXWarRoomMedia({ fetcher, readImage: async () => jpeg });
  const { instance } = notifier({ fetcher, mediaProvider });
  const first = instance.roomCreated(event());
  const second = instance.roomCreated({ ...event(), roomName: 'Second Cove' });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  release(mediaSuccess());
  await Promise.all([first, second]);
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('/media/upload'))).toHaveLength(1);
  const posts = fetcher.mock.calls.filter(([url]) => url.endsWith('/tweets'));
  expect(posts).toHaveLength(2);
  for (const [, request] of posts)
    expect(JSON.parse(request.body).media).toEqual({ media_ids: ['987654'] });
});

it('X reserves the daily allowance before uploads, including failures and duplicates', async () => {
  const mediaProvider = { mediaId: vi.fn(async () => { throw new Error('upload failed'); }) };
  const { instance, fetcher, log } = notifier({ mediaProvider });
  await instance.roomCreated(event());
  await instance.roomCreated(event());
  for (let index = 1; index <= 20; index++)
    await instance.roomCreated({ ...event(), roomName: `Cove ${index}` });
  expect(mediaProvider.mediaId).toHaveBeenCalledTimes(20);
  expect(fetcher).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith('War Room X notification: media upload failed; no post sent; no retry.');
  expect(log.mock.calls.some(([message]) => message.includes('daily'))).toBe(true);
});

it.each([401, 403, 429])('X applies disable/cooldown policy to media HTTP %s without text-only fallback', async status => {
  const fetcher = vi.fn(async () => new Response('PRIVATE_PROVIDER_BODY', {
    status, headers: { 'retry-after': '120' },
  }));
  const mediaProvider = createXWarRoomMedia({ fetcher, readImage: async () => jpeg });
  const { instance, log } = notifier({ fetcher, mediaProvider });
  await instance.roomCreated(event());
  await instance.roomCreated({ ...event(), roomName: 'Next Cove' });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toContain('/media/upload');
  expect(log).toHaveBeenCalledWith(`War Room X notification: media upload rejected HTTP ${status}; no retry.`);
  expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_PROVIDER_BODY');
});

it.each([
  { id: 123, expires_after_secs: 120 },
  { id: '123', expires_after_secs: 0 },
  { id: '123', expires_after_secs: 120, processing_info: { state: 'pending' } },
])('X rejects malformed, expired or unprocessed media without posting: %j', async data => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ data })));
  const mediaProvider = createXWarRoomMedia({ fetcher, readImage: async () => jpeg });
  const { instance, log } = notifier({ fetcher, mediaProvider });
  await instance.roomCreated(event());
  expect(fetcher).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith('War Room X notification: media upload failed; no post sent; no retry.');
});

it.each([15_000, 60_000])('X never posts after media acquisition exceeds its deadline by %s ms', async elapsed => {
  let now = Date.now();
  const mediaProvider = { mediaId: vi.fn(async () => { now += elapsed; return '987654'; }) };
  const { instance, fetcher, log } = notifier({ mediaProvider, now: () => now });
  await instance.roomCreated({ ...event(), createdAt: now });
  expect(fetcher).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith('War Room X notification: expired or cancelled.');
});

it('X aborts a stalled upload within the shared 15-second network budget without sending a post', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  const mediaProvider = createXWarRoomMedia({ fetcher, readImage: async () => jpeg });
  const { instance, log } = notifier({ fetcher, mediaProvider });
  const sending = instance.roomCreated(event());
  await vi.advanceTimersByTimeAsync(15_000);
  await sending;
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toContain('/media/upload');
  expect(log).toHaveBeenCalledWith('War Room X notification: media upload failed; no post sent; no retry.');
});

it('X requires newly authorized media scopes in stored tokens and exchange responses', async () => {
  const tokens = { accessToken: 'test', refreshToken: 'test-refresh', expiresAt: 123, accountId: '1234' };
  expect(() => validateXTokens(tokens)).toThrow('media permission');
  const scopes = X_SCOPES.filter(scope => scope !== 'media');
  expect(() => validateXTokens({ ...tokens, scopes })).toThrow('media permission');
  const fetcher = vi.fn(async () => new Response(JSON.stringify({
    access_token: 'test', refresh_token: 'test-refresh', expires_in: 7200,
    token_type: 'bearer', scope: scopes.join(' '),
  })));
  await expect(exchangeXToken({ clientId: 'test-id', clientSecret: 'test-secret', parameters: {}, fetcher }))
    .rejects.toThrow('incomplete credentials or scopes');
});
