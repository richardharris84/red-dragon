import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { PrivateAnalytics } from '../client/private-analytics.js';
import collector from '../private-report/collector.js';

const origin = 'https://game.example.test';
const collectorUrl = 'https://collector.example.test';
const stateKey = 'red-dragon-private-analytics-v1';
const offKey = 'red-dragon-private-analytics-opt-out-v1';

function harness(country = 'DE') {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(new URL('../private-report/schema.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) { return { bind(...args) { return { sql, args }; } }; },
    async batch(statements) {
      return sqlite.transaction(() => statements.map(statement => {
        const prepared = sqlite.prepare(statement.sql);
        if (prepared.reader) return { success: true, results: prepared.all(...statement.args) };
        const result = prepared.run(...statement.args);
        return { success: true, meta: { changes: result.changes } };
      }))();
    },
  };
  const env = {
    COLLECTION_ENABLED: 'true', PRIVATE_REPORT_DB: db, PUBLIC_ORIGIN: origin,
    PRIVACY_NOTICE_URL: `${origin}/privacy`, POLICY_VERSION: 'v1',
    GAME_INGEST_TOKEN: 'g'.repeat(40), SUBJECT_SIGNING_KEY: 's'.repeat(40),
    COLLECTOR_LIMITER: { limit: async () => ({ success: true }) },
  };
  const values = new Map(), calls = [], changes = [];
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  let tail = Promise.resolve();
  const locks = {
    request(_name, fn) {
      const current = tail.then(fn);
      tail = current.catch(() => {});
      return current;
    },
  };
  let ip = '192.0.2.1';
  const fetcher = async (url, options) => {
    const request = new Request(url, { ...options, headers: { ...options.headers, origin, 'cf-connecting-ip': ip } });
    Object.defineProperty(request, 'cf', { value: { country } });
    calls.push(new URL(url).pathname);
    return collector.fetch(request, env);
  };
  const create = (override = {}) => new PrivateAnalytics({
    url: collectorUrl, storage, locks, fetcher, randomUUID: () => webcrypto.randomUUID(),
    onChange: state => changes.push(state), ...override,
  });
  return { sqlite, env, values, storage, locks, calls, changes, fetcher, create, setIp: value => { ip = value; } };
}

describe('private analytics browser choices', () => {
  it('does not contact the collector when unconfigured', async () => {
    const h = harness();
    try {
      const client = h.create({ url: '' });
      await client.start();
      expect(h.calls).toEqual([]);
      expect(client.state.status).toBe('disabled');
    } finally { h.sqlite.close(); }
  });

  it('continues to honor the previous opt-out marker', async () => {
    const h = harness();
    try {
      h.values.set(offKey, '1');
      const client = h.create();
      await client.start();
      expect(client.state.status).toBe('off');
      expect(h.calls).toEqual([]);
    } finally { h.sqlite.close(); }
  });

  it('requires an affirmative European choice and deletes linked records on withdrawal', async () => {
    const h = harness();
    try {
      const client = h.create();
      await client.start();
      expect(client.state.status).toBe('choice');
      expect(client.gameSubject()).toBeNull();
      expect(h.calls).toEqual(['/policy']);
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      await client.chooseAllow();
      expect(client.state.status).toBe('active');
      expect(client.state.gameReporting).toBe(true);
      expect(client.gameSubject()).toEqual({
        subject_id: JSON.parse(h.values.get(stateKey)).credential.subject_id,
        game_secret: JSON.parse(h.values.get(stateKey)).credential.game_secret,
      });
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      await client.chooseOff();
      expect(client.state.status).toBe('off');
      expect(client.gameSubject()).toBeNull();
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(h.values.get(offKey)).toBeTruthy();
      expect(JSON.parse(h.values.get(stateKey)).credential).toBeNull();
      h.calls.length = 0;
      await h.create().start();
      expect(h.calls).toEqual([]);
      await client.openChoices(); await client.chooseAllow();
      expect(client.state.status).toBe('active');
      expect(client.gameSubject()).not.toBeNull();
      expect(h.values.has(offKey)).toBe(false);
    } finally { h.sqlite.close(); }
  });

  it('shows a notice and collects by default outside the opt-in region', async () => {
    const h = harness('US');
    try {
      const client = h.create();
      await client.start();
      expect(h.changes.map(state => state.status)).toContain('notice');
      expect(client.state.status).toBe('active');
      expect(client.state.gameReporting).toBe(false);
      expect(client.gameSubject()).toBeNull();
      expect(h.sqlite.prepare('SELECT consent_basis FROM report_subjects').get().consent_basis).toBe('default');
      await client.chooseAllow();
      expect(client.state.gameReporting).toBe(true);
      expect(client.gameSubject()).not.toBeNull();
    } finally { h.sqlite.close(); }
  });

  it('does not describe an existing European opt-in as collection by default', async () => {
    const h = harness();
    try {
      const client = h.create();
      await client.start(); await client.chooseAllow();
      h.changes.length = 0;
      await h.create().start();
      expect(h.changes.map(state => state.status)).not.toContain('notice');
      expect(h.changes.at(-1).status).toBe('active');
    } finally { h.sqlite.close(); }
  });

  it('preserves an affirmative choice made in another tab while a default notice is open', async () => {
    const h = harness('US');
    let resume, shown;
    const notice = new Promise(resolve => { shown = resolve; });
    try {
      const first = h.create({ afterNotice: async () => {
        shown();
        await new Promise(resolve => { resume = resolve; });
      } });
      const loading = first.start();
      await notice;
      const second = h.create();
      await second.openChoices(); await second.chooseAllow();
      expect(second.state.status).toBe('active');
      resume();
      await loading;
      expect(JSON.parse(h.values.get(stateKey)).choice).toBe('allow');
      expect(h.sqlite.prepare('SELECT consent_basis FROM report_subjects').get().consent_basis).toBe('allow');
      expect(first.gameSubject()).not.toBeNull();
    } finally { h.sqlite.close(); }
  });

  it('retains failed deletion credentials and retries without collecting more events', async () => {
    const h = harness();
    try {
      let fail = true;
      const fetcher = async (url, options) => {
        if (url.endsWith('/withdraw') && fail) { fail = false; return new Response(null, { status: 503 }); }
        return h.fetcher(url, options);
      };
      const client = h.create({ fetcher });
      await client.start(); await client.chooseAllow(); await client.chooseOff();
      expect(client.state.status).toBe('error');
      expect(JSON.parse(h.values.get(stateKey)).credential).not.toBeNull();
      await client.start();
      expect(client.state.status).toBe('off');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(JSON.parse(h.values.get(stateKey)).credential).toBeNull();
    } finally { h.sqlite.close(); }
  });

  it('does not hide a pending or failed withdrawal when another tab opts out', async () => {
    const h = harness();
    let started, resume, fail = true;
    const withdrawing = new Promise(resolve => { started = resolve; });
    try {
      const fetcher = async (url, options) => {
        if (url.endsWith('/withdraw') && fail) {
          started();
          await new Promise(resolve => { resume = resolve; });
          fail = false;
          return new Response(null, { status: 503 });
        }
        return h.fetcher(url, options);
      };
      const client = h.create({ fetcher });
      await client.start(); await client.chooseAllow();
      const withdrawal = client.chooseOff();
      await withdrawing;
      client.observeOptOut();
      const statusWhilePending = client.state.status;
      resume();
      await withdrawal;
      expect(statusWhilePending).toBe('stopping');
      expect(client.state.status).toBe('error');
      expect(client.state.error).toContain('Could not confirm analytics stopped');
      expect(JSON.parse(h.values.get(stateKey)).credential).not.toBeNull();
      client.observeOptOut();
      expect(client.state.status).toBe('error');
      await client.start();
      expect(client.state.status).toBe('off');
      expect(JSON.parse(h.values.get(stateKey)).credential).toBeNull();
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { h.sqlite.close(); }
  });

  it('does not claim analytics stopped when the opt-out preference cannot be stored', async () => {
    const h = harness();
    try {
      const client = h.create();
      await client.start(); await client.chooseAllow();
      const setItem = h.storage.setItem;
      h.storage.setItem = () => { throw new Error('Storage unavailable'); };
      await client.chooseOff();
      expect(client.state.status).toBe('error');
      expect(client.state.error).toContain('Could not confirm analytics stopped');
      expect(h.calls).not.toContain('/withdraw');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      await client.chooseAllow();
      expect(client.state.status).toBe('error');
      expect(client.state.error).toContain('Retry deletion');
      h.storage.setItem = setItem;
      await client.start();
      expect(client.state.status).toBe('off');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
    } finally { h.sqlite.close(); }
  });

  it('retries a lost registration response without counting the visit twice', async () => {
    const h = harness();
    try {
      let lost = true;
      const fetcher = async (url, options) => {
        const response = await h.fetcher(url, options);
        if (url.endsWith('/register') && lost) { lost = false; throw new Error('Connection lost'); }
        return response;
      };
      const client = h.create({ fetcher });
      await client.start(); await client.chooseAllow();
      expect(client.state.status).toBe('error');
      await client.start();
      expect(client.state.status).toBe('active');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
    } finally { h.sqlite.close(); }
  });

  it('recovers a lost registration response after the registration proof expires', async () => {
    const h = harness();
    let time = Date.now(), lost = true;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
    try {
      const fetcher = async (url, options) => {
        const response = await h.fetcher(url, options);
        if (url.endsWith('/register') && lost) { lost = false; throw new Error('Connection lost'); }
        return response;
      };
      const client = h.create({ fetcher });
      await client.start(); await client.chooseAllow();
      expect(client.state.status).toBe('error');
      time += 10 * 60 * 1000;
      h.setIp('192.0.2.2');
      await client.start();
      expect(client.state.status).toBe('active');
      expect(h.calls.slice(-2)).toEqual(['/register', '/visit']);
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      expect(h.sqlite.prepare('SELECT ip FROM report_events').get().ip).toBe('192.0.2.1');
    } finally { clock.mockRestore(); h.sqlite.close(); }
  });

  it('does not create a visit when an expired registration was never stored', async () => {
    const h = harness();
    let time = Date.now(), lost = true;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
    try {
      const fetcher = async (url, options) => {
        if (url.endsWith('/register') && lost) { lost = false; throw new Error('Connection lost'); }
        return h.fetcher(url, options);
      };
      const client = h.create({ fetcher });
      await client.start(); await client.chooseAllow();
      time += 10 * 60 * 1000;
      await client.start();
      expect(client.state.status).toBe('error');
      expect(client.state.error).toContain('Stop analytics and delete linked data');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(JSON.parse(h.values.get(stateKey)).credential).not.toBeNull();
    } finally { clock.mockRestore(); h.sqlite.close(); }
  });

  it('surfaces registration outages without attempting recovery', async () => {
    const h = harness('US');
    try {
      const fetcher = async (url, options) => url.endsWith('/register')
        ? new Response(null, { status: 503 }) : h.fetcher(url, options);
      const client = h.create({ fetcher });
      await client.start();
      expect(client.state.status).toBe('error');
      expect(client.state.error).toContain('503');
      expect(h.calls).not.toContain('/visit');
    } finally { h.sqlite.close(); }
  });

  it('does not recover registration after another tab opts out', async () => {
    const h = harness('US');
    let resume, started;
    const registering = new Promise(resolve => { started = resolve; });
    try {
      const fetcher = async (url, options) => {
        if (url.endsWith('/register')) {
          started();
          await new Promise(resolve => { resume = resolve; });
          return new Response(null, { status: 403 });
        }
        return h.fetcher(url, options);
      };
      const first = h.create({ fetcher }), second = h.create();
      const loading = first.start();
      await registering;
      const withdrawal = second.chooseOff();
      resume();
      await Promise.all([loading, withdrawal]);
      expect(h.calls).not.toContain('/visit');
      expect(second.state.status).toBe('off');
    } finally { h.sqlite.close(); }
  });

  it('does not register after another tab opts out during preparation', async () => {
    const h = harness('US');
    try {
      let resume, started;
      const preparing = new Promise(resolve => { started = resolve; });
      const fetcher = async (url, options) => {
        if (url.endsWith('/prepare')) {
          started();
          await new Promise(resolve => { resume = resolve; });
        }
        return h.fetcher(url, options);
      };
      const first = h.create({ fetcher }), second = h.create();
      const loading = first.start();
      await preparing;
      const withdrawal = second.chooseOff();
      resume();
      await Promise.all([loading, withdrawal]);
      expect(second.state.status).toBe('off');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(0);
      expect(h.calls).not.toContain('/register');
    } finally { h.sqlite.close(); }
  });

  it('does not override a newer opt-out while an explicit choice waits for the lock', async () => {
    const h = harness();
    let release, locked;
    const held = new Promise(resolve => { locked = resolve; });
    const blocker = h.locks.request(stateKey, async () => {
      locked();
      await new Promise(resolve => { release = resolve; });
    });
    try {
      await held;
      const first = h.create(), second = h.create();
      await first.start();
      const allowing = first.chooseAllow();
      const withdrawal = second.chooseOff();
      release();
      await Promise.all([blocker, allowing, withdrawal]);
      expect(h.calls).not.toContain('/prepare');
      expect(h.calls).not.toContain('/register');
      expect(h.values.get(offKey)).toBeTruthy();
      expect(second.state.status).toBe('off');
    } finally { h.sqlite.close(); }
  });

  it('does not override a repeated opt-out while re-enabling waits for the lock', async () => {
    const h = harness();
    let release, locked;
    try {
      const first = h.create(), second = h.create();
      await first.chooseOff(); await first.openChoices();
      const previousMarker = h.values.get(offKey);
      const held = new Promise(resolve => { locked = resolve; });
      const blocker = h.locks.request(stateKey, async () => {
        locked();
        await new Promise(resolve => { release = resolve; });
      });
      await held;
      const allowing = first.chooseAllow();
      const withdrawal = second.chooseOff();
      expect(h.values.get(offKey)).not.toBe(previousMarker);
      release();
      await Promise.all([blocker, allowing, withdrawal]);
      expect(h.calls).not.toContain('/prepare');
      expect(h.calls).not.toContain('/register');
      expect(h.values.get(offKey)).toBeTruthy();
      expect(second.state.status).toBe('off');
    } finally { h.sqlite.close(); }
  });

  it('asks again after the policy changes and fails closed without browser locks', async () => {
    const h = harness();
    try {
      const client = h.create();
      await client.start(); await client.chooseAllow();
      h.env.POLICY_VERSION = 'v2';
      await h.create().start();
      expect(h.changes.at(-1).status).toBe('choice');
      expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM report_events').get().count).toBe(1);
      const unsupported = h.create({ locks: null });
      await unsupported.start();
      expect(unsupported.state.status).toBe('error');
    } finally { h.sqlite.close(); }
  });
});
