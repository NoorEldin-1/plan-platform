import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireTaskScope } from '../tasks/index.js';
import {
  closeSprintBody,
  createSprintBody,
  moveTaskBody,
  startSprintBody,
  storyPointsBody,
  updateSprintBody,
  type CloseSprintBody,
  type CreateSprintBody,
  type MoveTaskBody,
  type StartSprintBody,
  type StoryPointsBody,
  type UpdateSprintBody,
} from './sprints.schemas.js';
import { SprintsService } from './sprints.service.js';

/**
 * Sprints and the backlog. Guards are the coarse gate (deny by default); the service checks the exact scope of the
 * stored project. Unknown ids, other organizations' ids and invisible projects are all 404.
 */
@Controller()
export class SprintsController {
  constructor(private readonly sprints: SprintsService) {}

  @Get('projects/:projectId/sprints')
  @RequireAnyScope('task.read')
  list(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.sprints.list(actor, projectId);
  }

  @Post('projects/:projectId/sprints')
  @RequireAnyScope('task.assign')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createSprintBody)) body: CreateSprintBody,
  ) {
    return this.sprints.create(actor, projectId, body);
  }

  @Get('sprints/:id')
  @RequireAnyScope('task.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.sprints.get(actor, id);
  }

  @Patch('sprints/:id')
  @RequireAnyScope('task.assign')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateSprintBody)) body: UpdateSprintBody,
  ) {
    return this.sprints.update(actor, id, body);
  }

  @Post('sprints/:id/start')
  @HttpCode(200)
  @RequireAnyScope('task.assign')
  start(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(startSprintBody)) body: StartSprintBody,
  ) {
    return this.sprints.start(actor, id, body);
  }

  @Post('sprints/:id/close')
  @HttpCode(200)
  @RequireAnyScope('task.assign')
  close(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(closeSprintBody)) body: CloseSprintBody,
  ) {
    return this.sprints.close(actor, id, body);
  }

  @Get('projects/:projectId/backlog')
  @RequireAnyScope('task.read')
  backlog(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.sprints.backlog(actor, projectId);
  }

  /** Reorder and/or plan: places the task right after `afterTaskId` in the sprint or the backlog. */
  @Post('projects/:projectId/backlog/move')
  @HttpCode(200)
  @RequireAnyScope('task.assign')
  move(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(moveTaskBody)) body: MoveTaskBody,
  ) {
    return this.sprints.moveTask(actor, projectId, body);
  }

  @Put('tasks/:id/story-points')
  @RequireTaskScope('task.update')
  storyPoints(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(storyPointsBody)) body: StoryPointsBody,
  ) {
    return this.sprints.setStoryPoints(actor, id, body.expectedVersion, body.storyPoints);
  }
}
