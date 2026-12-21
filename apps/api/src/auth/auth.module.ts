import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { createJwtVerifier } from '@plan/auth';
import { PermissionsGuard, PermissionsModule } from '@plan/permissions/nest';
import { AUTH_CONFIG, loadAuthConfig, type AuthConfig } from './auth.config.js';
import { AuthGuard, JWT_VERIFIER } from './auth.guard.js';
import { ClientLockoutGuard } from './client-lockout.guard.js';
import { IdentityService } from './identity.service.js';
import { MeController } from './me.controller.js';
import { MembershipService } from './membership.service.js';
import { RequestPrincipalResolver } from './request-principal.resolver.js';

/**
 * Identity (Keycloak OIDC) and organization membership.
 *
 * Global guards, in order: `AuthGuard` (authenticate, select organization, build the
 * principal), `ClientLockoutGuard` (external client accounts reach the client portal only) then `PermissionsGuard` (deny by default: a route needs `@RequirePermission`
 * or an explicit `@SkipPermissionCheck()`).
 */
@Module({
  imports: [PermissionsModule.forRoot({ principalResolver: new RequestPrincipalResolver() })],
  controllers: [MeController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: (): AuthConfig => loadAuthConfig() },
    {
      provide: JWT_VERIFIER,
      inject: [AUTH_CONFIG],
      useFactory: (config: AuthConfig) =>
        createJwtVerifier({
          issuer: config.issuer,
          audience: config.audience,
          clockToleranceSeconds: config.clockToleranceSeconds,
        }),
    },
    IdentityService,
    MembershipService,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: ClientLockoutGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [IdentityService, MembershipService, JWT_VERIFIER, AUTH_CONFIG],
})
export class AuthModule {}
