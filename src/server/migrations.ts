import { readdirSync, readFileSync } from 'node:fs';

/** Every migration in order, as `prisma migrate deploy` would apply them. For tests and throwaway databases only. */
export function allMigrationsSql(): string {
  const root = new URL('../../prisma/migrations/', import.meta.url);
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
    .map(name => readFileSync(new URL(`${name}/migration.sql`, root), 'utf8'))
    .join('\n');
}
