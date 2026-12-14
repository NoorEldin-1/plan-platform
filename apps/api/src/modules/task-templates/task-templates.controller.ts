import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createTaskTemplate,
  deleteTaskTemplateQuery,
  instantiateTaskTemplate,
  updateTaskTemplate,
  type CreateTaskTemplateInput,
  type DeleteTaskTemplateQuery,
  type InstantiateTaskTemplateInput,
  type UpdateTaskTemplateInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { TaskTemplatesService } from './task-templates.service.js';

/** Task templates and recurring tasks of a project. The service re-checks the project scope on every call. */
@Controller()
export class TaskTemplatesController {
  constructor(private readonly templates: TaskTemplatesService) {}

  @Get('projects/:projectId/task-templates')
  @RequireAnyScope('task.read')
  list(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.templates.list(actor, projectId);
  }

  @Post('projects/:projectId/task-templates')
  @RequireAnyScope('task.create')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createTaskTemplate)) body: CreateTaskTemplateInput,
  ) {
    return this.templates.create(actor, projectId, body);
  }

  @Get('task-templates/:id')
  @RequireAnyScope('task.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.templates.get(actor, id);
  }

  @Patch('task-templates/:id')
  @RequireAnyScope('task.create')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateTaskTemplate)) body: UpdateTaskTemplateInput,
  ) {
    return this.templates.update(actor, id, body);
  }

  @Delete('task-templates/:id')
  @HttpCode(204)
  @RequireAnyScope('task.create')
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(deleteTaskTemplateQuery)) q: DeleteTaskTemplateQuery,
  ): Promise<void> {
    await this.templates.remove(actor, id, q.expectedVersion);
  }

  @Get('task-templates/:id/occurrences')
  @RequireAnyScope('task.read')
  occurrences(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.templates.occurrences(actor, id);
  }

  /** Creates a task from the template; the task rules and the caller's `task.create` apply as for any new task. */
  @Post('task-templates/:id/tasks')
  @RequireAnyScope('task.create')
  instantiate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(instantiateTaskTemplate)) body: InstantiateTaskTemplateInput,
  ) {
    return this.templates.instantiate(actor, id, body);
  }
}
