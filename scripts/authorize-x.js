import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { exchangeXToken, writeXTokens, X_SCOPES } from '../server/x-auth.js';

const { X_CLIENT_ID: clientId, X_CLIENT_SECRET: clientSecret, X_TOKEN_PATH: tokenPath, X_REDIRECT_URI: redirectUri } = process.env;
if (!clientId || !clientSecret || !tokenPath || !redirectUri)
  throw new Error('Set X_CLIENT_ID, X_CLIENT_SECRET, X_TOKEN_PATH and X_REDIRECT_URI in protected operator configuration.');
const redirect = new URL(redirectUri);
if (redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || !redirect.port ||
    redirect.pathname !== '/callback' || redirect.search || redirect.hash || redirect.username || redirect.password)
  throw new Error('Register an exact loopback callback such as http://127.0.0.1:8787/callback in the X console.');

const state = randomBytes(32).toString('hex'), verifier = randomBytes(32).toString('base64url');
const url = new URL('https://x.com/i/oauth2/authorize');
url.search = new URLSearchParams({
  response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
  scope: X_SCOPES.join(' '), state, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method: 'S256',
}).toString();

let used = false;
const server = createServer((request, response) => {
  const callback = new URL(request.url, redirect.origin);
  const received = Buffer.from(callback.searchParams.get('state') || '');
  if (request.method !== 'GET' || callback.pathname !== '/callback' || used ||
      received.length !== state.length || !timingSafeEqual(received, Buffer.from(state))) {
    response.writeHead(400, { 'Cache-Control': 'no-store' });
    response.end('Invalid or expired authorization callback.');
    return;
  }
  used = true;
  void (async () => {
    try {
      const code = callback.searchParams.get('code');
      if (!code || callback.searchParams.has('error')) throw new Error('Authorization was declined.');
      const signal = AbortSignal.timeout(15_000);
      const tokens = await exchangeXToken({
        clientId, clientSecret, signal,
        parameters: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier },
      });
      const identity = await fetch('https://api.x.com/2/users/me', {
        signal, headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!identity.ok) throw new Error('Could not verify the authorized X account.');
      const account = (await identity.json()).data;
      if (account?.username?.toLowerCase() !== 'dragonislesapp')
        throw new Error('Authorize only the dragonislesapp account.');
      await writeXTokens(tokenPath, { ...tokens, accountId: account.id });
      response.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      response.end('Owner authorized. Private credentials saved locally. Close this tab.');
      console.log('Owner authorized; private token file written. No post was sent.');
    } catch (_error) {
      response.writeHead(400, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      response.end('Authorization failed. Check app settings and the owner account, then run the helper again.');
      console.error('X authorization failed; no credentials were printed. Check callback, scopes, account and private file permissions.');
      process.exitCode = 1;
    } finally {
      clearTimeout(expiry);
      server.close();
    }
  })();
});
const expiry = setTimeout(() => {
  console.error('X authorization expired. Run the helper again.');
  process.exitCode = 1;
  server.close();
}, 5 * 60_000);
server.on('error', () => {
  clearTimeout(expiry);
  console.error('Could not bind the private OAuth callback. Check its port.');
  process.exitCode = 1;
});
server.listen(Number(redirect.port), '127.0.0.1', () => {
  console.log('Open this authorization URL in your own browser, signed in as dragonislesapp:');
  console.log(url.href);
});
