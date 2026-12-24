import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Prisma CLI configuration. The CLI reads PRISMA_CLI_URL, which is set ONLY by scripts/prisma-safe.mjs after
 * it has checked the target (see that file). Do not call `prisma migrate ...` directly: the database is shared
 * with other projects. `prisma generate` does not connect, so it works without the variable.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.PRISMA_CLI_URL ?? 'postgresql://unused:unused@localhost:5432/unused?schema=rescuerelay' },
});
