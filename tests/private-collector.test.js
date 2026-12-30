import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import collector from '../private-report/collector.js';
import report from '../private-report/index.js';
import { PrivateGameDelivery } from '../server/private-game-delivery.js';
import { GameService } from '../server/service.js';
import { MatchStore } from '../server/store.js';

const now = Date.parse('2026-12-30T12:00:00Z');
const origin = 'https://game.example.test';
const gameToken = 'g'.repeat(40);
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function database() {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(new URL('../private-report/schema.sql', import.meta.url), 'utf8'));
  return {
    sqlite,
    prepare(sql) {
      return { bind(...args) { return { sql, args }; } };
    },
    async batch(statements) {
      return sqlite.transaction(() => statements.map(statement => {
        const prepared = sqlite.prepare(statement.sql);
        if (prepared.reader) return { success: true, results: prepared.all(...statement.args) };
        const result = prepared.run(...statement.args);
        return { success: true, meta: { changes: result.changes } };
      }))();
    },
  };
}

function env(db) {
  return {
    COLLECTION_ENABLED: 'true', PRIVATE_REPORT_DB: db, PUBLIC_ORIGIN: origin,
    PRIVACY_NOTICE_URL: `${origin}/privacy`, POLICY_VERSION: 'v1',
    GAME_INGEST_TOKEN: gameToken, SUBJECT_SIGNING_KEY: 's'.repeat(40),
    COLLECTOR_LIMITER: { limit: async () => ({ success: true }) },
  };
}

function request(path, body, { country = 'US', ip = '192.0.2.1', authorization, site = origin } = {}) {
  const headers = { origin: site, 'cf-connecting-ip': ip };
  if (authorization) headers.authorization = authorization;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const result = new Request(`https://collector.example.test${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  Object.defineProperty(result, 'cf', { value: country === null ? undefined : { country } });
  return result;
}

async function prepare(settings, options) {
  const response = await collector.fetch(request('/prepare', {}, options), settings);
  expect(response.status).toBe(200);
  return response.json();
}

afterEach(() => vi.useRealTimers());

describe('private analytics collector', () => {
  it('fails closed without configuration and classifies trusted region data without recording visits', async () => {
    const db = database();
    try {
      const settings = env(db);
      expect((await collector.fetch(request('/policy'), { ...settings, COLLECTION_ENABLED: undefined })).status).toBe(503);
      expect((await collector.fetch(request('/policy'), { ...settings, PRIVACY_NOTICE_URL: '' })).status).toBe(503);
      expect((await collector.fetch(request('/policy'), { ...settings, COLLECTOR_LIMITER: null })).status).toBe(503);
      for (const [country, expected] of [['DE', true], ['US', false], [null, true], ['XX', true]]) {
        const response = await collector.fetch(request('/policy', undefined, { country }), settings);
        expect((await response.json()).requires_opt_in).toBe(expected);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });

  it('requires European consent, records trusted visit IPs, and authenticates linked game events', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings, { country: 'DE' });
      const registration = { ...prepared, decision: 'default', event_id: uuid(1) };
      expect((await collector.fetch(request('/register', registration, { country: 'DE' }), settings)).status).toBe(403);
      registration.decision = 'allow';
      expect((await collector.fetch(request('/register', registration, { country: 'DE' }), settings)).status).toBe(204);
      vi.setSystemTime(now + 100);
      expect((await collector.fetch(request('/register', registration, { country: 'DE' }), settings)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT event_type, ip, visit_id FROM report_events').get())
        .toEqual({ event_type: 'visit', ip: '192.0.2.1', visit_id: prepared.subject_id });
      expect(db.sqlite.prepare('SELECT consent_basis, policy_version FROM report_subjects').get())
        .toEqual({ consent_basis: 'allow', policy_version: 'v1' });
      const event = { id: uuid(2), schema_version: 1, occurred_at_ms: now,
        event_type: 'match_started', room_id: 'ROOM', match_id: 'MATCH', commander: 'Synthetic' };
      const game = { subject_id: prepared.subject_id, game_secret: prepared.game_secret, event };
      expect((await collector.fetch(request('/game', game), settings)).status).toBe(403);
      expect((await collector.fetch(request('/game', game, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(204);
      expect((await collector.fetch(request('/game', game, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(204);
      expect((await collector.fetch(request('/game', { ...game, event: { ...event, ip: '203.0.113.1' } }, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(400);
      expect((await collector.fetch(request('/game', { ...game, event: { ...event, commander: 'Different' } }, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(409);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(2);
      expect(db.sqlite.prepare("SELECT ip FROM report_events WHERE event_type = 'match_started'").get().ip).toBeNull();
      settings.POLICY_VERSION = 'v2';
      expect((await collector.fetch(request('/game', game, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(403);
      const revisit = { subject_id: prepared.subject_id, secret: prepared.secret, decision: 'allow', event_id: uuid(7), policy_version: 'v2' };
      expect((await collector.fetch(request('/visit', revisit, { country: 'DE' }), settings)).status).toBe(204);
      expect((await collector.fetch(request('/game', game, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT policy_version FROM report_subjects').get().policy_version).toBe('v2');
    } finally { db.sqlite.close(); }
  });

  it('withdraws linked events and prevents delayed registration and game retries from restoring them', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings);
      const registration = { ...prepared, decision: 'default', event_id: uuid(3) };
      expect((await collector.fetch(request('/register', registration), settings)).status).toBe(204);
      expect((await collector.fetch(request('/withdraw', { ...prepared, secret: 'a'.repeat(64) }), settings)).status).toBe(403);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
      expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
      expect((await collector.fetch(request('/register', registration), settings)).status).toBe(403);
      const game = { subject_id: prepared.subject_id, game_secret: prepared.game_secret, event: {
        id: uuid(4), schema_version: 1, occurred_at_ms: now, event_type: 'room_created', room_id: 'ROOM',
      } };
      expect((await collector.fetch(request('/game', game, { authorization: `Bearer ${gameToken}` }), settings)).status).toBe(403);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_subjects').get().count).toBe(0);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_revocations').get().count).toBe(1);
      vi.setSystemTime(now + 10 * 60 * 1000);
      await report.scheduled({}, settings);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_revocations').get().count).toBe(0);
      expect((await collector.fetch(request('/register', registration), settings)).status).toBe(403);
    } finally { db.sqlite.close(); }
  });

  it('blocks default-basis game credentials until an affirmative choice is recorded', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings);
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'default', event_id: uuid(20) }), settings)).status).toBe(204);
      const game = { subject_id: prepared.subject_id, game_secret: prepared.game_secret, event: {
        id: uuid(21), schema_version: 1, occurred_at_ms: now, event_type: 'room_created', room_id: 'ROOM',
      } };
      const auth = { authorization: `Bearer ${gameToken}` };
      expect((await collector.fetch(request('/game', game, auth), settings)).status).toBe(403);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      const visit = { subject_id: prepared.subject_id, secret: prepared.secret,
        decision: 'allow', event_id: uuid(22), policy_version: 'v1' };
      expect((await collector.fetch(request('/visit', visit, { country: 'DE' }), settings)).status).toBe(204);
      expect((await collector.fetch(request('/game', game, auth), settings)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(3);
      expect((await collector.fetch(request('/visit', { ...visit, decision: 'default', event_id: uuid(23) }), settings)).status).toBe(204);
      expect((await collector.fetch(request('/game', game, auth), settings)).status).toBe(403);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(4);
    } finally { db.sqlite.close(); }
  });

  it('delivers synthetic queued game events and rejects them after withdrawal', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database(), errors = [];
    try {
      const settings = env(db), prepared = await prepare(settings, { country: 'DE' });
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'allow', event_id: uuid(30) }, { country: 'DE' }), settings)).status).toBe(204);
      const delivery = new PrivateGameDelivery({
        url: 'https://collector.example.test/game', token: gameToken,
        fetcher: (url, options) => collector.fetch(new Request(url, options), settings),
        reportError: message => errors.push(message),
      });
      try {
        const credential = { subject_id: prepared.subject_id, game_secret: prepared.game_secret };
        const event = { id: uuid(31), schema_version: 1, occurred_at_ms: now, event_type: 'room_created', room_id: 'ROOM' };
        delivery.enqueue(credential, event);
        await delivery.deliver();
        expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM report_events WHERE event_type = 'room_created'").get().count).toBe(1);
        expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
        delivery.enqueue(credential, { ...event, id: uuid(32) });
        await delivery.deliver();
        expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain('HTTP 403');
      } finally { delivery.close(); }
    } finally { db.sqlite.close(); }
  });

  it('records synthetic game lifecycle events and cancels pending delivery on withdrawal', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database(), store = new MatchStore(':memory:'), errors = [];
    const settings = env(db);
    const delivery = new PrivateGameDelivery({
      url: 'https://collector.example.test/game', token: gameToken,
      fetcher: (url, options) => collector.fetch(new Request(url, options), settings),
      reportError: message => errors.push(message),
    });
    const service = new GameService(store, { autoTick: false, privateDelivery: delivery });
    const socket = new EventEmitter();
    Object.assign(socket, { readyState: 1, bufferedAmount: 0, send: vi.fn(), terminate: vi.fn(), ping: vi.fn() });
    try {
      const prepared = await prepare(settings, { country: 'DE' });
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'allow', event_id: uuid(40) }, { country: 'DE' }), settings)).status).toBe(204);
      service.attach(socket);
      const send = message => service.receive(socket, JSON.stringify(message));
      await send({ type: 'privateAnalytics', subject: { subject_id: prepared.subject_id, game_secret: prepared.game_secret } });
      await send({ type: 'create', name: 'Host', hero: 'warden', mode: 'ffa' });
      for (const slot of [1, 2]) await send({ type: 'configure', slot, controller: 'ai', hero: 'mage', team: slot });
      await send({ type: 'ready', ready: true });
      await send({ type: 'start' });
      const runtime = service.rooms.get(service.sessions.get(socket).code);
      runtime.data.game.players[0].milestones = { train: 2, build: 1 };
      runtime.data.game.players[1].eliminated = true;
      runtime.data.game.players[2].eliminated = true;
      service.tick();
      for (let i = 0; i < 3; i++) await delivery.deliver();
      expect(delivery.queue).toHaveLength(0);
      expect(db.sqlite.prepare('SELECT event_type FROM report_events ORDER BY rowid').all().map(row => row.event_type))
        .toEqual(['visit', 'room_created', 'match_started', 'match_ended']);
      expect(db.sqlite.prepare("SELECT outcome, units_completed, buildings_completed FROM report_events WHERE event_type = 'match_ended'").get())
        .toEqual({ outcome: 'victory', units_completed: 2, buildings_completed: 1 });
      service.privateEvent(service.sessions.get(socket), 'room_exited', runtime.data);
      expect(delivery.queue).toHaveLength(1);
      expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
      await send({ type: 'privateAnalytics', subject: null });
      expect(delivery.queue).toHaveLength(0);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(errors).toEqual([]);
    } finally { service.close(); delivery.close(); store.close(); db.sqlite.close(); }
  });

  it('blocks registration even if withdrawal arrives before an in-flight registration', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings);
      expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'default', event_id: uuid(5) }), settings)).status).toBe(403);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });

  it('does not record consent against a changed privacy notice', async () => {
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings, { country: 'DE' });
      settings.POLICY_VERSION = 'v2';
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'allow', event_id: uuid(11) }, { country: 'DE' }), settings)).status).toBe(409);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });

  it('still permits withdrawal for a registered subject after the signing key rotates', async () => {
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings);
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'default', event_id: uuid(10) }), settings)).status).toBe(204);
      settings.SUBJECT_SIGNING_KEY = 'r'.repeat(40);
      expect((await collector.fetch(request('/withdraw', prepared), settings)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });

  it('does not trust an IP header without Cloudflare request context', async () => {
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings, { country: null });
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'default', event_id: uuid(8) }, { country: null }), settings)).status).toBe(403);
      expect((await collector.fetch(request('/register', { ...prepared, decision: 'allow', event_id: uuid(8) }, { country: null }), settings)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT ip FROM report_events').get().ip).toBeNull();
    } finally { db.sqlite.close(); }
  });

  it('rejects forged proofs, disallowed origins, missing watermarks and rate-limit failures', async () => {
    const db = database();
    try {
      const settings = env(db), prepared = await prepare(settings);
      const registration = { ...prepared, decision: 'default', event_id: uuid(6) };
      expect((await collector.fetch(request('/register', { ...registration, subject_id: uuid(9) }), settings)).status).toBe(403);
      expect((await collector.fetch(request('/register', registration, { site: 'https://other.example.test' }), settings)).status).toBe(403);
      expect((await collector.fetch(request('/register', registration), { ...settings, COLLECTOR_LIMITER: { limit: async () => ({ success: false }) } })).status).toBe(429);
      db.sqlite.prepare('DELETE FROM report_retention').run();
      await expect(collector.fetch(request('/register', registration), settings)).rejects.toThrow('watermark');
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_subjects').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });
});
