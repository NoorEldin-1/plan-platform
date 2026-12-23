import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createChecklistItem,
  createCustomField,
  createTask,
  deleteTaskQuery,
  taskListQuery,
  updateChecklistItem,
  updateCustomField,
  updateTask,
  type CreateChecklistItemInput,
  type CreateCustomFieldInput,
  type CreateTaskInput,
  type DeleteTaskQuery,
  type TaskListQuery,
  type UpdateChecklistItemInput,
  type UpdateCustomFieldInput,
  type UpdateTaskInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { RequireTaskScope } from './tasks.guard.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { CustomFieldsService } from './custom-fields.service.js';
import { TaskChecklistService } from './task-checklist.service.js';
import { TasksService } from './tasks.service.js';

/**
 * Tasks. Guards are the coarse gate (the permission must be held at SOME scope, deny by default); the services
 * then check the exact scope of the stored project plus the task's participants. Unknown ids, other
 * organizations' ids and invisible projects are all 404.
 */
@Controller()
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly checklist: TaskChecklistService,
    private readonly fields: CustomFieldsService,
  ) {}

  @Get('projects/:projectId/tasks')
  @RequireAnyScope('task.read')
  list(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Query(new ZodPipe(taskListQuery)) q: TaskListQuery,
  ) {
    return this.tasks.list(actor, projectId, q);
  }

  @Post('projects/:projectId/tasks')
  @RequireAnyScope('task.create')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createTask)) body: CreateTaskInput,
  ) {
    return this.tasks.create(actor, projectId, body);
  }

  @Get('tasks/:id')
  @RequireAnyScope('task.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.tasks.get(actor, id);
  }

  /** Material fields need `task.update`; assignees, reviewer and approver need `task.assign` (both when both). */
  @Patch('tasks/:id')
  @RequireTaskScope('task.update', 'task.assign')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateTask)) body: UpdateTaskInput,
  ) {
    return this.tasks.update(actor, id, body);
  }

  @Delete('tasks/:id')
  @HttpCode(204)
  @RequireAnyScope('task.delete', 'project.update')
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(deleteTaskQuery)) q: DeleteTaskQuery,
  ): Promise<void> {
    await this.tasks.remove(actor, id, q.expectedVersion);
  }

  // checklist
  @Get('tasks/:id/checklist')
  @RequireAnyScope('task.read')
  checklistList(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.checklist.list(actor, id);
  }

  @Post('tasks/:id/checklist')
  @RequireTaskScope('task.update')
  checklistAdd(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createChecklistItem)) body: CreateChecklistItemInput,
  ) {
    return this.checklist.add(actor, id, body);
  }

  @Patch('tasks/:id/checklist/:itemId')
  @RequireTaskScope('task.update')
  checklistUpdate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('itemId', UuidPipe) itemId: string,
    @Body(new ZodPipe(updateChecklistItem)) body: UpdateChecklistItemInput,
  ) {
    return this.checklist.update(actor, id, itemId, body);
  }

  @Delete('tasks/:id/checklist/:itemId')
  @HttpCode(204)
  @RequireTaskScope('task.update')
  async checklistRemove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('itemId', UuidPipe) itemId: string,
  ): Promise<void> {
    await this.checklist.remove(actor, id, itemId);
  }

  // custom field definitions
  @Get('projects/:projectId/custom-fields')
  @RequireAnyScope('task.read')
  fieldList(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Query('includeArchived') includeArchived?: string,
  ) {
    return this.fields.list(actor, projectId, includeArchived === 'true');
  }

  @Post('projects/:projectId/custom-fields')
  @RequireAnyScope('project.update')
  fieldCreate(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createCustomField)) body: CreateCustomFieldInput,
  ) {
    return this.fields.create(actor, projectId, body);
  }

  @Patch('projects/:projectId/custom-fields/:fieldId')
  @RequireAnyScope('project.update')
  fieldUpdate(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Param('fieldId', UuidPipe) fieldId: string,
    @Body(new ZodPipe(updateCustomField)) body: UpdateCustomFieldInput,
  ) {
    return this.fields.update(actor, projectId, fieldId, body);
  }
}
