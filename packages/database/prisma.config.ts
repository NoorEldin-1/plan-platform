import { defineConfig } from 'prisma/config';

// Load the repo-root .env when present (Node >= 21.7). Real environment wins.
try {
  process.loadEnvFile(new URL('../../.env', import.meta.url));
} catch {
  // no .env: rely on the process environment
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Migrations run as plan_migrator (owner). Never the runtime role.
    // `prisma generate` does not connect, so a missing URL is fine there.
    url: process.env.DATABASE_MIGRATION_URL ?? '',
  },
});
