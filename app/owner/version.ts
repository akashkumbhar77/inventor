// Filled in by vite.owner.config.ts at build time.
declare const __OWNER_VERSION__: string | undefined;
declare const __OWNER_BUILD__: string | undefined;

/** "0.1.2", or "dev" when run without the owner build (tests, previews). */
export const OWNER_VERSION = typeof __OWNER_VERSION__ === 'string' ? __OWNER_VERSION__ : 'dev';
/** Short commit the website was built from, e.g. "1a2b3c4". */
export const OWNER_BUILD = typeof __OWNER_BUILD__ === 'string' ? __OWNER_BUILD__ : 'unknown';
