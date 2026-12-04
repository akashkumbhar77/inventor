// Test helpers only: read a running counter's database key back through its own safeStorage.
import { join } from 'node:path';
import type { ElectronApplication } from 'playwright';
import { DATABASE_KEY_FILE } from '../counter/sqlite.js';

/** The counter's database key, decrypted inside the running app (only it can, via the OS key store). */
export async function readDatabaseKey(application: ElectronApplication, userData: string): Promise<Buffer> {
  const hex = await application.evaluate(({ safeStorage }, file) => {
    const fs = process.getBuiltinModule('node:fs');
    return safeStorage.decryptString(Buffer.from((JSON.parse(fs.readFileSync(file, 'utf8')) as { key: string }).key, 'base64'));
  }, join(userData, DATABASE_KEY_FILE));
  return Buffer.from(hex, 'hex');
}
