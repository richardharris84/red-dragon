import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';
import config, { protectCachedAssets } from '../vite.config.js';

const errorContext = { error(message) { throw new Error(message); } };

describe('long-lived asset cache safety', () => {
  it('rejects public files or unhashed output in the cached namespace', () => {
    const plugin = protectCachedAssets();
    plugin.configResolved({ publicDir: fileURLToPath(new URL('../client', import.meta.url)) });
    expect(() => plugin.buildStart.call(errorContext)).toThrow('public/assets');
    expect(() => plugin.generateBundle.call(errorContext, {}, { 'assets/mutable.js': {} })).toThrow('lacks a content hash');
    expect(() => plugin.generateBundle.call(errorContext, {}, { 'assets/index-AB_cd-12.js': {} })).not.toThrow();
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
