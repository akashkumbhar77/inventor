// Server-side reconciliation commands (interim until the owner web app, slice 5; who is alerted and resolves is D2).
//   npm run sync:issues                                  list open issues
//   npm run sync:resolve -- <issueId> --by <name> --reason "<why>"   close one; an integrity issue resumes that counter
//   npm run sync:check-balances                          compare live balances with a rebuild from the ledger (repairs nothing)
//   npm run owner:setup-link -- --email <email> --name <name> [--url http://127.0.0.1:3100]
//        one-time link for the owner to set a password and authenticator (also the recovery path for a lost phone)
import { parseArgs } from 'node:util';
import pg from 'pg';
import { checkBalances } from './apply.js';
import { createPostgresDatabase } from './postgres.js';
import { createJsonLogger } from './server.js';
import { createSetupLink } from './owner.js';
import { listOpenIssues, resolveIssue } from './sync.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { by: { type: 'string' }, reason: { type: 'string' }, email: { type: 'string' }, name: { type: 'string' }, url: { type: 'string' } } });
const [command, issueId] = positionals;
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL');
const logger = createJsonLogger();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const db = createPostgresDatabase(pool, logger);
try {
  if (command === 'issues') {
    const issues = await listOpenIssues(db);
    if (issues.length === 0) console.log('No open issues.');
    for (const issue of issues) {
      console.log(`${issue.id}  ${issue.kind === 'integrity' ? 'PAUSED ' : 'flagged'}  ${issue.deviceId} #${issue.sequence ?? '?'}  ${issue.cause}: ${issue.detail}  (${issue.createdAt.toISOString()})`);
    }
  } else if (command === 'resolve' && issueId) {
    const result = await resolveIssue(db, issueId, { by: values.by ?? '', reason: values.reason ?? '', now: new Date() });
    logger.log('sync.issue_resolved', { issueId, deviceId: result.deviceId, by: values.by, reason: values.reason, resumed: result.resumed });
    console.log(result.resumed ? `Resolved. ${result.deviceId} will resend the held change on its next sync (Sync now on the counter).` : 'Resolved.');
  } else if (command === 'check-balances') {
    const differences = await checkBalances(db);
    if (differences.length === 0) console.log('All balances match the ledger.');
    for (const row of differences) console.log(`${row.branchId} ${row.sku}: live ${row.live ?? 'none'}, ledger ${row.rebuilt ?? 'none'}`);
    if (differences.length > 0) {
      logger.warn('sync.balance_mismatch', { count: differences.length, differences });
      process.exitCode = 1;
    }
  } else if (command === 'owner-link') {
    const link = await createSetupLink(db, { email: values.email ?? '', name: values.name ?? '', now: new Date() });
    logger.log('owner.setup_link_created', { ownerId: link.ownerId, newAccount: link.created, expiresAt: link.expiresAt });
    // The token travels in the #fragment, so it never reaches server logs or Referer headers. Shown once; only its hash is stored.
    console.log(`${link.created ? 'Owner account created.' : 'New setup link for the existing owner; completing it replaces the password and authenticator and signs out everywhere.'}
Open this on the server computer within 24 hours (it works once):

${(values.url ?? 'http://127.0.0.1:3100').replace(/\/$/, '')}/owner/#setup=${link.token}
`);
  } else {
    console.error('Usage: issues | resolve <issueId> --by <name> --reason "<why>" | check-balances | owner-link --email <email> --name <name>');
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
