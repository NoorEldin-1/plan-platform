import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createDestinationBody,
  createHookBody,
  createWorkflowBody,
  listQuery,
  listRunsQuery,
  updateWorkflowBody,
  versionedBody,
  type CreateDestinationBody,
  type CreateHookBody,
  type CreateWorkflowBody,
  type ListQuery,
  type ListRunsQuery,
  type UpdateWorkflowBody,
  type VersionedBody,
} from '@plan/validation';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/index.js';
import { AutomationService } from './automation.service.js';
import { describeWorkflowBody, type DescribeWorkflowBody } from './describe-workflow.js';
import { DescribeWorkflowService } from './describe-workflow.service.js';

/**
 * Workflow automation (task 4.1). Feature flag `automation`: when off every route answers 404 FEATURE_DISABLED.
 * Writes need `automation.manage`, reads `automation.read` (or manage), replay `automation.replay`, approving an
 * outbound destination `integration.manage`. The service re-checks each at organization level.
 */
@Controller('automation')
@RequireFeature('automation')
export class AutomationController {
  constructor(
    private readonly automation: AutomationService,
    private readonly describer: DescribeWorkflowService,
  ) {}

  @Get('actions')
  @RequireAnyScope('automation.read', 'automation.manage')
  actions(@CurrentActor() actor: Actor) {
    return this.automation.actions(actor);
  }

  @Post('workflows')
  @RequireAnyScope('automation.manage')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createWorkflowBody)) body: CreateWorkflowBody,
  ) {
    return this.automation.create(actor, body);
  }

  /** Builds a draft workflow from a person's words (needs the AI feature). It is not published or enabled. */
  @Post('workflows/describe')
  @RateLimit('ai')
  @RequireAnyScope('automation.manage')
  describe(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(describeWorkflowBody)) body: DescribeWorkflowBody,
  ) {
    return this.describer.build(actor, body);
  }

  @Get('workflows')
  @RequireAnyScope('automation.read', 'automation.manage')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listQuery)) q: ListQuery) {
    return this.automation.list(actor, q);
  }

  @Get('workflows/:id')
  @RequireAnyScope('automation.read', 'automation.manage')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.get(actor, id);
  }

  @Patch('workflows/:id')
  @RequireAnyScope('automation.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateWorkflowBody)) body: UpdateWorkflowBody,
  ) {
    return this.automation.update(actor, id, body);
  }

  @Delete('workflows/:id')
  @HttpCode(204)
  @RequireAnyScope('automation.manage')
  async archive(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionedBody)) body: VersionedBody,
  ): Promise<void> {
    await this.automation.archive(actor, id, body.expectedVersion);
  }

  @Post('workflows/:id/validate')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  validate(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.validate(actor, id);
  }

  @Post('workflows/:id/publish')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  publish(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionedBody)) body: VersionedBody,
  ) {
    return this.automation.publish(actor, id, body.expectedVersion);
  }

  @Post('workflows/:id/enable')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  enable(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionedBody)) body: VersionedBody,
  ) {
    return this.automation.setEnabled(actor, id, body.expectedVersion, true);
  }

  @Post('workflows/:id/disable')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  disable(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(versionedBody)) body: VersionedBody,
  ) {
    return this.automation.setEnabled(actor, id, body.expectedVersion, false);
  }

  @Get('runs')
  @RequireAnyScope('automation.read', 'automation.manage')
  runs(@CurrentActor() actor: Actor, @Query(new ZodPipe(listRunsQuery)) q: ListRunsQuery) {
    return this.automation.runs(actor, q);
  }

  /** The failed-run queue: runs that exhausted their retries, were refused or were blocked by a guard. */
  @Get('runs/failed')
  @RequireAnyScope('automation.read', 'automation.manage')
  failed(@CurrentActor() actor: Actor, @Query(new ZodPipe(listRunsQuery)) q: ListRunsQuery) {
    return this.automation.runs(actor, q, ['failed', 'blocked']);
  }

  @Get('runs/:id')
  @RequireAnyScope('automation.read', 'automation.manage')
  run(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.run(actor, id);
  }

  @Post('runs/:id/replay')
  @RequireAnyScope('automation.replay')
  replay(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.replay(actor, id);
  }

  @Post('hooks')
  @RequireAnyScope('automation.manage')
  createHook(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createHookBody)) body: CreateHookBody,
  ) {
    return this.automation.createHook(actor, body);
  }

  @Get('hooks')
  @RequireAnyScope('automation.read', 'automation.manage')
  hooks(@CurrentActor() actor: Actor) {
    return this.automation.hooks(actor);
  }

  @Post('hooks/:id/rotate')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  rotateHook(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.rotateHook(actor, id);
  }

  @Post('hooks/:id/disable')
  @HttpCode(200)
  @RequireAnyScope('automation.manage')
  disableHook(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.disableHook(actor, id);
  }

  @Post('destinations')
  @RequireAnyScope('integration.manage')
  createDestination(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createDestinationBody)) body: CreateDestinationBody,
  ) {
    return this.automation.createDestination(actor, body);
  }

  @Get('destinations')
  @RequireAnyScope('automation.read', 'automation.manage')
  destinations(@CurrentActor() actor: Actor) {
    return this.automation.destinations(actor);
  }

  @Post('destinations/:id/disable')
  @HttpCode(200)
  @RequireAnyScope('integration.manage')
  disableDestination(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.automation.disableDestination(actor, id);
  }
}
