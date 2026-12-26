import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import worker from '../analytics-worker/index.js';
import { MatchMetrics, MatchMetricsConfigError } from '../server/match-metrics.js';
import { MatchStore } from '../server/store.js';
import { startServer } from '../server/index.js';
import { emptyMetrics } from '../shared/match-metrics.js';
import { VERSION } from '../shared/content.js';

const token = 'test-token-012345678901234567890123456789';
const url = 'https://metrics.example.test/ingest';
const request = (body, authorization = `Bearer ${token}`) =>
  new Request(url, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });

function database() {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(new URL('../analytics-worker/schema.sql', import.meta.url), 'utf8'));
  sqlite.prepare('UPDATE match_metric_retention SET cutoff = ?').run('2020-01-01');
  const db = {
    sqlite,
    prepare(sql) {
      return {
        sql, args: [],
        bind(...args) { return { ...this, args }; },
        async run() {
          const result = sqlite.prepare(this.sql).run(...this.args);
          if (db.afterRun) await db.afterRun(this.sql);
          return { success: true, meta: { changes: result.changes } };
        },
        async first() { return sqlite.prepare(this.sql).get(...this.args); },
      };
    },
    async batch(statements) {
      return sqlite.transaction(() => statements.map(statement => {
        const result = sqlite.prepare(statement.sql).run(...statement.args);
        return { success: true, meta: { changes: result.changes } };
      }))();
    },
  };
  return db;
}
const envFor = db => ({ MATCH_ANALYTICS_TOKEN: token, MATCH_METRICS_DB: db });

describe('durable aggregate match analytics', () => {
  it('retains the same batch across a lost response and restart, without double counting', async () => {
    const path = resolve(`metrics-test-${randomUUID()}.sqlite`), db = database();
    let instant = '2026-12-26T23:59:59.000Z';
    const now = () => new Date(instant);
    let store = new MatchStore(path), metrics;
    const fetcher = vi.fn(async (address, options) => {
      const response = await worker.fetch(new Request(address, options), envFor(db));
      if (fetcher.mock.calls.length === 1) throw new Error('response lost');
      return response;
    });
    try {
      metrics = new MatchMetrics({ url, token, fetcher, store, now });
      metrics.record('starts'); metrics.record('joins', 2);
      await expect(metrics.flush()).rejects.toThrow('network error');
      clearInterval(metrics.timer);
      store.close();
      instant = '2026-12-28T12:00:00.000Z';
      store = new MatchStore(path);
      metrics = new MatchMetrics({ url, token, fetcher, store, now });
      await metrics.flush();
      expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
      const saved = db.sqlite.prepare('SELECT event_day, payload FROM match_metric_batches').all();
      expect(saved).toHaveLength(1);
      expect(saved[0].event_day).toBe('2026-12-26');
      expect(JSON.parse(saved[0].payload)).toEqual({ ...emptyMetrics(), starts: 1, joins: 2 });
      expect(store.db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count).toBe(0);
    } finally {
      await metrics?.close(); store.close(); db.sqlite.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });
  it('rotates an open batch at UTC midnight and keeps grouped metrics on the same day', async () => {
    const store = new MatchStore(':memory:');
    let instant = '2026-12-26T23:59:59.999Z';
    const metrics = new MatchMetrics({ url, token, store, now: () => new Date(instant), fetcher: async () => ({ status: 204 }) });
    try {
      metrics.recordMany([['starts'], ['queueAdmissions'], ['queueWaitMs', 50]]);
      instant = '2026-12-27T00:00:00.000Z';
      metrics.record('joins');
      const rows = store.db.prepare('SELECT id, event_day, sealed, payload FROM match_metrics_outbox ORDER BY rowid').all();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ event_day: '2026-12-26', sealed: 1 });
      expect(rows[1]).toMatchObject({ event_day: '2026-12-27', sealed: 0 });
      expect(rows[0].id).not.toBe(rows[1].id);
      expect(JSON.parse(rows[0].payload)).toMatchObject({ starts: 1, queueAdmissions: 1, queueWaitMs: 50, joins: 0 });
      expect(JSON.parse(rows[1].payload)).toMatchObject({ starts: 0, joins: 1 });
    } finally { await metrics.close(); store.close(); }
  });
  it('keeps new events separate while a sealed batch is in flight', async () => {
    const store = new MatchStore(':memory:');
    let finish;
    const fetcher = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({ status: 204 });
    const metrics = new MatchMetrics({ url, token, fetcher, store });
    try {
      metrics.record('starts');
      const first = metrics.flush();
      metrics.record('joins');
      finish({ status: 204 });
      await first;
      await metrics.flush();
      const bodies = fetcher.mock.calls.map(([, options]) => JSON.parse(options.body));
      expect(bodies[0].id).not.toBe(bodies[1].id);
      expect(bodies[0].metrics.starts).toBe(1);
      expect(bodies[1].metrics.joins).toBe(1);
    } finally { await metrics.close(); store.close(); }
  });
  it('rolls back both room state and metrics on a transaction failure', async () => {
    const store = new MatchStore(':memory:'), metrics = new MatchMetrics({ url, token, store });
    try {
      expect(() => store.transaction(() => {
        store.save({ version: VERSION, code: 'AAAAAA' });
        metrics.record('joins');
        throw new Error('disk failure');
      })).toThrow('disk failure');
      expect(store.load('AAAAAA')).toBeNull();
      expect(store.db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count).toBe(0);
    } finally { await metrics.close(); store.close(); }
  });
  it('retains a conflicting batch for operator intervention', async () => {
    const store = new MatchStore(':memory:'), db = database();
    const metrics = new MatchMetrics({ url, token, store, fetcher: (address, options) => worker.fetch(new Request(address, options), envFor(db)) });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      metrics.record('joins');
      const { id, event_day } = store.db.prepare('SELECT id, event_day FROM match_metrics_outbox').get();
      db.sqlite.prepare('INSERT INTO match_metric_batches (id, event_day, payload) VALUES (?, ?, ?)')
        .run(id, event_day, JSON.stringify({ ...emptyMetrics(), joins: 2 }));
      await expect(metrics.flush()).rejects.toThrow('HTTP 409');
      expect(store.db.prepare('SELECT id FROM match_metrics_outbox').get().id).toBe(id);
    } finally { await metrics.close(); log.mockRestore(); store.close(); db.sqlite.close(); }
  });
  it('does not send a corrupted or identifying outbox payload', async () => {
    const store = new MatchStore(':memory:'), fetcher = vi.fn();
    const metrics = new MatchMetrics({ url, token, store, fetcher });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      store.db.prepare('INSERT INTO match_metrics_outbox VALUES (?, ?, 0, ?)')
        .run(randomUUID(), JSON.stringify({ ...emptyMetrics(), roomCode: 'PRIVATE' }), '2026-12-26');
      await expect(metrics.flush()).rejects.toThrow('Invalid durable analytics batch');
      expect(fetcher).not.toHaveBeenCalled();
      expect(store.db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count).toBe(1);
    } finally { await metrics.close(); log.mockRestore(); store.close(); }
  });
  it('applies backpressure without modifying the open batch at the storage limit', async () => {
    const store = new MatchStore(':memory:'), metrics = new MatchMetrics({
      url, token, store, now: () => new Date('2026-12-27T00:00:00Z'), fetcher: async () => ({ status: 503 }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const payload = JSON.stringify({ ...emptyMetrics(), starts: 1_000_000_000 });
      store.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 9999)
        INSERT INTO match_metrics_outbox SELECT CAST(i AS TEXT), ?, 1, '2026-12-26' FROM n`).run(payload);
      store.db.prepare('INSERT INTO match_metrics_outbox VALUES (?, ?, 0, ?)').run(randomUUID(), payload, '2026-12-26');
      expect(() => metrics.record('starts')).toThrow(/outbox is full/);
      expect(() => metrics.record('joins')).toThrow(/outbox is full/);
      expect(store.db.prepare('SELECT payload, event_day FROM match_metrics_outbox WHERE sealed = 0').get())
        .toEqual({ payload, event_day: '2026-12-26' });
    } finally { await metrics.close(); log.mockRestore(); store.close(); }
  });
  it('migrates a version 2 database without changing saved rooms', () => {
    const path = resolve(`metrics-migration-${randomUUID()}.sqlite`);
    const data = JSON.stringify({ version: VERSION, code: 'AAAAAA' });
    let store;
    try {
      const old = new Database(path);
      old.exec('CREATE TABLE rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL, match_version INTEGER NOT NULL); PRAGMA user_version = 2;');
      old.prepare('INSERT INTO rooms VALUES (?, ?, ?, ?)').run('AAAAAA', data, 'old', VERSION);
      old.close();
      store = new MatchStore(path);
      expect(store.db.pragma('user_version', { simple: true })).toBe(4);
      expect(store.db.prepare('SELECT data FROM rooms').get().data).toBe(data);
      expect(store.db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count).toBe(0);
    } finally {
      store?.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });
  it('retains and seals undated version 3 batches without inventing an event day', async () => {
    const path = resolve(`metrics-legacy-${randomUUID()}.sqlite`), id = randomUUID();
    const payload = JSON.stringify({ ...emptyMetrics(), joins: 1 });
    let store, metrics;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const old = new Database(path);
      old.exec(`CREATE TABLE rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL, match_version INTEGER NOT NULL);
        CREATE TABLE match_metrics_outbox (id TEXT PRIMARY KEY, payload TEXT NOT NULL, sealed INTEGER NOT NULL);
        PRAGMA user_version = 3;`);
      old.prepare('INSERT INTO match_metrics_outbox VALUES (?, ?, 0)').run(id, payload);
      old.close();
      store = new MatchStore(path);
      expect(store.db.prepare('SELECT id, payload, sealed, event_day FROM match_metrics_outbox').get())
        .toEqual({ id, payload, sealed: 1, event_day: null });
      const fetcher = vi.fn();
      metrics = new MatchMetrics({ url, token, store, fetcher });
      await expect(metrics.flush()).rejects.toThrow('Undated legacy');
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      await metrics?.close(); store?.close(); log.mockRestore();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });
  it('starts with analytics disabled, retains pending batches and delivers them after re-enabling', async () => {
    const path = resolve(`metrics-disabled-${randomUUID()}.sqlite`);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let store = new MatchStore(path), app, enabled;
    try {
      enabled = new MatchMetrics({ url, token, store, now: () => new Date('2026-12-26T12:00:00Z') });
      enabled.record('starts');
      const before = store.db.prepare('SELECT * FROM match_metrics_outbox').get();
      clearInterval(enabled.timer); store.close(); store = null; enabled = null;
      app = await startServer({ port: 0, database: path, autoTick: false, matchMetrics: new MatchMetrics({}) });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('existing batches are retained'));
      expect((await fetch(`http://127.0.0.1:${app.port}/healthz`)).status).toBe(200);
      app.service.matchMetrics.record('joins');
      expect(app.store.db.prepare('SELECT * FROM match_metrics_outbox').get()).toEqual(before);
      await app.close(); app = null;
      store = new MatchStore(path);
      const fetcher = vi.fn().mockResolvedValue({ status: 204 });
      enabled = new MatchMetrics({ url, token, store, fetcher });
      await enabled.flush();
      expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ id: before.id, eventDay: '2026-12-26', metrics: { starts: 1, joins: 0 } });
      expect(store.db.prepare('SELECT COUNT(*) AS count FROM match_metrics_outbox').get().count).toBe(0);
    } finally {
      await app?.close(); await enabled?.close(); store?.close(); warn.mockRestore();
      for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
    }
  });
  it('accepts duplicates, rejects conflicting IDs and invalid or identifying payloads', async () => {
    const db = database(), env = envFor(db), batch = { id: randomUUID(), eventDay: '2026-12-26', metrics: { ...emptyMetrics(), starts: 1 } };
    expect((await worker.fetch(request(batch, 'Bearer wrong'), env)).status).toBe(401);
    expect((await worker.fetch(request(batch), env)).status).toBe(204);
    expect((await worker.fetch(request(batch), env)).status).toBe(204);
    expect((await worker.fetch(request({ ...batch, metrics: { ...batch.metrics, starts: 2 } }), env)).status).toBe(409);
    expect((await worker.fetch(request({ ...batch, eventDay: '2026-12-25' }), env)).status).toBe(409);
    expect((await worker.fetch(request({ ...batch, eventDay: '2026-02-29' }), env)).status).toBe(400);
    expect((await worker.fetch(request({ ...batch, eventDay: '2026-12-26T00:00:00Z' }), env)).status).toBe(400);
    expect((await worker.fetch(request({ ...batch, id: randomUUID(), eventDay: '9999-12-31' }), env)).status).toBe(400);
    expect((await worker.fetch(request({ ...batch, eventDay: '2024-02-29', id: randomUUID() }), env)).status).toBe(204);
    expect((await worker.fetch(request({ ...batch, roomCode: 'PRIVATE' }), env)).status).toBe(400);
    expect((await worker.fetch(request({ ...batch, metrics: { ...batch.metrics, joins: -1 } }), env)).status).toBe(400);
    expect((await worker.fetch(new Request(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: 'x'.repeat(2049) }), env)).status).toBe(413);
    expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM match_metric_batches').get().count).toBe(2);
    db.sqlite.close();
  });
  it('uses the D1 schema and SQLite uniqueness to persist one copy', async () => {
    const db = database(), sqlite = db.sqlite;
    const batch = { id: randomUUID(), eventDay: '2026-12-26', metrics: { ...emptyMetrics(), starts: 3 } };
    try {
      const responses = await Promise.all([worker.fetch(request(batch), envFor(db)), worker.fetch(request(batch), envFor(db))]);
      expect(responses.map(response => response.status)).toEqual([204, 204]);
      expect(sqlite.prepare('SELECT COUNT(*) AS count FROM match_metric_batches').get().count).toBe(1);
      expect((await worker.fetch(request({ ...batch, metrics: { ...batch.metrics, starts: 4 } }), envFor(db))).status).toBe(409);
      expect((await worker.fetch(request({ ...batch, eventDay: '2026-12-25' }), envFor(db))).status).toBe(409);
      expect((await worker.fetch(request({ ...batch, id: randomUUID(), eventDay: '2026-12-25' }), envFor(db))).status).toBe(204);
      const daily = sqlite.prepare(`SELECT event_day, SUM(json_extract(payload, '$.starts')) AS starts
        FROM match_metric_batches WHERE event_day >= ? AND event_day < ? GROUP BY event_day ORDER BY event_day`)
        .all('2026-12-26', '2026-12-27');
      expect(daily).toEqual([{ event_day: '2026-12-26', starts: 3 }]);
    } finally { sqlite.close(); }
  });
  it('expires old days while duplicates inside the window remain idempotent', async () => {
    const db = database(), env = envFor(db);
    const old = { id: randomUUID(), eventDay: '2026-06-29', metrics: { ...emptyMetrics(), joins: 2 } };
    const boundary = { id: randomUUID(), eventDay: '2026-06-30', metrics: { ...emptyMetrics(), starts: 1 } };
    try {
      expect((await worker.fetch(request(old), env)).status).toBe(204);
      expect((await worker.fetch(request(old), env)).status).toBe(204);
      expect((await worker.fetch(request(boundary), env)).status).toBe(204);
      await worker.scheduled({ scheduledTime: Date.parse('2026-12-26T00:05:00Z') }, env);
      expect(db.sqlite.prepare('SELECT cutoff FROM match_metric_retention').get().cutoff).toBe('2026-06-30');
      expect(db.sqlite.prepare('SELECT id FROM match_metric_batches').all()).toEqual([{ id: boundary.id }]);
      expect((await worker.fetch(request(old), env)).status).toBe(410);
      expect((await worker.fetch(request(boundary), env)).status).toBe(204);
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM match_metric_batches').get().count).toBe(1);
      await worker.scheduled({ scheduledTime: Date.parse('2026-12-20T00:05:00Z') }, env);
      expect(db.sqlite.prepare('SELECT cutoff FROM match_metric_retention').get().cutoff).toBe('2026-06-30');
      await worker.scheduled({ scheduledTime: Date.parse('2026-12-27T00:05:00Z') }, env);
      expect(db.sqlite.prepare('SELECT cutoff FROM match_metric_retention').get().cutoff).toBe('2026-07-01');
      expect((await worker.fetch(request(boundary), env)).status).toBe(410);
    } finally { db.sqlite.close(); }
  });
  it('rolls back both watermark and deletion when cleanup fails', async () => {
    const db = database(), env = envFor(db);
    const batch = { id: randomUUID(), eventDay: '2026-06-29', metrics: emptyMetrics() };
    try {
      expect((await worker.fetch(request(batch), env)).status).toBe(204);
      db.sqlite.exec(`CREATE TRIGGER prevent_cleanup BEFORE DELETE ON match_metric_batches
        BEGIN SELECT RAISE(ABORT, 'injected batch failure'); END;`);
      await expect(worker.scheduled({ scheduledTime: Date.parse('2026-12-26T00:05:00Z') }, env)).rejects.toThrow('injected batch failure');
      expect(db.sqlite.prepare('SELECT cutoff FROM match_metric_retention').get().cutoff).toBe('2020-01-01');
      expect(db.sqlite.prepare('SELECT id FROM match_metric_batches').get().id).toBe(batch.id);
    } finally { db.sqlite.close(); }
  });
  it('initializes a fresh cutoff once and rejects resetting the schema or an invalid cutoff', () => {
    const sqlite = new Database(':memory:');
    const schema = readFileSync(new URL('../analytics-worker/schema.sql', import.meta.url), 'utf8');
    try {
      sqlite.exec(schema);
      expect(sqlite.prepare("SELECT cutoff = date('now', '-179 days') AS current FROM match_metric_retention").get().current).toBe(1);
      expect(() => sqlite.prepare("UPDATE match_metric_retention SET cutoff = '2026-02-29'").run()).toThrow();
      expect(() => sqlite.exec(schema)).toThrow();
    } finally { sqlite.close(); }
  });
  it('rejects expired ingestion whether cleanup precedes or follows its conditional insert', async () => {
    const timestamp = Date.parse('2026-12-26T00:05:00Z');
    const batch = { id: randomUUID(), eventDay: '2026-06-29', metrics: emptyMetrics() };
    const first = database(), second = database();
    try {
      await worker.scheduled({ scheduledTime: timestamp }, envFor(first));
      expect((await worker.fetch(request(batch), envFor(first))).status).toBe(410);
      second.afterRun = async sql => {
        if (!sql.includes('INSERT INTO match_metric_batches')) return;
        second.afterRun = null;
        await worker.scheduled({ scheduledTime: timestamp }, envFor(second));
      };
      expect((await worker.fetch(request(batch), envFor(second))).status).toBe(410);
      for (const db of [first, second])
        expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM match_metric_batches').get().count).toBe(0);
    } finally { first.sqlite.close(); second.sqlite.close(); }
  });
  it('retains expired local batches and reports the need for intervention', async () => {
    const db = database(), store = new MatchStore(':memory:');
    db.sqlite.prepare('UPDATE match_metric_retention SET cutoff = ?').run('2026-06-30');
    const metrics = new MatchMetrics({
      url, token, store, now: () => new Date('2026-06-29T12:00:00Z'),
      fetcher: (address, options) => worker.fetch(new Request(address, options), envFor(db)),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      metrics.record('joins');
      await expect(metrics.flush()).rejects.toThrow(/HTTP 410.*operator reconciliation/);
      expect(store.db.prepare('SELECT event_day FROM match_metrics_outbox').get().event_day).toBe('2026-06-29');
      await metrics.close();
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/HTTP 410.*operator reconciliation/));
    } finally { clearInterval(metrics.timer); log.mockRestore(); store.close(); db.sqlite.close(); }
  });
  it('fails closed if the retention watermark is missing', async () => {
    const db = database(), env = envFor(db);
    try {
      db.sqlite.prepare('DELETE FROM match_metric_retention').run();
      const batch = { id: randomUUID(), eventDay: '2026-12-26', metrics: emptyMetrics() };
      expect((await worker.fetch(request(batch), env)).status).toBe(503);
      await expect(worker.scheduled({ scheduledTime: Date.parse('2026-12-26T00:05:00Z') }, env)).rejects.toThrow('watermark is missing');
      expect(db.sqlite.prepare('SELECT COUNT(*) AS count FROM match_metric_batches').get().count).toBe(0);
    } finally { db.sqlite.close(); }
  });
  it('fails closed for bad partial configuration', async () => {
    expect(() => new MatchMetrics({ url })).toThrow(MatchMetricsConfigError);
    expect(() => new MatchMetrics({ url: 'http://example.test/ingest', token })).toThrow(MatchMetricsConfigError);
    const store = new MatchStore(':memory:'), metrics = new MatchMetrics({ url, token, store, fetcher: async () => ({ status: 503 }) });
    try {
      metrics.record('joins');
      await expect(metrics.flush()).rejects.toThrow('HTTP 503');
    } finally {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      await metrics.close(); log.mockRestore(); store.close();
    }
  });
});
