import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createSavedViewBody,
  deleteSavedViewQuery,
  updateSavedViewBody,
  type CreateSavedViewBody,
  type DeleteSavedViewQuery,
  type UpdateSavedViewBody,
} from './saved-views.schemas.js';
import { SavedViewsService } from './saved-views.service.js';

/** Saved task views of a project (task 2.5). The service re-checks the project scope and ownership. */
@Controller()
export class SavedViewsController {
  constructor(private readonly views: SavedViewsService) {}

  @Get('projects/:projectId/saved-views')
  @RequireAnyScope('task.read')
  list(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.views.list(actor, projectId);
  }

  @Post('projects/:projectId/saved-views')
  @RequireAnyScope('task.read')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createSavedViewBody)) body: CreateSavedViewBody,
  ) {
    return this.views.create(actor, projectId, body);
  }

  @Patch('saved-views/:id')
  @RequireAnyScope('task.read')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateSavedViewBody)) body: UpdateSavedViewBody,
  ) {
    return this.views.update(actor, id, body);
  }

  @Delete('saved-views/:id')
  @HttpCode(204)
  @RequireAnyScope('task.read')
  async remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(deleteSavedViewQuery)) q: DeleteSavedViewQuery,
  ): Promise<void> {
    await this.views.remove(actor, id, q.expectedVersion);
  }
}
