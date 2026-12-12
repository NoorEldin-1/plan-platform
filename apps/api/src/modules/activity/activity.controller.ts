import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { activityQuery, uuid, type ActivityQuery } from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { ActivityService } from './activity.service.js';

const resourceActivityQuery = activityQuery.extend({
  resourceType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  resourceId: uuid,
});
type ResourceActivityQuery = z.infer<typeof resourceActivityQuery>;

/** Activity feeds. Coarse gate `project.read`; the service authorizes against the project / the resource. */
@Controller()
export class ActivityController {
  constructor(private readonly activity: ActivityService) {}

  @Get('projects/:id/activity')
  @RequireAnyScope('project.read')
  project(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Query(new ZodPipe(activityQuery)) q: ActivityQuery,
  ) {
    return this.activity.forProject(actor, id, q);
  }

  @Get('activity')
  @RequireAnyScope('project.read')
  resource(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(resourceActivityQuery)) q: ResourceActivityQuery,
  ) {
    return this.activity.forResource(actor, q.resourceType, q.resourceId, q);
  }
}
