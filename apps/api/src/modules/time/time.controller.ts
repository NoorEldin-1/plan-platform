import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  correctEntryBody,
  listEntriesQuery,
  manualEntryBody,
  startTimerBody,
  stopTimerBody,
  voidEntryBody,
  type CorrectEntryBody,
  type ListEntriesQuery,
  type ManualEntryBody,
  type StartTimerBody,
  type StopTimerBody,
  type VoidEntryBody,
} from './time.schemas.js';
import { TimeService } from './time.service.js';

/** Time tracking of the calling member. Everything is the caller's own; the service re-checks project scope. */
@Controller('time')
export class TimeController {
  constructor(private readonly time: TimeService) {}

  @Get('current')
  @RequireAnyScope('timesheet.log')
  current(@CurrentActor() actor: Actor) {
    return this.time.current(actor);
  }

  @Post('start')
  @RequireAnyScope('timesheet.log')
  start(@CurrentActor() actor: Actor, @Body(new ZodPipe(startTimerBody)) body: StartTimerBody) {
    return this.time.start(actor, body);
  }

  @Post('stop')
  @HttpCode(200)
  @RequireAnyScope('timesheet.log')
  stop(@CurrentActor() actor: Actor, @Body(new ZodPipe(stopTimerBody)) body: StopTimerBody) {
    return this.time.stop(actor, body);
  }

  @Get('entries')
  @RequireAnyScope('timesheet.log')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listEntriesQuery)) q: ListEntriesQuery) {
    return this.time.list(actor, q);
  }

  @Post('entries')
  @RequireAnyScope('timesheet.log')
  createManual(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(manualEntryBody)) body: ManualEntryBody,
  ) {
    return this.time.createManual(actor, body);
  }

  @Get('entries/:id')
  @RequireAnyScope('timesheet.log')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.time.get(actor, id);
  }

  @Patch('entries/:id')
  @RequireAnyScope('timesheet.log')
  correct(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(correctEntryBody)) body: CorrectEntryBody,
  ) {
    return this.time.correct(actor, id, body);
  }

  @Post('entries/:id/void')
  @HttpCode(200)
  @RequireAnyScope('timesheet.log')
  voidEntry(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(voidEntryBody)) body: VoidEntryBody,
  ) {
    return this.time.voidEntry(actor, id, body);
  }
}
