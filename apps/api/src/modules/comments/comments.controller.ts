import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  commentListQuery,
  createComment,
  mentionCandidatesQuery,
  updateComment,
  type CommentListQuery,
  type CreateCommentInput,
  type MentionCandidatesQuery,
  type UpdateCommentInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { CommentsService } from './comments.service.js';

/**
 * `/comments`. The guard is the coarse gate (`project.read` somewhere, deny by default); the service then checks
 * the caller against the exact resource the comment is attached to. Missing, foreign and invisible are all 404.
 */
@Controller('comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get()
  @RequireAnyScope('project.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(commentListQuery)) q: CommentListQuery) {
    return this.comments.list(actor, q);
  }

  @Get('mention-candidates')
  @RequireAnyScope('project.read')
  candidates(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(mentionCandidatesQuery)) q: MentionCandidatesQuery,
  ) {
    return this.comments.mentionCandidates(actor, q);
  }

  @Post()
  @RequireAnyScope('project.read')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createComment)) body: CreateCommentInput) {
    return this.comments.create(actor, body);
  }

  @Get(':id')
  @RequireAnyScope('project.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.comments.get(actor, id);
  }

  @Get(':id/history')
  @RequireAnyScope('project.read')
  history(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.comments.history(actor, id);
  }

  @Patch(':id')
  @RequireAnyScope('project.read')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateComment)) body: UpdateCommentInput,
  ) {
    return this.comments.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAnyScope('project.read')
  async remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    await this.comments.remove(actor, id);
  }
}
