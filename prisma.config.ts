import { defineConfig } from 'prisma/config';

// migrate diff only needs a URL shape; nothing connects unless a reviewed command (migrate deploy) is run deliberately.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: { url: process.env.DATABASE_URL ?? 'postgresql://localhost:5432/stockroom_dev' },
});
