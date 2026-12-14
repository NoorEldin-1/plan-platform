import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type { Redis } from 'ioredis';
import { ReadinessModule, VALKEY } from '../../readiness/readiness.module.js';
import { loadMfaConfig, MFA_CONFIG, MfaGuard } from './mfa.js';
import { loadRateLimitConfig, RATE_LIMIT_CONFIG, RATE_LIMIT_STORE } from './rate-limit.config.js';
import { RateLimitGuard } from './rate-limit.js';
import {
  InMemoryRateLimitStore,
  type RateLimitStore,
  ValkeyRateLimitStore,
} from './rate-limit.store.js';

/**
 * Security controls of task 4.8a. Imported by AppModule right AFTER AuthModule: global guards run in registration
 * order, and the per-user / per-organization limits and the MFA step-up need the authenticated caller.
 * The per-address limit and the response headers are middleware (see `configureApp`).
 */
@Global()
@Module({
  imports: [ReadinessModule],
  providers: [
    { provide: RATE_LIMIT_CONFIG, useFactory: () => loadRateLimitConfig() },
    {
      provide: RATE_LIMIT_STORE,
      inject: [VALKEY],
      // Shared by every API instance when Valkey is configured; per process otherwise (development, tests).
      useFactory: (valkey: Redis | null): RateLimitStore =>
        valkey ? new ValkeyRateLimitStore(valkey) : new InMemoryRateLimitStore(),
    },
    { provide: MFA_CONFIG, useFactory: () => loadMfaConfig() },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: MfaGuard },
  ],
  exports: [RATE_LIMIT_CONFIG, RATE_LIMIT_STORE, MFA_CONFIG],
})
export class SecurityModule {}
