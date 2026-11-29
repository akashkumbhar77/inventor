import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Two pages: the development preview (index.html) and the production counter (counter.html).
export default defineConfig({
  build: { rollupOptions: { input: { index: resolve(import.meta.dirname, 'index.html'), counter: resolve(import.meta.dirname, 'counter.html') } } },
});
