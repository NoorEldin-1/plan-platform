import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  listHoldsQuery,
  placeHoldBody,
  releaseHoldBody,
  type ListHoldsQuery,
  type PlaceHoldBody,
  type ReleaseHoldBody,
} from './legal-holds.schemas.js';
import { LegalHoldsService } from './legal-holds.service.js';

/** `/legal-holds`: holds that block deletion and retention purge of a project's or a user's data. */
@Controller('legal-holds')
export class LegalHoldsController {
  constructor(private readonly holds: LegalHoldsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('legal_hold.manage')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listHoldsQuery)) q: ListHoldsQuery) {
    return this.holds.list(actor, q);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('legal_hold.manage')
  place(@CurrentActor() actor: Actor, @Body(new ZodPipe(placeHoldBody)) body: PlaceHoldBody) {
    return this.holds.place(actor, body);
  }

  @Post(':id/release')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermission('legal_hold.manage')
  release(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(releaseHoldBody)) body: ReleaseHoldBody,
  ) {
    return this.holds.release(actor, id, body);
  }
}
