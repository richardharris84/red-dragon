import { randomBytes } from 'node:crypto';
import { mkdir, readFile, open, rename, unlink, lstat } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

const TOKEN_ENDPOINT = 'https://api.x.com/2/oauth2/token';
export const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'offline.access', 'media'];

export function validateXTokens(value) {
  if (!value || typeof value.accessToken !== 'string' || !value.accessToken ||
      typeof value.refreshToken !== 'string' || !value.refreshToken ||
      !Number.isFinite(value.expiresAt) || typeof value.accountId !== 'string' || !/^\d+$/.test(value.accountId))
    throw new Error('Invalid private X token file; authorize the owner again.');
  if (!Array.isArray(value.scopes) || !X_SCOPES.every(scope => value.scopes.includes(scope)))
    throw new Error('X tokens need media permission; authorize the owner again and replace the private token file.');
  return value;
}

async function privateDirectory(path) {
  if (!path || !isAbsolute(path)) throw new Error('X_TOKEN_PATH must be an absolute path in a dedicated private directory.');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const directory = await lstat(dirname(path));
  if (!directory.isDirectory() || (process.platform !== 'win32' && (directory.mode & 0o077)))
    throw new Error('X token directory must be private to the server user (mode 0700).');
}

export async function readXTokens(path) {
  await privateDirectory(path);
  const file = await lstat(path);
  if (!file.isFile() || file.size > 16_384 || (process.platform !== 'win32' && (file.mode & 0o077)))
    throw new Error('X token file must be a small private regular file (mode 0600).');
  return validateXTokens(JSON.parse(await readFile(path, 'utf8')));
}

export async function writeXTokens(path, tokens) {
  validateXTokens(tokens);
  await privateDirectory(path);
  const temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`;
  let created = false;
  try {
    const file = await open(temporary, 'wx', 0o600);
    created = true;
    try {
      await file.writeFile(JSON.stringify(tokens));
      await file.sync();
    } finally { await file.close(); }
    await rename(temporary, path);
  }
  catch (error) {
    if (created) await unlink(temporary);
    throw error;
  }
}

export async function exchangeXToken({ clientId, clientSecret, parameters, signal, fetcher = fetch }) {
  const response = await fetcher(TOKEN_ENDPOINT, {
    method: 'POST', signal,
    headers: {
      Authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(parameters).toString(),
  });
  if (!response.ok) throw new Error(`X token exchange rejected (HTTP ${response.status}); re-authorize if credentials were revoked.`);
  const value = await response.json();
  if (typeof value.access_token !== 'string' || !value.access_token ||
      typeof value.refresh_token !== 'string' || !value.refresh_token ||
      !Number.isFinite(value.expires_in) || value.expires_in <= 0 ||
      value.token_type?.toLowerCase() !== 'bearer' ||
      typeof value.scope !== 'string' || !X_SCOPES.every(scope => value.scope.split(' ').includes(scope)))
    throw new Error('X token exchange returned incomplete credentials or scopes.');
  return {
    accessToken: value.access_token, refreshToken: value.refresh_token,
    expiresAt: Date.now() + value.expires_in * 1000, scopes: value.scope.split(' '),
  };
}

export function createXTokenProvider({ clientId, clientSecret, tokenPath, fetcher = fetch, now = Date.now }) {
  let tokens, refreshing, failure;
  return {
    async accessToken(signal) {
      if (failure) throw new Error('X authorization disabled after a token failure; repair credentials and restart.');
      if (!refreshing) {
        refreshing = (async () => {
          try {
            tokens ??= await readXTokens(tokenPath);
            if (tokens.expiresAt <= now() + 30_000) {
              const renewed = await exchangeXToken({
                clientId, clientSecret, fetcher, signal,
                parameters: { grant_type: 'refresh_token', refresh_token: tokens.refreshToken },
              });
              tokens = { ...renewed, accountId: tokens.accountId };
              await writeXTokens(tokenPath, tokens);
            }
            return tokens.accessToken;
          } catch (_error) {
            failure = true;
            throw new Error('X token load, refresh or persistence failed; repair credentials and restart.');
          }
        })();
      }
      try { return await refreshing; }
      finally { refreshing = null; }
    },
  };
}
