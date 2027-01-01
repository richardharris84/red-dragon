import { createHash } from 'node:crypto';

const isTransportFailure = error => error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error?.name);

export class VerificationError extends Error {
  constructor(message, code = 'VERIFICATION_FAILED') {
    super(message);
    this.code = code;
  }
}

export function createTurnstileVerifier(options = {}) {
  const enabled = options.enabled ?? process.env.TURNSTILE_ENABLED ?? 'false';
  if (![true, false, 'true', 'false'].includes(enabled)) throw new Error('TURNSTILE_ENABLED must be true or false.');
  if (enabled === false || enabled === 'false') return null;
  const secret = options.secret ?? process.env.TURNSTILE_SECRET_KEY;
  const hostnames = options.hostnames ?? (process.env.TURNSTILE_ALLOWED_HOSTNAMES || '').split(',').map(value => value.trim()).filter(Boolean);
  if (typeof secret !== 'string' || !secret.trim() || !Array.isArray(hostnames) || !hostnames.length ||
      hostnames.some(hostname => typeof hostname !== 'string' || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(hostname))) {
    throw new Error('Enabled Turnstile requires a secret and exact TURNSTILE_ALLOWED_HOSTNAMES.');
  }
  const fallback = options.fallback ?? process.env.TURNSTILE_FALLBACK ?? 'limited';
  if (!['limited', 'off'].includes(fallback)) throw new Error('TURNSTILE_FALLBACK must be limited or off.');
  const fetcher = options.fetcher ?? globalThis.fetch;
  const tokens = new Map();
  // Admissions without a token, for browsers where the widget never completes. The global cap covers rotating addresses.
  let unverified = [];
  const admitUnverified = ip => {
    const now = Date.now();
    unverified = unverified.filter(entry => now - entry.at < 600_000);
    if (unverified.length >= 20 || unverified.filter(entry => entry.ip === ip).length >= 3) {
      throw new VerificationError('The bot check is not responding and the backup limit was reached. Please wait 10 minutes and try again.', 'VERIFICATION_BUSY');
    }
    unverified.push({ ip, at: now });
    console.warn('Admitting a request without a bot check.', { recent: unverified.length });
    return { degraded: true };
  };
  let active = 0, lastWarning = -Infinity, degradedCount = 0;
  const unavailable = reason => {
    degradedCount++;
    if (Date.now() - lastWarning >= 60_000) {
      console.warn('Turnstile provider unavailable; temporarily allowing game admission.', { reason, admissions: degradedCount });
      lastWarning = Date.now(); degradedCount = 0;
    }
    return { degraded: true };
  };
  const verify = async (token, action, ip = 'unknown') => {
    if (token === undefined && fallback === 'limited' && ['create', 'join'].includes(action)) return admitUnverified(ip);
    if (typeof token !== 'string' || !token.trim() || token.length > 2048) {
      throw new VerificationError('Complete the bot check before creating or joining a room. Reload if your game is out of date.', 'VERIFICATION_REQUIRED');
    }
    if (!['create', 'join'].includes(action)) throw new VerificationError('Unsupported bot check action.');
    const now = Date.now();
    for (const [key, entry] of tokens) if (!entry.pending && entry.expires <= now) tokens.delete(key);
    const key = createHash('sha256').update(token).digest('hex');
    if (tokens.has(key)) throw new VerificationError('This bot check was already used. Please try again.');
    if (active >= 4 || tokens.size >= 4096) throw new VerificationError('Bot verification is busy. Please try again.', 'VERIFICATION_BUSY');
    const entry = { pending: true, expires: now + 300_000 };
    tokens.set(key, entry); active++;
    let admitted = false;
    try {
      let response;
      try {
        response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret, response: token }), signal: AbortSignal.timeout(5000),
        });
      } catch (error) {
        if (!isTransportFailure(error)) throw error;
        admitted = true;
        return unavailable('transport');
      }
      if (response.status >= 500 && response.status <= 599) {
        admitted = true;
        return unavailable('service');
      }
      if (!response.ok) throw new VerificationError('Bot verification is unavailable. Please try again.');
      let result;
      try { result = await response.json(); }
      catch (error) {
        if (isTransportFailure(error)) {
          admitted = true;
          return unavailable('transport');
        }
        throw new VerificationError('Bot verification returned an invalid response. Please try again.');
      }
      if (result?.success !== true || !hostnames.includes(result.hostname) || result.action !== action) {
        throw new VerificationError('The bot check failed or expired. Please try again.');
      }
      admitted = true;
      return { degraded: false };
    } finally {
      active--; entry.pending = false;
      if (!admitted) tokens.delete(key);
    }
  };
  verify.fallback = fallback === 'limited';
  return verify;
}
