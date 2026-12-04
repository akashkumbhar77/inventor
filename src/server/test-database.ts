import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { LoggerService } from '@nestjs/common';
import pg from 'pg';
import { allMigrationsSql } from './migrations.js';
import { createPostgresDatabase } from './postgres.js';
import type { SyncDatabase } from './sync.js';

/** Set to run the server tests against a real PostgreSQL, e.g. postgresql:///stockroom_test (npm run test:sync-postgres). */
export const realDatabaseUrl = process.env.SYNC_TEST_DATABASE_URL;

/** A fresh database with every migration: in-memory PGlite, or a throwaway schema on the real server that close() drops. */
export async function openTestDatabase(logger: LoggerService): Promise<{ db: SyncDatabase; close: () => Promise<void> }> {
  const migration = allMigrationsSql();
  if (!realDatabaseUrl) {
    const lite = new PGlite();
    await lite.exec(migration);
    return { db: lite, close: () => lite.close() };
  }
  const schema = `sync_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: realDatabaseUrl });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: realDatabaseUrl, options: `-c search_path=${schema}` });
  await pool.query(migration);
  return {
    db: createPostgresDatabase(pool, logger),
    close: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}
