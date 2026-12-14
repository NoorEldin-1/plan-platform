import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  archiveCompetitorBody,
  createCompetitorBody,
  listCompetitorsQuery,
  type ArchiveCompetitorBody,
  type CreateCompetitorBody,
  type ListCompetitorsQuery,
} from './competitors.schemas.js';
import { CompetitorsService } from './competitors.service.js';

/** `/studio/competitors`: public accounts a brand follows, read by the worker through official provider APIs. */
@Controller('studio/competitors')
export class CompetitorsController {
  constructor(private readonly competitors: CompetitorsService) {}

  @Get('providers')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  providers(@CurrentActor() actor: Actor) {
    return this.competitors.providers(actor);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  list(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(listCompetitorsQuery)) q: ListCompetitorsQuery,
  ) {
    return this.competitors.list(actor, q);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.competitors.get(actor, id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.manage_brand')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createCompetitorBody)) body: CreateCompetitorBody,
  ) {
    return this.competitors.create(actor, body);
  }

  @Post(':id/archive')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequireAnyScope('social.manage_brand')
  archive(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(archiveCompetitorBody)) body: ArchiveCompetitorBody,
  ) {
    return this.competitors.archive(actor, id, body);
  }
}
