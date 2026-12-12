import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  convertIdeaBody,
  createIdeaBody,
  ideaListQuery,
  updateIdeaBody,
  type ConvertIdeaBody,
  type CreateIdeaBody,
  type IdeaListQuery,
  type UpdateIdeaBody,
} from './content.schemas.js';
import { IdeasService } from './ideas.service.js';
import { PostsService } from './posts.service.js';

/** Content ideas (task 3.2). */
@Controller('content/ideas')
export class IdeasController {
  constructor(
    private readonly ideas: IdeasService,
    private readonly posts: PostsService,
  ) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(ideaListQuery)) q: IdeaListQuery) {
    return this.ideas.list(actor, q);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createIdeaBody)) body: CreateIdeaBody) {
    return this.ideas.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.ideas.get(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('social.create_content')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateIdeaBody)) body: UpdateIdeaBody,
  ) {
    return this.ideas.update(actor, id, body);
  }

  /** Turns an open idea into a draft post (the idea becomes `converted`). */
  @Post(':id/convert')
  @RequireAnyScope('social.create_content')
  convert(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(convertIdeaBody)) body: ConvertIdeaBody,
  ) {
    return this.posts.convertIdea(actor, id, body);
  }
}
