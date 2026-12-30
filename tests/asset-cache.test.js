import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retainPageAssets } from '../scripts/retain-page-assets.js';
import config, { protectCachedAssets } from '../vite.config.js';

const errorContext = { error(message) { throw new Error(message); } };

describe('long-lived asset cache safety', () => {
  it('inlines the original 32-pixel favicon without a separate asset request', async () => {
    const source = await readFile(new URL('../client/favicon-source.png', import.meta.url));
    const legacy = await readFile(new URL('../client/public/favicon.ico', import.meta.url));
    const entries = Array.from({ length: legacy.readUInt16LE(4) }, (_, index) => 6 + index * 16);
    const entry = entries.find(offset => legacy[offset] === 32 && legacy[offset + 1] === 32);
    expect(entry).toBeDefined();
    const offset = legacy.readUInt32LE(entry + 12);
    expect(source).toEqual(legacy.subarray(offset, offset + legacy.readUInt32LE(entry + 8)));
    const home = await readFile(new URL('../client/index.html', import.meta.url), 'utf8');
    const icon = home.match(/<link rel="icon"[^>]+>/)[0];
    const root = await mkdtemp(join(tmpdir(), 'favicon-build-test-'));
    try {
      await writeFile(join(root, 'index.html'), `<!doctype html><html><head>${icon}</head><body></body></html>`);
      await writeFile(join(root, 'favicon-source.png'), source);
      const result = await build({
        configFile: false, root, publicDir: false, logLevel: 'silent', build: { write: false },
      });
      const html = result.output.find(item => item.fileName === 'index.html').source;
      const data = html.match(/href="data:image\/png;base64,([^"]+)"/)?.[1];
      expect(data).toBeDefined();
      expect(Buffer.from(data, 'base64')).toEqual(source);
      expect(result.output.some(item => item.fileName.endsWith('.png'))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects public files or unhashed output in the cached namespace', () => {
    const plugin = protectCachedAssets();
    plugin.configResolved({ publicDir: fileURLToPath(new URL('../client', import.meta.url)) });
    expect(() => plugin.buildStart.call(errorContext)).toThrow('public/assets');
    expect(() => plugin.generateBundle.call(errorContext, {}, { 'assets/mutable.js': {} })).toThrow('lacks a content hash');
    expect(() => plugin.generateBundle.call(errorContext, {}, { 'assets/index-AB_cd-12.js': {} })).not.toThrow();
  });

  describe('Pages asset retention', () => {
    let dist;
    const origin = 'https://example.test';
    const now = 1800000000000;
    const hash = value => createHash('sha256').update(value).digest('hex');
    const entry = (value, active, retainUntil) => ({ sha256: hash(value), active, ...(active ? {} : { retainUntil }) });
    const retain = options => retainPageAssets({ runId: '123', expectedRunId: '456', ...options });

    beforeEach(async () => {
      dist = await mkdtemp(join(tmpdir(), 'asset-retention-test-'));
      await mkdir(join(dist, 'assets'));
      await writeFile(join(dist, 'assets', 'new-12345678.js'), 'new');
    });
    afterEach(async () => { await rm(dist, { recursive: true, force: true }); });

    function fetcher(assets, files) {
      return async url => {
        const path = new URL(url).pathname;
        if (path === '/asset-retention.json') return Response.json({ version: 1, runId: '456', assets });
        const name = decodeURIComponent(path.slice('/assets/'.length));
        return name in files ? new Response(files[name]) : new Response(null, { status: 404 });
      };
    }

    it('retains newly retired and unexpired assets, but removes expired ones', async () => {
      const assets = {
        'old-12345678.js': entry('old', true),
        'recent-12345678.css': entry('recent', false, now + 1000),
        'expired-12345678.css': entry('expired', false, now - 1),
      };
      await retain({ dist, origin, now, fetcher: fetcher(assets, { 'old-12345678.js': 'old', 'recent-12345678.css': 'recent' }) });
      const result = JSON.parse(await readFile(join(dist, 'asset-retention.json'), 'utf8')).assets;
      expect(await readFile(join(dist, 'assets', 'old-12345678.js'), 'utf8')).toBe('old');
      expect(result['old-12345678.js'].retainUntil).toBe(now + 31 * 86400000);
      expect(result['recent-12345678.css'].retainUntil).toBe(now + 1000);
      expect(result['expired-12345678.css']).toBeUndefined();
      expect(result['new-12345678.js'].active).toBe(true);
    });

    it('fails closed when an old asset is missing or has changed', async () => {
      const assets = { 'old-12345678.js': entry('old', true) };
      await expect(retain({ dist, origin, now, fetcher: fetcher(assets, {}) })).rejects.toThrow('404');
      await expect(retain({ dist, origin, now, fetcher: fetcher(assets, { 'old-12345678.js': 'wrong' }) })).rejects.toThrow('changed');
    });

    it('rejects invalid manifests instead of discarding retention state', async () => {
      await expect(retain({
        dist, origin, now, fetcher: async () => Response.json({ version: 1, runId: '456', assets: { '../bad': { active: true } } }),
      })).rejects.toThrow('Invalid retained asset');
      await expect(retain({
        dist, origin, now, fetcher: async () => new Response(null, { status: 404 }),
      })).rejects.toThrow('404');
      await expect(retain({
        dist, origin, now, fetcher: async () => Response.json({ version: 1, runId: '111', assets: { 'old-12345678.js': entry('old', true) } }),
      })).rejects.toThrow('Invalid asset retention manifest');
    });

    it('bootstraps only from an artifact matching the deployed page and assets', async () => {
      const bootstrap = join(dist, 'bootstrap');
      await mkdir(join(bootstrap, 'assets'), { recursive: true });
      await writeFile(join(bootstrap, 'index.html'), '<script src="/assets/old-12345678.js"></script>');
      await writeFile(join(bootstrap, 'assets', 'old-12345678.js'), 'old');
      const fetcher = async url => {
        const path = new URL(url).pathname;
        if (path === '/asset-retention.json') return new Response(null, { status: 404 });
        if (path === '/') return new Response('<script src="/assets/old-12345678.js"></script>');
        return new Response('old');
      };
      await retain({ dist, origin, now, bootstrap, fetcher, expectedRunId: '51881674343' });
      expect(await readFile(join(dist, 'assets', 'old-12345678.js'), 'utf8')).toBe('old');
      await expect(retain({
        dist, origin, now, bootstrap, expectedRunId: '51881674343',
        fetcher: async url => new URL(url).pathname === '/' ?
          new Response('<script src="/assets/other-12345678.js"></script>') : new Response(null, { status: 404 }),
      })).rejects.toThrow('does not match');
    });
  });

  it('changes generated script and asset URLs when their contents change', async () => {
    async function bundle(value) {
      const result = await build({
        configFile: false,
        publicDir: false,
        logLevel: 'silent',
        plugins: [{
          name: 'cache-test-fixture',
          resolveId(id) { return id === 'virtual:entry' ? id : null; },
          load(id) { return id === 'virtual:entry' ? `console.log(${JSON.stringify(value)})` : null; },
          buildStart() { this.emitFile({ type: 'asset', name: 'fixture.woff2', source: value }); },
        }, protectCachedAssets()],
        build: { write: false, rollupOptions: { input: 'virtual:entry', output: config.build.rollupOptions.output } },
      });
      return result.output.map(item => item.fileName);
    }

    const first = await bundle('first');
    const second = await bundle('second');
    for (const extension of ['js', 'woff2']) {
      const original = first.find(name => name.endsWith(`.${extension}`));
      const changed = second.find(name => name.endsWith(`.${extension}`));
      expect(original).toMatch(/^assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/i);
      expect(changed).toBeDefined();
      expect(changed).not.toBe(original);
    }
  });
});
