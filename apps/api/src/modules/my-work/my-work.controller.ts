import { Controller, Get, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import { myTasksQuery, type MyTasksPage, type MyTasksQuery } from './my-work.schemas.js';
import { MyWorkService } from './my-work.service.js';

/** `/me/*`: reads about the signed-in person's own work. */
@Controller('me')
export class MyWorkController {
  constructor(private readonly work: MyWorkService) {}

  @Get('tasks')
  @RequireAnyScope('task.read')
  tasks(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(myTasksQuery)) query: MyTasksQuery,
  ): Promise<MyTasksPage> {
    return this.work.tasks(actor, query);
  }
}
