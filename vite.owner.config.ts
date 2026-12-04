import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };

/** The commit being built: Railway names it; a local build asks git; otherwise "unknown". Shown to the owner for support. */
function buildCommit(): string {
  const railway = process.env.RAILWAY_GIT_COMMIT_SHA;
  if (railway) return railway.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

// The owner web app, served by the sync server at /owner. Built to owner-dist/, never into app/dist,
// so none of it ships inside the counter installer.
export default defineConfig({
  root: resolve(import.meta.dirname, 'app/owner'),
  base: '/owner/',
  build: { outDir: resolve(import.meta.dirname, 'owner-dist'), emptyOutDir: true },
  define: {
    __OWNER_VERSION__: JSON.stringify(version),
    __OWNER_BUILD__: JSON.stringify(buildCommit()),
  },
});
