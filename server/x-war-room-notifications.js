import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import twitterText from 'twitter-text';
import { createXTokenProvider } from './x-auth.js';

const TAGS = ['#LookingForPlayers', '#MultiplayerGame', '#ThreeJS', '#IndieGame', '#GameDev', '#StrategyGame', '#JavaScript'];

class XMediaUploadError extends Error {
  constructor(response) {
    super('X media upload rejected.');
    this.status = response.status;
    this.retryAfter = response.headers.get('retry-after');
  }
}

export function createXWarRoomMedia({
  fetcher = fetch, now = Date.now,
  readImage = signal => readFile(new URL('./assets/war-room-announcement.jpg', import.meta.url), { signal }),
} = {}) {
  let cached, uploading;
  return {
    async mediaId(accessToken, signal) {
      if (cached && now() < cached.expiresAt - 30_000) return cached.id;
      uploading ??= (async () => {
        const image = await readImage(signal);
        if (!image.length || image.length > 5_000_000 || image[0] !== 0xff || image[1] !== 0xd8)
          throw new Error('X promotional image must be a JPEG no larger than 5 MB.');
        if (signal.aborted) throw signal.reason;
        const body = new FormData();
        body.append('media', new Blob([image], { type: 'image/jpeg' }), 'war-room-announcement.jpg');
        body.append('media_category', 'tweet_image');
        const startedAt = now();
        const response = await fetcher('https://api.x.com/2/media/upload', {
          method: 'POST', signal, headers: { Authorization: `Bearer ${accessToken}` }, body,
        });
        if (!response.ok) throw new XMediaUploadError(response);
        const result = await response.json(), data = result?.data;
        if (result?.errors?.length || typeof data?.id !== 'string' || !/^\d+$/.test(data.id) ||
            !Number.isFinite(data.expires_after_secs) || data.expires_after_secs <= 30 ||
            (data.processing_info && data.processing_info.state !== 'succeeded'))
          throw new Error('Invalid or unprocessed X media upload response.');
        const expiresAt = startedAt + data.expires_after_secs * 1000;
        if (!Number.isSafeInteger(expiresAt) || now() >= expiresAt - 30_000)
          throw new Error('X media expired before use.');
        cached = { id: data.id, expiresAt };
        return data.id;
      })().finally(() => { uploading = null; });
      return uploading;
    },
  };
}

function publicName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('unsafe-name');
  const name = value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').trim();
  if (!name || twitterText.extractUrls(name).length ||
      name.split(/[\s()[\],;]+/).some(part => isIP(part)) ||
      (name.match(/[0-9a-f:.]*:[0-9a-f:.]+/gi) || []).some(part => isIP(part) || isIP(part.replace(/^:|:$/g, ''))) ||
      /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(name))
    throw new Error('unsafe-name');
  return name.replace(/@/g, '(at)').replace(/#/g, '');
}

export function formatXWarRoom({ roomName, commanderName }) {
  const text = `A new War Room has been created in the Red Dragon Isles!\nPlay Online for FREE: https://dragonisles.app/\nRoom: ${publicName(roomName)}\nCommander: ${publicName(commanderName)}`;
  for (let count = TAGS.length; count >= 0; count--) {
    const candidate = text + (count ? `\n${TAGS.slice(0, count).join(' ')}` : '');
    if (twitterText.parseTweet(candidate).valid) return candidate;
  }
  throw new Error('length');
}

export function createXWarRoomNotifier({
  store, tokenProvider, fetcher = fetch, now = Date.now,
  mediaProvider = createXWarRoomMedia({ fetcher, now }), log = message => console.warn(message),
}) {
  const operations = new Set();
  let closed = false, cooldownUntil = 0, disabled = false;
  const report = reason => log(`War Room X notification: ${reason}.`);
  const providerFailure = (status, retryAfter, stage) => {
    if (status === 429) {
      const duration = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now();
      cooldownUntil = now() + (Number.isFinite(duration) && duration > 0 ? duration : 15 * 60_000);
    }
    if (status === 401 || status === 403) disabled = true;
    report(`${stage} rejected HTTP ${status}; no retry`);
  };
  return {
    async roomCreated({ roomName, commanderName, createdAt }) {
      if (closed || disabled) { report('disabled'); return; }
      if (!Number.isFinite(createdAt) || now() < createdAt || now() - createdAt >= 60_000) { report('expired'); return; }
      if (now() < cooldownUntil) { report('provider cooldown'); return; }
      if (operations.size >= 2) { report('concurrency limit; skipped without queueing'); return; }
      let text;
      try { text = formatXWarRoom({ roomName, commanderName }); }
      catch (error) { report(error.message === 'length' ? 'post exceeds weighted length' : 'unsafe names'); return; }
      const controller = new AbortController();
      operations.add(controller);
      const deadline = Math.min(now() + 15_000, createdAt + 60_000);
      const expired = () => controller.signal.aborted || closed || now() < createdAt || now() >= deadline;
      const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - now()));
      let submitted = false, uploading = false;
      try {
        const accessToken = await tokenProvider.accessToken(controller.signal);
        if (expired()) { report('expired or cancelled'); return; }
        if (now() < cooldownUntil || disabled) { report('provider cooldown or disabled'); return; }
        const fingerprint = createHash('sha256').update(text.toLowerCase().replace(/\s+/g, ' ')).digest('hex');
        const reserved = store.reserveXPost(new Date(now()).toISOString().slice(0, 10), fingerprint);
        if (reserved !== 'reserved') { report(reserved); return; }
        uploading = true;
        const mediaId = await mediaProvider.mediaId(accessToken, controller.signal);
        if (expired()) { report('expired or cancelled'); return; }
        if (now() < cooldownUntil || disabled) { report('provider cooldown or disabled'); return; }
        submitted = true;
        const response = await fetcher('https://api.x.com/2/tweets', {
          method: 'POST', signal: controller.signal,
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, media: { media_ids: [mediaId] } }),
        });
        if (!response.ok) {
          providerFailure(response.status, response.headers.get('retry-after'), 'provider');
          return;
        }
        const result = await response.json();
        if (typeof result?.data?.id !== 'string' || !/^\d+$/.test(result.data.id))
          throw new Error('Invalid X success response');
        report('posted');
      } catch (error) {
        if (error instanceof XMediaUploadError) providerFailure(error.status, error.retryAfter, 'media upload');
        else report(submitted ? 'ambiguous POST outcome; no retry' :
          uploading ? 'media upload failed; no post sent; no retry' :
            'authorization or attempt persistence failed; no post sent; check owner media permission');
      } finally {
        clearTimeout(timer);
        operations.delete(controller);
      }
    },
    async close() {
      closed = true;
      for (const controller of operations) controller.abort();
    },
  };
}

export function configureXWarRoomNotifier(store, env = process.env) {
  if (env.X_POSTING_ENABLED && !['true', 'false'].includes(env.X_POSTING_ENABLED))
    throw new Error('X_POSTING_ENABLED must be true or false.');
  if (env.X_POSTING_ENABLED !== 'true') return null;
  if (!env.X_CLIENT_ID?.trim() || !env.X_CLIENT_SECRET?.trim() || !env.X_TOKEN_PATH?.trim())
    throw new Error('Set protected X_CLIENT_ID, X_CLIENT_SECRET and absolute X_TOKEN_PATH before enabling X.');
  const tokenProvider = createXTokenProvider({
    clientId: env.X_CLIENT_ID, clientSecret: env.X_CLIENT_SECRET, tokenPath: env.X_TOKEN_PATH,
  });
  return createXWarRoomNotifier({ store, tokenProvider });
}
