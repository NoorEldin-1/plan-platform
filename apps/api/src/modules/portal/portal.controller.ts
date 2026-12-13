import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { PortalRoute } from '../../auth/decorators.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  clientDecisionBody,
  contentDecisionBody,
  type ClientDecisionBody,
  type ContentDecisionBody,
} from './portal.schemas.js';
import {
  PortalContentService,
  type PortalContentDetailDto,
  type PortalContentItemDto,
} from './portal-content.service.js';
import {
  PortalService,
  type PortalApprovalItemDto,
  type PortalProjectDto,
  type PortalProjectSummaryDto,
} from './portal.service.js';
import type { DownloadDto } from '../files/index.js';

/**
 * The client portal API (task 3.11), `/api/v1/portal/*`. These are the ONLY routes an external client account can
 * call (see `ClientLockoutGuard`); the service authorizes each call against the client's access grant and what
 * staff shared.
 */
@Controller('portal')
@PortalRoute()
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly content: PortalContentService,
  ) {}

  @Get('projects')
  projects(@CurrentActor() actor: Actor): Promise<{ items: PortalProjectSummaryDto[] }> {
    return this.portal.listProjects(actor);
  }

  @Get('projects/:projectId')
  project(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
  ): Promise<PortalProjectDto> {
    return this.portal.getProject(actor, projectId);
  }

  @Get('projects/:projectId/deliverables/:deliverableId/download')
  download(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('deliverableId', UuidPipe) deliverableId: string,
  ): Promise<DownloadDto> {
    return this.portal.download(actor, projectId, deliverableId);
  }

  @Get('approvals')
  approvals(@CurrentActor() actor: Actor): Promise<{ items: PortalApprovalItemDto[] }> {
    return this.portal.listApprovals(actor);
  }

  @Post('approvals/:requestId/decisions')
  @HttpCode(200)
  decide(
    @CurrentActor() actor: Actor,
    @Param('requestId', UuidPipe) requestId: string,
    @Body(new ZodPipe(clientDecisionBody)) body: ClientDecisionBody,
  ): Promise<{ requestId: string; status: string }> {
    return this.portal.decide(actor, requestId, body);
  }

  // ---- content approvals (task 3.3b) ---------------------------------------------------------------------

  @Get('content-approvals')
  contentApprovals(@CurrentActor() actor: Actor): Promise<{ items: PortalContentItemDto[] }> {
    return this.content.list(actor);
  }

  @Get('content-approvals/:requestId')
  contentApproval(
    @CurrentActor() actor: Actor,
    @Param('requestId', UuidPipe) requestId: string,
  ): Promise<PortalContentDetailDto> {
    return this.content.get(actor, requestId);
  }

  @Get('content-approvals/:requestId/files/:fileId/download')
  contentFile(
    @CurrentActor() actor: Actor,
    @Param('requestId', UuidPipe) requestId: string,
    @Param('fileId', UuidPipe) fileId: string,
  ): Promise<DownloadDto> {
    return this.content.download(actor, requestId, fileId);
  }

  @Post('content-approvals/:requestId/decisions')
  @HttpCode(200)
  decideContent(
    @CurrentActor() actor: Actor,
    @Param('requestId', UuidPipe) requestId: string,
    @Body(new ZodPipe(contentDecisionBody)) body: ContentDecisionBody,
  ): Promise<{ requestId: string; status: string }> {
    return this.content.decide(actor, requestId, body);
  }
}
