import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import {
  submitTask,
  transitionTask,
  type SubmitTaskInput,
  type TransitionTaskInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../../organizations/actor.js';
import { RequireAnyScope } from '../../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../../organizations/zod.pipe.js';
import { RequireTaskScope } from '../tasks.guard.js';
import { TaskTransitionsService } from './task-transitions.service.js';

/**
 * The task state machine API (task 2.3). Guards are the coarse gate (the permission must be held at SOME
 * scope, possibly as a participant-only grant); the service evaluates the exact permission of each move on the
 * task. Unknown ids, other organizations' ids and invisible projects are all 404.
 */
@Controller()
export class TaskTransitionsController {
  constructor(private readonly transitions: TaskTransitionsService) {}

  /** One move between states; `expectedVersion` guards against concurrent changes (409 STALE_VERSION). */
  @Post('tasks/:id/transitions')
  @HttpCode(200)
  // `task.read`: whoever is named as a task's reviewer may review it, which only the service can tell.
  @RequireTaskScope('task.transition', 'task.review', 'task.read')
  transition(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(transitionTask)) body: TransitionTaskInput,
  ) {
    return this.transitions.transition(actor, id, body);
  }

  /** Submits the task: validates deliverables and criteria, freezes a revision, starts the review path. */
  @Post('tasks/:id/submit')
  @HttpCode(200)
  @RequireTaskScope('task.submit')
  submit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(submitTask)) body: SubmitTaskInput,
  ) {
    return this.transitions.submit(actor, id, body);
  }

  /** Status, available moves, submissions, history and approval progress of one task. */
  @Get('tasks/:id/workflow')
  @RequireAnyScope('task.read')
  workflow(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.transitions.workflow(actor, id);
  }
}
