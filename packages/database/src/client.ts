import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/client/client.js';

export interface CreateDbOptions {
  /** Defaults to DATABASE_URL (the restricted runtime role plan_app). */
  connectionString?: string;
  /** Pool size. */
  max?: number;
  /** Shown in pg_stat_activity. */
  applicationName?: string;
}

/**
 * Creates a Prisma client over a pg pool. By default this connects with
 * DATABASE_URL, i.e. as plan_app (no ownership, NOBYPASSRLS).
 *
 * Queries issued directly on this client carry NO tenant context and therefore
 * see no tenant rows. Use `withTenant` (or `forTenant`) for tenant work.
 */
export function createDb(options: CreateDbOptions = {}): PrismaClient {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (runtime role plan_app)');
  }
  return buildClient(connectionString, options);
}

/**
 * Client for the migration/seed role (plan_migrator). Server-side tooling
 * only: it owns the schema. Never use it to serve requests.
 */
export function createSystemDb(options: CreateDbOptions = {}): PrismaClient {
  const connectionString = options.connectionString ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error('DATABASE_MIGRATION_URL is not set (migration role plan_migrator)');
  }
  return buildClient(connectionString, { max: 2, ...options });
}

function buildClient(connectionString: string, options: CreateDbOptions): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
    max: options.max,
    application_name: options.applicationName ?? 'plan',
  });
  return new PrismaClient({ adapter });
}

let runtimeDb: PrismaClient | undefined;
let systemDb: PrismaClient | undefined;

/** Process-wide runtime client (lazy). */
export function getDb(): PrismaClient {
  runtimeDb ??= createDb();
  return runtimeDb;
}

/** Process-wide migration-role client (lazy). */
export function getSystemDb(): PrismaClient {
  systemDb ??= createSystemDb();
  return systemDb;
}

/** Disconnects the shared clients (tests, graceful shutdown). */
export async function closeDb(): Promise<void> {
  const clients = [runtimeDb, systemDb];
  runtimeDb = undefined;
  systemDb = undefined;
  await Promise.all(clients.map((c) => c?.$disconnect()));
}
