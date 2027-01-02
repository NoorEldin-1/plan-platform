import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { RequirePermission, SkipPermissionCheck, SupportReadable } from '@plan/permissions/nest';
import { CurrentAuth, IdentityOnly } from '../../auth/decorators.js';
import type { AuthContext } from '../../auth/auth.types.js';
import { RequireMfa } from '../../common/security/mfa.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  approveSupportRequestBody,
  createSupportRequestBody,
  type ApproveSupportRequestBody,
  type CreateSupportRequestBody,
} from './support-access.schemas.js';
import {
  SupportAccessService,
  type ActiveSupportAccessDto,
  type SupportGrantDto,
} from './support-access.service.js';

/**
 * Support access (task 4.8a, spec p.16). Operators request; organization owners (`support_access.manage`) grant,
 * deny and revoke. Granting is a privileged operation (multi-factor step-up when MFA is enforced).
 */
@Controller('support-access')
export class SupportAccessController {
  constructor(private readonly service: SupportAccessService) {}

  /** A platform operator (realm role) asks an organization for read access. Not org-scoped: they are no member. */
  @Post('requests')
  @IdentityOnly()
  @SkipPermissionCheck()
  request(
    @CurrentAuth() auth: AuthContext & { correlationId?: string },
    @Body(new ZodPipe(createSupportRequestBody)) body: CreateSupportRequestBody,
  ): Promise<SupportGrantDto> {
    return this.service.request(
      { userId: auth.user.id, claims: auth.identity.claims as Record<string, unknown> },
      body,
    );
  }

  /** Every member sees whether support access is active (the banner). Reveals expiry and scope only. */
  @Get('active')
  @SkipPermissionCheck()
  @SupportReadable()
  active(@CurrentActor() actor: Actor): Promise<ActiveSupportAccessDto> {
    return this.service.active(actor);
  }

  @Get('grants')
  @RequirePermission('support_access.manage')
  list(@CurrentActor() actor: Actor) {
    return this.service.list(actor);
  }

  @Post('grants/:id/approve')
  @HttpCode(200)
  @RequirePermission('support_access.manage')
  @RequireMfa('support_access.manage')
  approve(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(approveSupportRequestBody)) body: ApproveSupportRequestBody,
  ): Promise<SupportGrantDto> {
    return this.service.approve(actor, id, body);
  }

  @Post('grants/:id/deny')
  @HttpCode(200)
  @RequirePermission('support_access.manage')
  deny(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<SupportGrantDto> {
    return this.service.deny(actor, id);
  }

  @Post('grants/:id/revoke')
  @HttpCode(200)
  @RequirePermission('support_access.manage')
  revoke(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<SupportGrantDto> {
    return this.service.revoke(actor, id);
  }
}
