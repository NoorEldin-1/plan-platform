import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  PortalAccessService,
  type ClientAccessOverviewDto,
  type ClientGrantDto,
  type ClientShareDto,
} from './portal-access.service.js';
import {
  grantBody,
  inviteClientBody,
  requestApprovalBody,
  shareBody,
  type GrantBody,
  type InviteClientBody,
  type RequestApprovalBody,
  type ShareBody,
} from './portal.schemas.js';

/** Staff side of the client portal: who may see a project and what is shared (needs `client.manage_access`). */
@Controller('projects/:projectId/client-access')
export class PortalAccessController {
  constructor(private readonly access: PortalAccessService) {}

  @Get()
  @RequireAnyScope('client.manage_access')
  overview(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
  ): Promise<ClientAccessOverviewDto> {
    return this.access.overview(actor, projectId);
  }

  @Post('grants')
  @RequireAnyScope('client.manage_access')
  grant(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(grantBody)) body: GrantBody,
  ): Promise<ClientGrantDto> {
    return this.access.grant(actor, projectId, body);
  }

  @Post('invitations')
  @RequireAnyScope('client.manage_access')
  inviteClient(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(inviteClientBody)) body: InviteClientBody,
  ) {
    return this.access.inviteClient(actor, projectId, body);
  }

  @Delete('grants/:grantId')
  @HttpCode(204)
  @RequireAnyScope('client.manage_access')
  async revoke(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('grantId', UuidPipe) grantId: string,
  ): Promise<void> {
    await this.access.revoke(actor, projectId, grantId);
  }

  @Put('shares')
  @HttpCode(200)
  @RequireAnyScope('client.manage_access')
  share(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(shareBody)) body: ShareBody,
  ): Promise<ClientShareDto> {
    return this.access.share(actor, projectId, body);
  }

  @Delete('shares/:shareId')
  @HttpCode(204)
  @RequireAnyScope('client.manage_access')
  async unshare(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('shareId', UuidPipe) shareId: string,
  ): Promise<void> {
    await this.access.unshare(actor, projectId, shareId);
  }

  @Post('approvals')
  @HttpCode(201)
  @RequireAnyScope('client.manage_access')
  requestApproval(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(requestApprovalBody)) body: RequestApprovalBody,
  ): Promise<{ requestId: string; status: string; revision: number }> {
    return this.access.requestApproval(actor, projectId, body);
  }
}
