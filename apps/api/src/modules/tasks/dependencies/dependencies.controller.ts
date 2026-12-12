import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { createDependency, type CreateDependencyInput } from '@plan/validation';
import { CurrentActor, type Actor } from '../../organizations/actor.js';
import { RequireAnyScope } from '../../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../../organizations/zod.pipe.js';
import { RequireTaskScope } from '../tasks.guard.js';
import { DependenciesService } from './dependencies.service.js';

/**
 * Dependencies and the project timeline. Guards are the coarse gate; the service checks the exact scope on the
 * stored project and tasks. Unknown, foreign and invisible ids are all 404.
 */
@Controller()
export class DependenciesController {
  constructor(private readonly dependencies: DependenciesService) {}

  @Get('tasks/:id/dependencies')
  @RequireAnyScope('task.read')
  list(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.dependencies.listForTask(actor, id);
  }

  /** `:id` is the successor (the task that waits); the body names the predecessor (its blocker). */
  @Post('tasks/:id/dependencies')
  @RequireTaskScope('task.assign')
  add(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createDependency)) body: CreateDependencyInput,
  ) {
    return this.dependencies.add(actor, id, body);
  }

  @Delete('tasks/:id/dependencies/:dependencyId')
  @HttpCode(204)
  @RequireTaskScope('task.assign')
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('dependencyId', UuidPipe) dependencyId: string,
  ): Promise<void> {
    await this.dependencies.remove(actor, id, dependencyId);
  }

  @Get('projects/:projectId/timeline')
  @RequireAnyScope('task.read')
  timeline(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.dependencies.timeline(actor, projectId);
  }
}
