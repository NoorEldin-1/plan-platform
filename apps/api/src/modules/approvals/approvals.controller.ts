import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { ApprovalDelegationsService, type DelegationDto } from './approvals.delegations.service.js';
import {
  cancelBody,
  createDelegationBody,
  createTemplateBody,
  createVersionBody,
  decideBody,
  delegationListQuery,
  inboxQuery,
  requestListQuery,
  submitBody,
  templateListQuery,
  type CancelBody,
  type CreateDelegationBody,
  type CreateTemplateBody,
  type CreateVersionBody,
  type DecideBody,
  type DelegationListQuery,
  type InboxQuery,
  type RequestListQuery,
  type SubmitBody,
  type TemplateListQuery,
} from './approvals.schemas.js';
import {
  ApprovalsService,
  type InboxItemDto,
  type RequestDto,
  type RequestSummaryDto,
  type TimerRunResult,
} from './approvals.service.js';
import {
  ApprovalTemplatesService,
  type TemplateDetailDto,
  type TemplateDto,
} from './approvals.templates.service.js';
import type { Page } from '../organizations/pagination.js';

/**
 * Approval engine API (task 2.9), mounted at `/api/v1/approvals`.
 *
 * Authorization is two-layered: the decorator is a coarse deny-by-default gate (the permission must
 * be held at SOME scope); the services then apply the exact rule (org-level template management,
 * assigned approver, delegation, separation of duties).
 */
@Controller('approvals')
export class ApprovalsController {
  constructor(
    private readonly templates: ApprovalTemplatesService,
    private readonly requests: ApprovalsService,
    private readonly delegations: ApprovalDelegationsService,
  ) {}

  // -- templates -----------------------------------------------------------

  @Post('templates')
  @RequireAnyScope('approval.manage_templates')
  createTemplate(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createTemplateBody)) body: CreateTemplateBody,
  ): Promise<TemplateDetailDto> {
    return this.templates.create(actor, body);
  }

  @Get('templates')
  @RequireAnyScope(
    'approval.read',
    'approval.request',
    'approval.decide',
    'approval.manage_templates',
  )
  listTemplates(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(templateListQuery)) query: TemplateListQuery,
  ): Promise<Page<TemplateDto>> {
    return this.templates.list(actor, query);
  }

  @Get('templates/:id')
  @RequireAnyScope(
    'approval.read',
    'approval.request',
    'approval.decide',
    'approval.manage_templates',
  )
  getTemplate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<TemplateDetailDto> {
    return this.templates.get(actor, id);
  }

  @Post('templates/:id/versions')
  @RequireAnyScope('approval.manage_templates')
  createTemplateVersion(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createVersionBody)) body: CreateVersionBody,
  ): Promise<TemplateDetailDto> {
    return this.templates.createVersion(actor, id, body);
  }

  @Post('templates/:id/archive')
  @HttpCode(200)
  @RequireAnyScope('approval.manage_templates')
  archiveTemplate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<TemplateDetailDto> {
    return this.templates.archive(actor, id);
  }

  // -- requests ------------------------------------------------------------

  @Post('requests')
  @RequireAnyScope('approval.request')
  submit(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(submitBody)) body: SubmitBody,
  ): Promise<RequestDto> {
    return this.requests.submit(actor, body);
  }

  @Get('requests')
  @RequireAnyScope('approval.read', 'approval.request', 'approval.decide')
  listRequests(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(requestListQuery)) query: RequestListQuery,
  ): Promise<Page<RequestSummaryDto>> {
    return this.requests.list(actor, query);
  }

  @Get('requests/:id')
  @RequireAnyScope('approval.read', 'approval.request', 'approval.decide')
  getRequest(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<RequestDto> {
    return this.requests.get(actor, id);
  }

  @Post('requests/:id/decisions')
  @HttpCode(200)
  @RequireAnyScope('approval.decide')
  decide(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(decideBody)) body: DecideBody,
  ): Promise<RequestDto> {
    return this.requests.decide(actor, id, body);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  @RequireAnyScope('approval.request', 'approval.manage_templates')
  cancel(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(cancelBody)) body: CancelBody,
  ): Promise<RequestDto> {
    return this.requests.cancel(actor, id, body);
  }

  @Get('inbox')
  @RequireAnyScope('approval.decide')
  inbox(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(inboxQuery)) query: InboxQuery,
  ): Promise<Page<InboxItemDto>> {
    return this.requests.inbox(actor, query);
  }

  // -- delegations ---------------------------------------------------------

  @Post('delegations')
  @RequireAnyScope('approval.delegate', 'approval.manage_templates')
  createDelegation(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createDelegationBody)) body: CreateDelegationBody,
  ): Promise<DelegationDto> {
    return this.delegations.create(actor, body);
  }

  @Get('delegations')
  @RequireAnyScope('approval.delegate', 'approval.manage_templates', 'approval.decide')
  listDelegations(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(delegationListQuery)) query: DelegationListQuery,
  ): Promise<Page<DelegationDto>> {
    return this.delegations.list(actor, query);
  }

  @Post('delegations/:id/revoke')
  @HttpCode(200)
  @RequireAnyScope('approval.delegate', 'approval.manage_templates', 'approval.decide')
  revokeDelegation(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<DelegationDto> {
    return this.delegations.revoke(actor, id);
  }

  // -- maintenance ---------------------------------------------------------

  /** Fires due reminders and escalations (also run by a scheduler). */
  @Post('maintenance/timers')
  @HttpCode(200)
  @RequireAnyScope('approval.manage_templates')
  runTimers(@CurrentActor() actor: Actor): Promise<TimerRunResult> {
    return this.requests.processTimers(actor);
  }
}
