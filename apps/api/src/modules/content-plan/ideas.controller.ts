import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  convertPlanIdeaBody,
  createPlanIdeaBody,
  planIdeaQuery,
  planVersionBody,
  updatePlanIdeaBody,
  type ConvertPlanIdeaBody,
  type CreatePlanIdeaBody,
  type PlanIdeaQuery,
  type PlanVersionBody,
  type UpdatePlanIdeaBody,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { PlanIdeasService } from './ideas.service.js';

@Controller('content-plan/ideas')
export class PlanIdeasController {
  constructor(private readonly ideas: PlanIdeasService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(planIdeaQuery)) query: PlanIdeaQuery) {
    return this.ideas.list(actor, query);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createPlanIdeaBody)) body: CreatePlanIdeaBody,
  ) {
    return this.ideas.create(actor, body);
  }

  @Patch(':id')
  @RequireAnyScope('social.create_content')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updatePlanIdeaBody)) body: UpdatePlanIdeaBody,
  ) {
    return this.ideas.update(actor, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  archive(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(planVersionBody)) body: PlanVersionBody,
  ) {
    return this.ideas.archive(actor, id, body);
  }

  @Post(':id/convert')
  @RequireAnyScope('social.create_content')
  convert(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(convertPlanIdeaBody)) body: ConvertPlanIdeaBody,
  ) {
    return this.ideas.convert(actor, id, body);
  }
}
