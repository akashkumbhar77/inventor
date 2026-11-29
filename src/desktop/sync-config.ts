import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';
import { describeError, type CounterLog } from '../counter/log.js';

export interface SyncConfig {
  url: string;
  secret: string;
}

/**
 * The server address and device secret, in `<userData>/sync.json`. The secret is encrypted with the OS key store
 * (Windows DPAPI, macOS Keychain) and never written in plain text: without encryption, connecting is refused.
 */
export function createSyncConfigStore(userData: string, log: CounterLog) {
  const file = join(userData, 'sync.json');
  let cached: SyncConfig | null | undefined;
  return {
    load(): SyncConfig | null {
      if (cached !== undefined) return cached;
      cached = null;
      if (!existsSync(file)) return cached;
      try {
        const stored = JSON.parse(readFileSync(file, 'utf8')) as { url: string; secret: string };
        cached = { url: stored.url, secret: safeStorage.decryptString(Buffer.from(stored.secret, 'base64')) };
      } catch (error) {
        // A copied profile or a changed Windows account cannot decrypt the secret: the owner reconnects with a new code.
        log('error', 'sync.config_unreadable', { error: describeError(error) });
      }
      return cached;
    },
    save(config: SyncConfig): void {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the server key securely, so it cannot connect.');
      const stored = { url: config.url, secret: safeStorage.encryptString(config.secret).toString('base64') };
      writeFileSync(`${file}.tmp`, JSON.stringify(stored));
      renameSync(`${file}.tmp`, file);
      cached = config;
    },
  };
}
