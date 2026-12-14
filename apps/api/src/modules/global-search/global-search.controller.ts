import { Controller, Get, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import {
  globalSearchQuery,
  type GlobalSearchDto,
  type GlobalSearchQuery,
} from './global-search.schemas.js';
import { GlobalSearchService } from './global-search.service.js';

/** One search box for the whole workspace. Each group applies the permission of the module that owns it. */
@Controller('search')
export class GlobalSearchController {
  constructor(private readonly search: GlobalSearchService) {}

  @Get()
  @RequireAnyScope('project.read', 'task.read', 'member.read', 'knowledge.read')
  get(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(globalSearchQuery)) query: GlobalSearchQuery,
  ): Promise<GlobalSearchDto> {
    return this.search.search(actor, query);
  }
}
