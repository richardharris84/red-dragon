import { defineConfig } from 'vite';

export default defineConfig({
  root: 'client',
  base: process.env.PAGES_BASE || '/',
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
