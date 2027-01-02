import { Module } from '@nestjs/common';
import { defaultRateLimiterProvider, InviteThrottleGuard } from './invite-throttle.js';
import { OrganizationInvitationsController, InvitesController } from './invitations.controller.js';
import {
  INVITATIONS_CLOCK,
  INVITATIONS_CONFIG,
  INVITE_RATE_LIMITER,
  loadInvitationsConfig,
  type Clock,
  type InvitationsConfig,
} from './invitations.config.js';
import { InvitationsService } from './invitations.service.js';

/**
 * Invitations: create / list / revoke / resend (organization scoped, `member.invite`) and the token
 * endpoints `GET /invites/:token` (public preview) and `POST /invites/:token/accept`.
 *
 * Overridable providers: `INVITATIONS_CONFIG`, `INVITATIONS_CLOCK` (tests) and `INVITE_RATE_LIMITER`
 * (shared limiter for multi-instance deployments). E-mails are NOT sent here: the service writes
 * `invitation.created` / `invitation.resent` outbox events that the worker hands to
 * `sendInvitationEmail` from `@plan/notifications`.
 */
@Module({
  controllers: [OrganizationInvitationsController, InvitesController],
  providers: [
    InvitationsService,
    InviteThrottleGuard,
    defaultRateLimiterProvider,
    { provide: INVITATIONS_CONFIG, useFactory: (): InvitationsConfig => loadInvitationsConfig() },
    { provide: INVITATIONS_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
  ],
  // the unsubscribe links of notification e-mails use the same key material and the same limit for anonymous callers
  exports: [InvitationsService, INVITATIONS_CONFIG, INVITE_RATE_LIMITER],
})
export class InvitationsModule {}
