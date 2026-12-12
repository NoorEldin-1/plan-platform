import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createPostBody,
  postListQuery,
  postTransitionBody,
  submitPostBody,
  updatePostBody,
  type CreatePostBody,
  type PostListQuery,
  type PostTransitionBody,
  type SubmitPostBody,
  type UpdatePostBody,
} from './content.schemas.js';
import { PostsService } from './posts.service.js';

/** Posts, variants and frozen versions (task 3.2). The service re-checks permission and brand visibility. */
@Controller('content/posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @Get()
  @RequireAnyScope('social.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(postListQuery)) q: PostListQuery) {
    return this.posts.list(actor, q);
  }

  @Post()
  @RequireAnyScope('social.create_content')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createPostBody)) body: CreatePostBody) {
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
    @Body(new ZodPipe(updatePostBody)) body: UpdatePostBody,
  ) {
    return this.posts.update(actor, id, body);
  }

  @Post(':id/validate')
  @HttpCode(200)
  @RequireAnyScope('social.read')
  validate(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.posts.validate(actor, id);
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequireAnyScope('social.create_content')
  submit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(submitPostBody)) body: SubmitPostBody,
  ) {
    return this.posts.submit(actor, id, body);
  }

  @Post(':id/transitions')
  @HttpCode(200)
  @RequireAnyScope('social.create_content', 'social.schedule')
  transition(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(postTransitionBody)) body: PostTransitionBody,
  ) {
    return this.posts.transition(actor, id, body);
  }

  @Get(':id/versions')
  @RequireAnyScope('social.read')
  versions(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.posts.listVersions(actor, id);
  }

  @Get(':id/versions/:versionId')
  @RequireAnyScope('social.read')
  version(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('versionId', UuidPipe) versionId: string,
  ) {
    return this.posts.getVersion(actor, id, versionId);
  }
}
