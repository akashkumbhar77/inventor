import type { LoggerService } from '@nestjs/common';
import pg from 'pg';
import type { SqlRunner, SyncDatabase } from './sync.js';

/** A `pg` pool as a SyncDatabase. Each transaction gets its own connection; a connection whose rollback failed is destroyed, not reused. */
export function createPostgresDatabase(pool: pg.Pool, logger: LoggerService): SyncDatabase {
  // Without a listener, an idle connection dropped by the server crashes the process.
  pool.on('error', error => logger.error('db.idle_connection_error', error));
  return {
    query: (text, params) => pool.query(text, params),
    async transaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(client);
        await client.query('COMMIT');
        client.release();
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          logger.error('db.rollback_failed', rollbackError, { originalError: String(error) });
          client.release(true);
          throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
        }
        client.release();
        throw error;
      }
    },
  };
}
