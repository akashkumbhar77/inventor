// Server-side reconciliation commands (interim until the owner web app, slice 5; who is alerted and resolves is D2).
//   npm run sync:issues                                  list open issues
//   npm run sync:resolve -- <issueId> --by <name> --reason "<why>"   close one; an integrity issue resumes that counter
//   npm run sync:check-balances                          compare live balances with a rebuild from the ledger (repairs nothing)
import { parseArgs } from 'node:util';
import pg from 'pg';
import { checkBalances } from './apply.js';
import { createPostgresDatabase } from './postgres.js';
import { createJsonLogger } from './server.js';
import { listOpenIssues, resolveIssue } from './sync.js';

const { positionals, values } = parseArgs({ allowPositionals: true, options: { by: { type: 'string' }, reason: { type: 'string' } } });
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
  } else {
    console.error('Usage: issues | resolve <issueId> --by <name> --reason "<why>" | check-balances');
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
