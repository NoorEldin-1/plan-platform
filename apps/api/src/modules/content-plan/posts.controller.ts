import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createPlanPostBody,
  planPostQuery,
  planVersionBody,
  updatePlanPostBody,
  type CreatePlanPostBody,
  type PlanPostQuery,
  type PlanVersionBody,
  type UpdatePlanPostBody,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { PlanPostsService } from './posts.service.js';

@Controller('content-plan/posts')
export class PlanPostsController {
  constructor(private readonly posts: PlanPostsService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(planPostQuery)) query: PlanPostQuery) {
    return this.posts.list(actor, query);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createPlanPostBody)) body: CreatePlanPostBody,
  ) {
    return this.posts.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.posts.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('social.create_content')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updatePlanPostBody)) body: UpdatePlanPostBody,
  ) {
    return this.posts.update(actor, id, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  archive(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(planVersionBody)) body: PlanVersionBody,
  ) {
    return this.posts.archive(actor, id, body);
  }

  @Post(':id/restore')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  restore(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(planVersionBody)) body: PlanVersionBody,
  ) {
    return this.posts.restore(actor, id, body);
  }
}
