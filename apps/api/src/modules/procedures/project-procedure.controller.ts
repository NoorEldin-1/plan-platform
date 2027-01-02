import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put } from '@nestjs/common';
import {
  addStagesBody,
  decideGate,
  linkOutput,
  reopenStage,
  starterPlanRequest,
  suggestStagesBody,
  tailoringRequest,
  type AddStagesInput,
  type DecideGateInput,
  type LinkOutputInput,
  type StarterPlanRequest,
  type SuggestStagesInput,
  type TailoringRequestInput,
} from '@plan/validation';
import { z } from 'zod';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { ExtraStagesService } from './extra-stages.service.js';
import { StagesService } from './stages.service.js';
import { StarterService } from './starter.service.js';
import { TailoringService } from './tailoring.service.js';

const CODE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const KEY = /^[a-z][a-z0-9_]{0,63}$/;
const code = new ZodPipe(z.string().regex(CODE));
const key = new ZodPipe(z.string().regex(KEY));

/**
 * `/projects/:id/procedure`: a procedure project's stages and gates, its calculated progress and status line, and
 * the stage commands. The service checks the stage owner / management rules on top of the permissions here.
 */
@Controller('projects/:id/procedure')
@RequireFeature('procedures')
export class ProjectProcedureController {
  constructor(
    private readonly stages: StagesService,
    private readonly tailoring: TailoringService,
    private readonly starter: StarterService,
    private readonly extra: ExtraStagesService,
  ) {}

  /** Requests tailoring (merges) after creation: validated now, applied when its change request is approved. */
  @Post('tailoring')
  @RequireAnyScope('procedure.read')
  requestTailoring(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(tailoringRequest)) body: TailoringRequestInput,
  ) {
    return this.tailoring.request(actor, id, body);
  }

  /** Extra stages this project may need (AI, or rules when AI is off). Nothing is changed. */
  @Post('stage-suggestions')
  @RateLimit('ai')
  @HttpCode(200)
  @RequireAnyScope('procedure.read')
  suggestStages(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(suggestStagesBody)) body: SuggestStagesInput,
  ) {
    return this.extra.suggest(actor, id, body);
  }

  /** Adds stages of the project's own, with their criteria, outputs and tasks. For whoever manages the procedure. */
  @Post('stages')
  @HttpCode(200)
  @RequireAnyScope('procedure.read')
  addStages(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(addStagesBody)) body: AddStagesInput,
  ) {
    return this.extra.add(actor, id, body);
  }

  /** Adds the suggested tasks, risks, sprints and milestones the project does not have yet. Safe to repeat. */
  @Post('starter-plan')
  @HttpCode(200)
  @RequireAnyScope('project.update')
  starterPlan(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(starterPlanRequest)) body: StarterPlanRequest,
  ) {
    return this.starter.apply(actor, id, body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('procedure.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.stages.get(actor, id);
  }

  @Get('progress')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('procedure.read')
  progress(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.stages.progress(actor, id);
  }

  @Post('stages/:code/start')
  @HttpCode(200)
  @RequireAnyScope('project_stage.update')
  start(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
  ) {
    return this.stages.start(actor, id, stage);
  }

  @Post('stages/:code/criteria/:key/check')
  @HttpCode(200)
  @RequireAnyScope('project_stage.update')
  check(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
    @Param('key', key) criterion: string,
  ) {
    return this.stages.setCriterion(actor, id, stage, criterion, true);
  }

  @Post('stages/:code/criteria/:key/uncheck')
  @HttpCode(200)
  @RequireAnyScope('project_stage.update')
  uncheck(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
    @Param('key', key) criterion: string,
  ) {
    return this.stages.setCriterion(actor, id, stage, criterion, false);
  }

  @Put('stages/:code/outputs/:key/link')
  @RequireAnyScope('project_stage.update')
  link(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
    @Param('key', key) output: string,
    @Body(new ZodPipe(linkOutput)) body: LinkOutputInput,
  ) {
    return this.stages.linkOutput(actor, id, stage, output, body);
  }

  @Delete('stages/:code/outputs/:key/link')
  @RequireAnyScope('project_stage.update')
  unlink(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
    @Param('key', key) output: string,
  ) {
    return this.stages.unlinkOutput(actor, id, stage, output);
  }

  @Post('stages/:code/complete')
  @HttpCode(200)
  @RequireAnyScope('project_stage.update')
  complete(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
  ) {
    return this.stages.complete(actor, id, stage);
  }

  @Post('stages/:code/reopen')
  @HttpCode(200)
  @RequireAnyScope('procedure.read')
  reopen(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) stage: string,
    @Body(new ZodPipe(reopenStage)) body: { reason: string },
  ) {
    return this.stages.reopen(actor, id, stage, body.reason);
  }

  /** Approves a gate or sends its phase back. For the project's owner and managers, and the gate's approvers. */
  @Post('gates/:code/decision')
  @HttpCode(200)
  @RequireAnyScope('procedure.read')
  decideGate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('code', code) gate: string,
    @Body(new ZodPipe(decideGate)) body: DecideGateInput,
  ) {
    return this.stages.decideGate(actor, id, gate, body);
  }
}
