import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import twitterText from 'twitter-text';
import { createXTokenProvider } from './x-auth.js';

const TAGS = ['#LookingForPlayers', '#MultiplayerGame', '#ThreeJS', '#IndieGame', '#GameDev', '#StrategyGame', '#JavaScript'];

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

export function createXWarRoomNotifier({ store, tokenProvider, fetcher = fetch, now = Date.now, log = message => console.warn(message) }) {
  const operations = new Set();
  let closed = false, cooldownUntil = 0, disabled = false;
  const report = reason => log(`War Room X notification: ${reason}.`);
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
      const timer = setTimeout(() => controller.abort(), Math.min(15_000, 60_000 - (now() - createdAt)));
      let submitted = false;
      try {
        const accessToken = await tokenProvider.accessToken(controller.signal);
        if (controller.signal.aborted || closed || now() < createdAt || now() - createdAt >= 60_000) { report('expired or cancelled'); return; }
        if (now() < cooldownUntil || disabled) { report('provider cooldown or disabled'); return; }
        const fingerprint = createHash('sha256').update(text.toLowerCase().replace(/\s+/g, ' ')).digest('hex');
        const reserved = store.reserveXPost(new Date(now()).toISOString().slice(0, 10), fingerprint);
        if (reserved !== 'reserved') { report(reserved); return; }
        submitted = true;
        const response = await fetcher('https://api.x.com/2/tweets', {
          method: 'POST', signal: controller.signal,
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        if (!response.ok) {
          if (response.status === 429) {
            const retry = response.headers.get('retry-after');
            const duration = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now();
            cooldownUntil = now() + (Number.isFinite(duration) && duration > 0 ? duration : 15 * 60_000);
          }
          if (response.status === 401 || response.status === 403) disabled = true;
          report(`provider rejected HTTP ${response.status}; no retry`);
          return;
        }
        const result = await response.json();
        if (typeof result?.data?.id !== 'string' || !/^\d+$/.test(result.data.id))
          throw new Error('Invalid X success response');
        report('posted');
      } catch (_error) {
        report(submitted ? 'ambiguous POST outcome; no retry' : 'authorization or attempt persistence failed; no post sent');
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
