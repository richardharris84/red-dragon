import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, renameSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import twitterText from 'twitter-text';
import { MatchStore } from '../server/store.js';
import { createXWarRoomNotifier, configureXWarRoomNotifier, formatXWarRoom } from '../server/x-war-room-notifications.js';
import { createXTokenProvider, exchangeXToken, readXTokens, writeXTokens } from '../server/x-auth.js';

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
  const instance = createXWarRoomNotifier({ store: store(), fetcher, tokenProvider, log, ...options });
  return { instance, fetcher, log, tokenProvider };
}

it('X posts only the allowlisted text with a homepage link, never private event fields', async () => {
  const { instance, fetcher } = notifier();
  await instance.roomCreated({ ...event(), code: 'PRIVATE_CODE', ip: '203.0.113.7', password: 'PRIVATE_PASSWORD' });
  const [url, request] = fetcher.mock.calls[0];
  expect(url).toBe('https://api.x.com/2/tweets');
  const payload = JSON.parse(request.body);
  expect(Object.keys(payload)).toEqual(['text']);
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
  expect(fetcher).toHaveBeenCalledTimes(2);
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
  await writeXTokens(tokenPath, { accessToken: 'expired', refreshToken: 'old-refresh', expiresAt: 0, accountId: '1234' });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({
    access_token: 'renewed', refresh_token: 'rotated', expires_in: 7200,
    token_type: 'bearer', scope: 'tweet.read tweet.write users.read offline.access',
  })));
  const options = { clientId: 'test-id', clientSecret: 'test-secret', tokenPath, fetcher };
  const provider = createXTokenProvider(options), signal = AbortSignal.timeout(15_000);
  expect(await Promise.all([provider.accessToken(signal), provider.accessToken(signal)])).toEqual(['renewed', 'renewed']);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(new URLSearchParams(fetcher.mock.calls[0][1].body).get('refresh_token')).toBe('old-refresh');
  expect((await readXTokens(tokenPath)).refreshToken).toBe('rotated');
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
  await writeXTokens(tokenPath, { accessToken: 'expired', refreshToken: 'old', expiresAt: 0, accountId: '1234' });
  const fetcher = vi.fn(async () => {
    renameSync(tokenPath, `${tokenPath}.old`);
    mkdirSync(tokenPath);
    return new Response(JSON.stringify({
      access_token: 'new', refresh_token: 'rotated', expires_in: 7200,
      token_type: 'bearer', scope: 'tweet.read tweet.write users.read offline.access',
    }));
  });
  const provider = createXTokenProvider({ clientId: 'id', clientSecret: 'secret', tokenPath, fetcher });
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('failed');
  await expect(provider.accessToken(AbortSignal.timeout(15_000))).rejects.toThrow('disabled');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(readdirSync(join(tokenPath, '..')).some(name => name.endsWith('.tmp'))).toBe(false);
});
