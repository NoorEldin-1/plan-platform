import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  checkInBody,
  createKeyResultBody,
  createObjectiveBody,
  objectiveListQuery,
  updateKeyResultBody,
  updateObjectiveBody,
  type CheckInBody,
  type CreateKeyResultBody,
  type CreateObjectiveBody,
  type ObjectiveListQuery,
  type UpdateKeyResultBody,
  type UpdateObjectiveBody,
} from './goals.schemas.js';
import { GoalsService } from './goals.service.js';

/** Goals / OKRs (task 3.13). The guards are the coarse gate; the service checks the objective's own scope. */
@Controller('goals')
export class GoalsController {
  constructor(private readonly goals: GoalsService) {}

  @Get('objectives')
  @RequireAnyScope('goal.read')
  list(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(objectiveListQuery)) q: ObjectiveListQuery,
  ) {
    return this.goals.list(actor, q);
  }

  @Post('objectives')
  @RequireAnyScope('goal.manage')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createObjectiveBody)) body: CreateObjectiveBody,
  ) {
    return this.goals.create(actor, body);
  }

  @Get('objectives/:id')
  @RequireAnyScope('goal.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.goals.get(actor, id);
  }

  @Patch('objectives/:id')
  @RequireAnyScope('goal.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateObjectiveBody)) body: UpdateObjectiveBody,
  ) {
    return this.goals.update(actor, id, body);
  }

  @Post('objectives/:id/key-results')
  @RequireAnyScope('goal.manage')
  addKeyResult(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createKeyResultBody)) body: CreateKeyResultBody,
  ) {
    return this.goals.addKeyResult(actor, id, body);
  }

  @Patch('key-results/:id')
  @RequireAnyScope('goal.manage')
  updateKeyResult(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateKeyResultBody)) body: UpdateKeyResultBody,
  ) {
    return this.goals.updateKeyResult(actor, id, body);
  }

  @Post('key-results/:id/check-ins')
  @RequireAnyScope('goal.read', 'goal.manage')
  checkIn(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(checkInBody)) body: CheckInBody,
  ) {
    return this.goals.checkIn(actor, id, body);
  }

  @Get('key-results/:id/check-ins')
  @RequireAnyScope('goal.read')
  listCheckIns(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.goals.listCheckIns(actor, id);
  }
}
