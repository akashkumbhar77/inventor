import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// The owner web app, served by the sync server at /owner. Built to owner-dist/, never into app/dist,
// so none of it ships inside the counter installer.
export default defineConfig({
  root: resolve(import.meta.dirname, 'app/owner'),
  base: '/owner/',
  build: { outDir: resolve(import.meta.dirname, 'owner-dist'), emptyOutDir: true },
});
