import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { MatchStore } from './store.js';
import { GameService } from './service.js';
import { MatchMetrics } from './match-metrics.js';
import { PrivateGameDelivery } from './private-game-delivery.js';
import { createWarRoomNotifier } from './war-room-notifications.js';
import { configureXWarRoomNotifier } from './x-war-room-notifications.js';
import { createJoshHandler } from './josh.js';
import { createTurnstileVerifier } from './turnstile.js';
import { VERSION } from '../shared/content.js';

export async function startServer(options = {}) {
  const port = options.port ?? Number(process.env.PORT || 3001);
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const origins = options.origins ?? (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173').split(',').map(s => s.trim());
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port number.');
  if (process.env.NODE_ENV === 'production' && !process.env.ALLOWED_ORIGINS && !options.origins) throw new Error('Set ALLOWED_ORIGINS to your exact Pages origin.');
  const maxRooms = options.maxRooms ?? Number(process.env.MAX_ROOMS || 100);
  if (!Number.isInteger(maxRooms) || maxRooms < 1) throw new Error('MAX_ROOMS must be a positive integer.');
  const verifyAdmission = createTurnstileVerifier(options.turnstile);
  const store = new MatchStore(options.database ?? process.env.DATABASE_PATH ?? './data/matches.sqlite', maxRooms);
  let matchMetrics;
  try {
    matchMetrics = options.matchMetrics ?? new MatchMetrics({ url: process.env.MATCH_ANALYTICS_URL, token: process.env.MATCH_ANALYTICS_TOKEN });
    matchMetrics.attachStore?.(store);
  }
  catch (error) {
    await matchMetrics?.close();
    store.close();
    throw error;
  }
  const privateOptions = options.privateAnalytics ?? {
    url: process.env.PRIVATE_REPORT_GAME_URL, token: process.env.PRIVATE_REPORT_GAME_TOKEN,
  };
  let privateDelivery = options.privateDelivery, ownsPrivateDelivery = false;
  if (!privateDelivery && (privateOptions.url || privateOptions.token)) {
    try {
      privateDelivery = new PrivateGameDelivery(privateOptions);
      ownsPrivateDelivery = true;
    } catch (error) {
      console.error(`Private game analytics is disabled: ${error.message}`);
    }
  }
  const warRoomNotifier = options.warRoomNotifier ?? createWarRoomNotifier({
    appPassword: process.env.WAR_ROOM_EMAIL_APP_PASSWORD,
  });
  const ownsWarRoomNotifier = !options.warRoomNotifier && Boolean(warRoomNotifier);
  if (!warRoomNotifier && process.env.NODE_ENV === 'production')
    console.warn('War Room email notifications are disabled; configure WAR_ROOM_EMAIL_APP_PASSWORD.');
  let xWarRoomNotifier = options.xWarRoomNotifier;
  if (!xWarRoomNotifier) {
    try { xWarRoomNotifier = configureXWarRoomNotifier(store); }
    catch (error) { console.error(`War Room X notifications are disabled: ${error.message}`); }
  }
  const ownsXWarRoomNotifier = !options.xWarRoomNotifier && Boolean(xWarRoomNotifier);
  if (!xWarRoomNotifier && process.env.NODE_ENV === 'production')
    console.warn('War Room X notifications are disabled; owner authorization and explicit X_POSTING_ENABLED=true are required.');
  let service;
  try {
    service = new GameService(store, { ...options, matchMetrics, privateDelivery, warRoomNotifier, xWarRoomNotifier, verifyAdmission });
    await service.checkpointWriter?.ready;
  }
  catch (error) {
    if (service) {
      try { await service.close(); }
      catch (closeError) { console.error(`Checkpoint worker shutdown failed: ${closeError.message}`); }
    }
    if (ownsPrivateDelivery) privateDelivery.close();
    if (ownsWarRoomNotifier) await warRoomNotifier.close();
    if (ownsXWarRoomNotifier) await xWarRoomNotifier.close();
    await matchMetrics.close(); store.close(); throw error;
  }
  const askJosh = createJoshHandler(origins, { ...options.josh, archive: store });
  const http = createServer((request, response) => {
    if (request.url === '/ask-josh') { void askJosh(request, response); return; }
    const healthy = ![...service.rooms.values()].some(room => room.fault);
    response.writeHead(request.url === '/healthz' ? (healthy ? 200 : 503) : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(request.url === '/healthz' ? { ok: healthy, service: 'red-dragon-isles', version: VERSION } : { error: 'Not found' }));
  });
  const wss = new WebSocketServer({
    noServer: true, maxPayload: 16 * 1024,
    perMessageDeflate: {
      serverNoContextTakeover: true, clientNoContextTakeover: true,
      zlibDeflateOptions: { level: 1, memLevel: 4 }, concurrencyLimit: 4, threshold: 1024,
    },
  });
  http.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws' || !origins.includes(request.headers.origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    // Behind Render's proxy the socket address is the proxy's, so prefer the edge headers.
    const ip = [request.headers['cf-connecting-ip'], request.headers['true-client-ip'],
      request.headers['x-forwarded-for']?.split(',')[0], request.socket.remoteAddress]
      .map(value => String(value || '').trim()).find(isIP);
    wss.handleUpgrade(request, socket, head, client => service.attach(client, ip));
  });
  try {
    await new Promise((resolveListen, reject) => {
      http.once('error', reject);
      http.listen(port, host, resolveListen);
    });
  } catch (error) {
    try { await service.close(); }
    catch (closeError) { console.error(`Service shutdown failed: ${closeError.message}`); }
    if (ownsPrivateDelivery) privateDelivery.close();
    if (ownsWarRoomNotifier) await warRoomNotifier.close();
    if (ownsXWarRoomNotifier) await xWarRoomNotifier.close();
    await matchMetrics.close(); store.close();
    throw error;
  }
  return {
    http, store, service, port: http.address().port,
    close: async () => {
      try { await service.close(); }
      finally {
        if (ownsPrivateDelivery) privateDelivery.close();
        if (ownsWarRoomNotifier) await warRoomNotifier.close();
        if (ownsXWarRoomNotifier) await xWarRoomNotifier.close();
        await new Promise(resolveClose => wss.close(resolveClose));
        await new Promise((resolveClose, reject) => http.close(error => error ? reject(error) : resolveClose()));
        await matchMetrics.close();
        store.close();
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = await startServer();
  console.log(`Red Dragon Isles server listening on port ${app.port}`);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
