import pg from 'pg';
import { createPostgresDatabase } from './postgres.js';
import { createJsonLogger, createSyncServer } from './server.js';

const logger = createJsonLogger();
process.on('unhandledRejection', reason => logger.error('process.unhandled_rejection', reason instanceof Error ? reason : new Error(String(reason))));
process.on('uncaughtException', error => {
  logger.fatal?.('process.uncaught_exception', error);
  process.exit(1);
});

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  logger.fatal?.('startup.config_missing', { missing: 'DATABASE_URL' });
  process.exit(1);
}
const port = Number(process.env.SYNC_PORT ?? 3100);
const host = process.env.SYNC_HOST ?? '127.0.0.1';
const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5000, application_name: 'stockroom-sync' });

try {
  // shortcut: checks one table from the first and the newest migration; add the newest table here with each migration.
  const { rows } = await pool.query<{ first: string | null; newest: string | null }>("SELECT to_regclass('sync_operation') AS first, to_regclass('inventory_movement') AS newest");
  if (rows[0]?.first === null || rows[0]?.newest === null) {
    logger.fatal?.('startup.schema_missing', { hint: 'Apply the reviewed migration: npx prisma migrate deploy' });
    process.exit(1);
  }
} catch (error) {
  // Log the host and database only: the URL can contain a password.
  const { hostname, port: dbPort, pathname } = new URL(databaseUrl);
  logger.fatal?.('startup.database_unreachable', error, { host: hostname, port: dbPort, database: pathname.slice(1) });
  process.exit(1);
}

const application = await createSyncServer({ db: createPostgresDatabase(pool, logger), logger });
await application.listen(port, host);
logger.log('startup.listening', { url: await application.getUrl() });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.log('shutdown.started', { signal });
    void application.close().then(() => pool.end()).then(() => {
      logger.log('shutdown.complete');
      process.exit(0);
    }, error => {
      logger.error('shutdown.failed', error);
      process.exit(1);
    });
  });
}
