import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireTaskScope } from '../tasks/index.js';
import {
  blockersQuery,
  flagBlockerBody,
  type BlockerDto,
  type BlockersPage,
  type BlockersQuery,
  type FlagBlockerBody,
} from './blockers.schemas.js';
import { BlockersService } from './blockers.service.js';

/** Flag a blocker on a task, and the open blockers an employee or a manager should look at. */
@Controller()
export class BlockersController {
  constructor(private readonly blockers: BlockersService) {}

  /** Same gate as the task's own `block` move; the service evaluates the exact permission on the task. */
  @Post('tasks/:id/blockers')
  @HttpCode(200)
  @RequireTaskScope('task.transition')
  flag(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(flagBlockerBody)) body: FlagBlockerBody,
  ): Promise<BlockerDto> {
    return this.blockers.flag(actor, id, body);
  }

  @Get('blockers')
  @RequireTaskScope('task.read')
  list(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(blockersQuery)) query: BlockersQuery,
  ): Promise<BlockersPage> {
    return this.blockers.list(actor, query);
  }
}
