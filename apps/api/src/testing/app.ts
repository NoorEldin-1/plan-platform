import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { PinoLogger } from '@plan/observability';
import { createDb, createSystemDb, type PrismaClient } from '@plan/database';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { AUTH_CONFIG, type AuthConfig } from '../auth/auth.config.js';
import { DB } from '../database/database.module.js';
import type { TestInfra } from './provided.js';
import { ProbeModule } from './probe.controller.js';

export interface TestApp {
  app: INestApplication;
  baseUrl: string;
  db: PrismaClient;
  /** plan_migrator client: arrange fixtures that the runtime role cannot (suspend, delete, ...). */
  systemDb: PrismaClient;
  request(path: string, init?: RequestInit & { token?: string; org?: string }): Promise<Response>;
  close(): Promise<void>;
}

export async function createTestApp(
  infra: TestInfra,
  auth: AuthConfig,
  options: { logger?: PinoLogger } = {},
): Promise<TestApp> {
  const db = createDb({ connectionString: infra.appUrl, max: 5 });
  const systemDb = createSystemDb({ connectionString: infra.migratorUrl });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule, ProbeModule] })
    .overrideProvider(DB)
    .useValue(db)
    .overrideProvider(AUTH_CONFIG)
    .useValue(auth)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app, options.logger ? { logger: options.logger } : {});
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  return {
    app,
    baseUrl: baseUrl.replace('[::1]', '127.0.0.1'),
    db,
    systemDb,
    request(path, { token, org, headers, ...init } = {}) {
      const h = new Headers(headers);
      if (token) h.set('authorization', `Bearer ${token}`);
      if (org) h.set('x-org-id', org);
      return fetch(`${baseUrl.replace('[::1]', '127.0.0.1')}${path}`, { ...init, headers: h });
    },
    async close() {
      await app.close();
      await systemDb.$disconnect();
    },
  };
}
