import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import {
  commitPlanImportBody,
  createPlanImportBody,
  planImportMappingQuery,
  stagePlanRowsBody,
  type CommitPlanImportBody,
  type CreatePlanImportBody,
  type PlanImportMappingQuery,
  type StagePlanRowsBody,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { PlanImportsService } from './imports.service.js';

@Controller('content-plan/imports')
export class PlanImportsController {
  constructor(private readonly imports: PlanImportsService) {}

  @Get('last-mapping')
  @RequireAnyScope('social.create_content')
  lastMapping(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(planImportMappingQuery)) query: PlanImportMappingQuery,
  ) {
    return this.imports.lastMapping(actor, query.signature);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  start(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createPlanImportBody)) body: CreatePlanImportBody,
  ) {
    return this.imports.start(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.create_content')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.imports.get(actor, id);
  }

  @Put(':id/rows')
  @RequireAnyScope('social.create_content')
  stage(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(stagePlanRowsBody)) body: StagePlanRowsBody,
  ) {
    return this.imports.stage(actor, id, body);
  }

  @Get(':id/preview')
  @RequireAnyScope('social.create_content')
  preview(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.imports.preview(actor, id);
  }

  @Post(':id/commit')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  commit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(commitPlanImportBody)) body: CommitPlanImportBody,
  ) {
    return this.imports.commit(actor, id, body);
  }

  @Post(':id/undo')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  undo(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.imports.undo(actor, id);
  }
}
