import { Controller, Get, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import {
  myDocumentsQuery,
  myGoalsQuery,
  myProjectsQuery,
  myTasksQuery,
  type MyDocumentsPage,
  type MyDocumentsQuery,
  type MyGoalsPage,
  type MyGoalsQuery,
  type MyProjectsPage,
  type MyProjectsQuery,
  type MyTasksPage,
  type MyTasksQuery,
} from './my-work.schemas.js';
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

  @Get('projects')
  @RequireAnyScope('project.read')
  projects(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(myProjectsQuery)) query: MyProjectsQuery,
  ): Promise<MyProjectsPage> {
    return this.work.projects(actor, query);
  }

  @Get('goals')
  @RequireAnyScope('goal.read')
  goals(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(myGoalsQuery)) query: MyGoalsQuery,
  ): Promise<MyGoalsPage> {
    return this.work.goalsOf(actor, query);
  }

  @Get('documents')
  @RequireAnyScope('knowledge.read')
  documents(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(myDocumentsQuery)) query: MyDocumentsQuery,
  ): Promise<MyDocumentsPage> {
    return this.work.documents(actor, query);
  }
}
