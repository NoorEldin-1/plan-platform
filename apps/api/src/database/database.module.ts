import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDb, type PrismaClient } from '@plan/database';

/** Injection token for the runtime Prisma client (role plan_app, RLS enforced). */
export const DB = Symbol.for('plan:db');

/**
 * Owns the process-wide runtime database client. Always use it through
 * `withTenant` / `withUser` from `@plan/database`: queries issued directly on the
 * client carry no tenant context and see no tenant rows.
 */
@Global()
@Module({
  providers: [
    {
      provide: DB,
      useFactory: (): PrismaClient => createDb({ applicationName: 'plan-api', max: 10 }),
    },
  ],
  exports: [DB],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.$disconnect();
  }
}
