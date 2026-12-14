import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { bulkUpdateTasks, type BulkUpdateTasksInput } from '@plan/validation';
import { CurrentActor, type Actor } from '../../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../../organizations/zod.pipe.js';
import { RequireTaskScope } from '../tasks.guard.js';
import { TaskBulkService } from './task-bulk.service.js';

/**
 * Bulk edit of the tasks of one project. The guard is the coarse gate (any of the permissions the changes need, even
 * as a participant-only grant); each task is then authorized exactly as a single edit of it would be.
 */
@Controller()
export class TaskBulkController {
  constructor(private readonly bulk: TaskBulkService) {}

  @Post('projects/:projectId/tasks/bulk')
  @HttpCode(200)
  @RequireTaskScope('task.update', 'task.assign', 'task.transition', 'task.review')
  update(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(bulkUpdateTasks)) body: BulkUpdateTasksInput,
  ) {
    return this.bulk.bulk(actor, projectId, body);
  }
}
