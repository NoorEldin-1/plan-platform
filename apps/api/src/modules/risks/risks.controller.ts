import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createRiskBody,
  riskListQuery,
  updateRiskBody,
  type CreateRiskBody,
  type RiskListQuery,
  type UpdateRiskBody,
} from './risks.schemas.js';
import { RisksService } from './risks.service.js';

@Controller()
export class RisksController {
  constructor(private readonly risks: RisksService) {}

  @Get('projects/:projectId/risks')
  @RequireAnyScope('project.read')
  list(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Query(new ZodPipe(riskListQuery)) q: RiskListQuery,
  ) {
    return this.risks.list(actor, projectId, q);
  }

  @Post('projects/:projectId/risks')
  @RequireAnyScope('project.update')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createRiskBody)) body: CreateRiskBody,
  ) {
    return this.risks.create(actor, projectId, body);
  }

  @Get('risks/:id')
  @RequireAnyScope('project.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.risks.get(actor, id);
  }

  @Patch('risks/:id')
  @RequireAnyScope('project.update')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateRiskBody)) body: UpdateRiskBody,
  ) {
    return this.risks.update(actor, id, body);
  }
}
