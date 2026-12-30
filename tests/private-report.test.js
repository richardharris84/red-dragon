import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../private-report/index.js';
import { storeSyntheticEvent } from '../private-report/events.js';

const now = Date.parse('2026-12-30T12:00:00Z');
const day = 24 * 60 * 60 * 1000;
const context = (email = 'owner@example.test', aud = 'report-audience') => ({
  access: { aud, getIdentity: async () => ({ email }) },
});

function database() {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(new URL('../private-report/schema.sql', import.meta.url), 'utf8'));
  return {
    sqlite,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async all() { return { success: true, results: sqlite.prepare(sql).all(...args) }; },
            async run() {
              const result = sqlite.prepare(sql).run(...args);
              return { success: true, meta: { changes: result.changes } };
            },
          };
        },
      };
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
  return { PRIVATE_REPORT_DB: db, REPORT_ACCESS_AUD: 'report-audience', REPORT_OWNER_EMAIL: 'owner@example.test' };
}

function request(form, path = '/') {
  return new Request(`https://report.example.test${path}`, form ? {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  } : undefined);
}

function insert(db, id, time, options = {}) {
  db.sqlite.prepare(`INSERT INTO report_events
    (id, occurred_at_ms, event_type, ip, visit_id, room_id, commander) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, time, options.type ?? 'visit', options.ip ?? null, options.visit ?? null, options.room ?? null, options.commander ?? null);
}

afterEach(() => vi.useRealTimers());

describe('private report prototype', () => {
  it('requires the configured Access audience and owner on every path and ignores spoofed headers', async () => {
    const db = database();
    try {
      const settings = env(db);
      const forged = new Request('https://report.example.test/', { headers: { 'Cf-Access-Authenticated-User-Email': 'owner@example.test' } });
      for (const [req, config, ctx] of [
        [forged, settings, {}],
        [request(null, '/unknown'), settings, context('other@example.test')],
        [request(), settings, context('owner@example.test', 'wrong-audience')],
        [request(), { ...settings, REPORT_ACCESS_AUD: '' }, context()],
        [request(), { ...settings, REPORT_OWNER_EMAIL: '' }, context()],
      ]) expect((await worker.fetch(req, config, ctx)).status).toBe(403);
      expect((await worker.fetch(request(), settings, context('OWNER@example.test'))).status).toBe(200);
      expect((await worker.fetch(request(null, '/unknown'), settings, context())).status).toBe(404);
    } finally { db.sqlite.close(); }
  });

  it('filters windows and exact IP and room, escapes values, and never caches the report', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      insert(db, 'selected', now - day, { ip: '192.0.2.1', room: 'ROOM', commander: '<script>alert(1)</script>' });
      insert(db, 'old', now - 4 * day, { ip: '192.0.2.1', room: 'ROOM', commander: 'old-event' });
      insert(db, 'other', now - day, { ip: '192.0.2.2', room: 'ROOM', commander: 'other-event' });
      insert(db, 'future', now + 1, { ip: '192.0.2.1', room: 'ROOM', commander: 'future-event' });
      const result = await worker.fetch(request({ window: '72h', ip: '192.0.2.1', room: 'ROOM' }), env(db), context());
      const html = await result.text();
      expect(result.headers.get('cache-control')).toBe('no-store');
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).not.toContain('<script>');
      expect(html).not.toContain('old-event');
      expect(html).not.toContain('other-event');
      expect(html).not.toContain('future-event');
      expect(html).toContain('Showing 1 event(s)');
      expect((await worker.fetch(request({ window: '90d' }), env(db), context())).status).toBe(400);
      expect((await worker.fetch(request({ room: 'x'.repeat(129) }), env(db), context())).status).toBe(400);
    } finally { db.sqlite.close(); }
  });

  it('paginates tied timestamps without losing or duplicating events', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      for (let i = 0; i < 101; i++) insert(db, `id-${String(i).padStart(3, '0')}`, now, { commander: `name-${i}` });
      const first = await (await worker.fetch(request(), env(db), context())).text();
      expect(first).toContain('Showing 100 event(s)');
      expect(first).toContain('more results are available');
      const beforeTime = first.match(/name="before_time" value="([^"]+)"/)[1];
      const beforeId = first.match(/name="before_id" value="([^"]+)"/)[1];
      const second = await (await worker.fetch(request({ window: '24h', before_time: beforeTime, before_id: beforeId }), env(db), context())).text();
      expect(second).toContain('Showing 1 event(s)');
      expect(second).toContain('name-0');
      expect(second).not.toContain('Next page');
    } finally { db.sqlite.close(); }
  });

  it('links an IP filter to game events through visits in the requested period', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      insert(db, 'visit-a', now - day, { ip: '192.0.2.1', visit: 'subject-a', commander: 'matching-visit' });
      insert(db, 'visit-b', now - day, { ip: '192.0.2.2', visit: 'subject-b', commander: 'other-visit' });
      insert(db, 'visit-old', now - 4 * day, { ip: '192.0.2.1', visit: 'subject-old' });
      insert(db, 'game-a', now, { type: 'match_started', visit: 'subject-a', room: 'ROOM', commander: 'matching-game' });
      insert(db, 'game-b', now, { type: 'match_started', visit: 'subject-b', room: 'ROOM', commander: 'other-game' });
      insert(db, 'game-old', now, { type: 'match_started', visit: 'subject-old', room: 'ROOM', commander: 'old-linked-game' });
      const byIp = await (await worker.fetch(request({ window: '72h', ip: '192.0.2.1' }), env(db), context())).text();
      expect(byIp).toContain('matching-visit');
      expect(byIp).toContain('matching-game');
      expect(byIp).not.toContain('other-visit');
      expect(byIp).not.toContain('other-game');
      expect(byIp).not.toContain('old-linked-game');
      const byRoom = await (await worker.fetch(request({ window: '72h', ip: '192.0.2.1', room: 'ROOM' }), env(db), context())).text();
      expect(byRoom).toContain('matching-game');
      expect(byRoom).not.toContain('matching-visit');
      expect(byRoom).toContain('Showing 1 event(s)');
    } finally { db.sqlite.close(); }
  });

  it('uses the exact requested time window, including its boundary', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      for (const [window, hours] of [['24h', 24], ['72h', 72], ['7d', 168], ['30d', 720]]) {
        db.sqlite.prepare('DELETE FROM report_events').run();
        insert(db, 'boundary', now - hours * 60 * 60 * 1000, { commander: 'at-boundary' });
        insert(db, 'outside', now - hours * 60 * 60 * 1000 - 1, { commander: 'outside-window' });
        const html = await (await worker.fetch(request({ window }), env(db), context())).text();
        expect(html).toContain('at-boundary');
        expect(html).not.toContain('outside-window');
      }
    } finally { db.sqlite.close(); }
  });

  it('surfaces database errors instead of showing an empty report', async () => {
    const db = database();
    try {
      db.sqlite.exec('DROP TABLE report_events');
      await expect(worker.fetch(request(), env(db), context())).rejects.toThrow('no such table');
    } finally { db.sqlite.close(); }
  });

  it('deletes only events older than 90 days and reports cleanup failures', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      insert(db, 'expired', now - 90 * day - 1);
      insert(db, 'boundary', now - 90 * day);
      await worker.scheduled({}, env(db));
      expect(db.sqlite.prepare('SELECT id FROM report_events').all()).toEqual([{ id: 'boundary' }]);
      db.sqlite.exec("CREATE TRIGGER reject_cleanup BEFORE DELETE ON report_events BEGIN SELECT RAISE(FAIL, 'cleanup failed'); END");
      vi.setSystemTime(now + 1);
      await expect(worker.scheduled({}, env(db))).rejects.toThrow('cleanup failed');
      expect(db.sqlite.prepare('SELECT cutoff_ms FROM report_retention').get().cutoff_ms).toBe(now - 90 * day);
    } finally { db.sqlite.close(); }
  });

  it('stores bounded synthetic events and deduplicates unchanged retries', async () => {
    const db = database();
    try {
      const event = {
        id: '00000000-0000-4000-8000-000000000001', schema_version: 1,
        occurred_at_ms: now - day, event_type: 'match_ended', room_id: 'ROOM',
        match_id: 'MATCH', commander: 'Synthetic commander', units_completed: 20,
      };
      expect(await storeSyntheticEvent(db, event, now)).toBe('stored');
      expect(await storeSyntheticEvent(db, event, now)).toBe('duplicate');
      await expect(storeSyntheticEvent(db, { ...event, units_completed: 21 }, now)).rejects.toThrow('conflicts');
      expect(db.sqlite.prepare('SELECT units_completed FROM report_events').get().units_completed).toBe(20);
    } finally { db.sqlite.close(); }
  });

  it('rejects unknown, invalid, expired or future event data without storing it', async () => {
    const db = database();
    try {
      const event = {
        id: '00000000-0000-4000-8000-000000000001', schema_version: 1,
        occurred_at_ms: now, event_type: 'match_ended', room_id: 'ROOM', match_id: 'MATCH',
      };
      for (const change of [
        { chat: 'not allowed' }, { schema_version: 2 }, { event_type: 'unknown' },
        { room_id: null }, { match_id: null }, { commander: 'x'.repeat(101) },
        { ip: '\n' }, { units_completed: -1 }, { player_count: 1001 },
        { occurred_at_ms: now + 1 }, { occurred_at_ms: now - 90 * day - 1 },
        { id: 'not-a-uuid' },
      ]) await expect(storeSyntheticEvent(db, { ...event, ...change }, now)).rejects.toThrow();
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });

  it('rejects late retries below a monotonic retention watermark and missing watermarks', async () => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    const db = database();
    try {
      const event = {
        id: '00000000-0000-4000-8000-000000000001', schema_version: 1,
        occurred_at_ms: now - 90 * day, event_type: 'visit', visit_id: 'synthetic-visit',
      };
      await worker.scheduled({}, env(db));
      vi.setSystemTime(now + day);
      await worker.scheduled({}, env(db));
      vi.setSystemTime(now);
      await worker.scheduled({}, env(db));
      expect(db.sqlite.prepare('SELECT cutoff_ms FROM report_retention').get().cutoff_ms).toBe(now - 89 * day);
      await expect(storeSyntheticEvent(db, event, now)).rejects.toThrow('watermark');
      const recent = { ...event, occurred_at_ms: now };
      await storeSyntheticEvent(db, recent, now);
      db.sqlite.prepare('UPDATE report_retention SET cutoff_ms = ?').run(now + 1);
      await expect(storeSyntheticEvent(db, recent, now)).rejects.toThrow('watermark');
      expect(await (await worker.fetch(request(), env(db), context())).text()).toContain('Showing 0 event(s)');
      db.sqlite.prepare('DELETE FROM report_retention').run();
      await expect(storeSyntheticEvent(db, recent, now)).rejects.toThrow('watermark');
      await expect(worker.scheduled({}, env(db))).rejects.toThrow('watermark');
      await expect(worker.fetch(request(), env(db), context())).rejects.toThrow('watermark');
    } finally { db.sqlite.close(); }
  });
});
