// Temporary stand-in for enrolment codes (slice 4): registers a counter's device ID and prints a one-time connection code.
// Usage: DATABASE_URL=... npm run sync:register-device -- <deviceId> <branchId> <serverUrl> [--rotate]
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { hashDeviceSecret } from './sync.js';

const [deviceId, branchId, serverUrl] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const rotate = process.argv.includes('--rotate');
if (!process.env.DATABASE_URL || !deviceId || !branchId || !serverUrl) {
  console.error('Usage: DATABASE_URL=... npm run sync:register-device -- <deviceId shown on the counter> <branch-a|branch-b> <server URL, e.g. http://192.168.1.10:3100> [--rotate]');
  process.exit(1);
}
const url = new URL(serverUrl);
if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Server URL must start with http:// or https://');

const secret = randomBytes(32).toString('base64url');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  const result = rotate
    ? await pool.query('UPDATE device SET secret_hash = $3 WHERE id = $1 AND branch_id = $2 AND revoked_at IS NULL', [deviceId, branchId, hashDeviceSecret(secret)])
    : await pool.query('INSERT INTO device (id, branch_id, secret_hash) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [deviceId, branchId, hashDeviceSecret(secret)]);
  if (result.rowCount !== 1) {
    console.error(rotate ? `No active device ${deviceId} on ${branchId}.` : `Device ${deviceId} is already registered. Use --rotate to issue a new code (the old one stops working).`);
    process.exit(1);
  }
  // The secret is shown once and never stored in plain text; the server keeps only its hash.
  console.log(`${rotate ? 'New code for' : 'Registered'} ${deviceId} on ${branchId}. Enter this connection code on the counter (Connect to server):\n\n${url.origin}#${secret}\n`);
} finally {
  await pool.end();
}
