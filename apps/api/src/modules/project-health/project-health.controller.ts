import { Body, Controller, Delete, Get, HttpCode, Param, Put, Query } from '@nestjs/common';
import {
  resetProjectHealthOverrideQuery,
  setProjectHealthOverride,
  type ResetProjectHealthOverrideQuery,
  type SetProjectHealthOverrideInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { ProjectHealthService } from './project-health.service.js';

/** Project health and its manual override. The service re-checks the project scope on every call. */
@Controller('projects/:projectId/health')
export class ProjectHealthController {
  constructor(private readonly health: ProjectHealthService) {}

  @Get()
  @RequireAnyScope('project.read')
  get(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.health.get(actor, projectId);
  }

  /** Overrides the calculated health; the reason is mandatory. */
  @Put('override')
  @HttpCode(200)
  @RequireAnyScope('project.update')
  set(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(setProjectHealthOverride)) body: SetProjectHealthOverrideInput,
  ) {
    return this.health.setOverride(actor, projectId, body);
  }

  /** Back to the calculated health. */
  @Delete('override')
  @RequireAnyScope('project.update')
  reset(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Query(new ZodPipe(resetProjectHealthOverrideQuery)) q: ResetProjectHealthOverrideQuery,
  ) {
    return this.health.reset(actor, projectId, q);
  }
}
