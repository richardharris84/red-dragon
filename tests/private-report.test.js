import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../private-report/index.js';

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
            async all() { return { success: true, results: sqlite.prepare(sql).all(...args) }; },
            async run() { sqlite.prepare(sql).run(...args); return { success: true }; },
          };
        },
      };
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
    (id, occurred_at_ms, event_type, ip, room_id, commander) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, time, options.type ?? 'visit', options.ip ?? null, options.room ?? null, options.commander ?? null);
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
    } finally { db.sqlite.close(); }
  });
});
