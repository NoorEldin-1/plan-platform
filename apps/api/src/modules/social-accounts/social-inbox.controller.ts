import { Body, Controller, Get, Header, Param, Patch, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/index.js';
import {
  listInboxQuery,
  updateInboxItemBody,
  type ListInboxQuery,
  type UpdateInboxItemBody,
} from './social-inbox.schemas.js';
import { SocialInboxService } from './social-inbox.service.js';

/** `/studio/inbox` (feature `studio.inbox`): the community inbox the worker fills. Nothing is cacheable. */
@Controller('studio/inbox')
@RequireFeature('studio.inbox')
export class SocialInboxController {
  constructor(private readonly inbox: SocialInboxService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listInboxQuery)) q: ListInboxQuery) {
    return this.inbox.list(actor, q);
  }

  @Get('sync')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  sync(@CurrentActor() actor: Actor) {
    return this.inbox.sync(actor);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.publish')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateInboxItemBody)) body: UpdateInboxItemBody,
  ) {
    return this.inbox.update(actor, id, body);
  }
}
