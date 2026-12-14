import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { unauthenticated } from '../../auth/auth.errors.js';
import type { AuthContext, AuthenticatedRequest } from '../../auth/auth.types.js';
import { CurrentAuth, IdentityOnly, Public } from '../../auth/decorators.js';
import { InviteThrottleGuard } from './invite-throttle.js';
import { malformedId } from './invitations.errors.js';
import {
  createInvitationSchema,
  listInvitationsSchema,
  parseWith,
  type CreateInvitationInput,
  type ListInvitationsInput,
} from './invitations.schemas.js';
import {
  InvitationsService,
  type AcceptedInvitationDto,
  type InvitationDto,
  type InvitationPreviewDto,
  type InviterActor,
  type IssuedInvitationDto,
} from './invitations.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidParam = (value: string): string => {
  if (!UUID.test(value)) throw malformedId();
  return value.toLowerCase();
};

/** The acting membership (validated by `AuthGuard` for the `X-Org-Id` organization). */
const CurrentInviter = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): InviterActor => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const org = req.auth?.organization;
    if (!req.auth || !org) throw unauthenticated();
    return {
      userId: req.auth.user.id,
      displayName: req.auth.user.displayName,
      organizationId: org.organizationId,
      membershipId: org.membershipId,
      principal: org.principal,
      ...(req.correlationId ? { correlationId: req.correlationId } : {}),
    };
  },
);

/**
 * Spec p.15: `POST /organizations/:id/invitations`, plus list / revoke / resend.
 *
 * The permission is `member.invite` AT THE SCOPE THE INVITEE LANDS IN (organization, workspace or
 * department), which only the service can know after reading the body or the stored invitation. So the
 * static guard is skipped on purpose and `InvitationsService` is the single, mandatory enforcement point
 * (it also applies `canGrant` for the role). Every route below goes through it.
 */
@Controller('organizations/:orgId/invitations')
@SkipPermissionCheck()
export class OrganizationInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post()
  create(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
    @Body() body: unknown,
  ): Promise<IssuedInvitationDto> {
    const org = uuidParam(orgId);
    this.invitations.assertMayInvite(actor, org);
    const input: CreateInvitationInput = parseWith(createInvitationSchema, body);
    return this.invitations.create(actor, org, input);
  }

  /** Whether this organization lets people invite guests and clients (the invite dialog hides those roles when not). */
  @Get('policy')
  policy(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
  ): Promise<{ allowGuestInvites: boolean }> {
    return this.invitations.policy(actor, uuidParam(orgId));
  }

  /** Whether this organization lets people invite guests and clients (the invite dialog hides those roles when not). */
  @Get('policy')
  policy(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
  ): Promise<{ allowGuestInvites: boolean }> {
    return this.invitations.policy(actor, uuidParam(orgId));
  }

  @Get()
  list(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
    @Query() query: unknown,
  ): Promise<{ items: InvitationDto[]; total: number }> {
    const org = uuidParam(orgId);
    this.invitations.assertMayInvite(actor, org);
    const input: ListInvitationsInput = parseWith(listInvitationsSchema, query);
    return this.invitations.list(actor, org, input);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  revoke(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
    @Param('id') id: string,
  ): Promise<InvitationDto> {
    return this.invitations.revoke(actor, uuidParam(orgId), uuidParam(id));
  }

  @Post(':id/resend')
  @HttpCode(200)
  resend(
    @CurrentInviter() actor: InviterActor,
    @Param('orgId') orgId: string,
    @Param('id') id: string,
  ): Promise<IssuedInvitationDto> {
    return this.invitations.resend(actor, uuidParam(orgId), uuidParam(id));
  }
}

/** Token holder endpoints: a public preview and an authenticated accept (no organization header needed). */
@Controller('invites')
export class InvitesController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get(':token')
  @Public()
  @SkipPermissionCheck()
  @UseGuards(InviteThrottleGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  preview(@Param('token') token: string): Promise<InvitationPreviewDto> {
    return this.invitations.preview(token);
  }

  @Post(':token/accept')
  @HttpCode(200)
  @IdentityOnly()
  @SkipPermissionCheck()
  @UseGuards(InviteThrottleGuard)
  @Header('Cache-Control', 'no-store')
  accept(
    @CurrentAuth() auth: AuthContext,
    @Param('token') token: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<AcceptedInvitationDto> {
    return this.invitations.accept(
      {
        userId: auth.user.id,
        email: auth.identity.email,
        emailVerified: auth.identity.emailVerified,
        ...(req.correlationId ? { correlationId: req.correlationId } : {}),
      },
      token,
    );
  }
}
