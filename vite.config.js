import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export function protectCachedAssets() {
  let publicDir;
  return {
    name: 'protect-cached-assets',
    configResolved(config) { publicDir = config.publicDir; },
    buildStart() {
      if (publicDir && existsSync(join(publicDir, 'assets'))) {
        this.error('The public/assets directory is reserved for content-hashed build assets.');
      }
    },
    generateBundle(_options, bundle) {
      for (const name of Object.keys(bundle)) {
        if (name.startsWith('assets/') && !/^assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/i.test(name)) {
          this.error(`Asset in the long-lived cache namespace lacks a content hash: ${name}`);
        }
      }
    },
  };
}

export default defineConfig({
  root: 'client',
  base: process.env.PAGES_BASE || '/',
  plugins: [protectCachedAssets()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('./client/index.html', import.meta.url)),
        story: fileURLToPath(new URL('./client/story/index.html', import.meta.url)),
      },
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
