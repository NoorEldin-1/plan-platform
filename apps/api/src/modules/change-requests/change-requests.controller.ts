import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import {
  createChangeRequestBody,
  submitChangeRequestBody,
  updateChangeRequestBody,
  withdrawChangeRequestBody,
  type CreateChangeRequestBody,
  type SubmitChangeRequestBody,
  type UpdateChangeRequestBody,
  type WithdrawChangeRequestBody,
} from './change-requests.schemas.js';
import { ChangeRequestsService } from './change-requests.service.js';

/** The decision itself is made in the approval engine (`POST /approvals/requests/:id/decisions`). */
@Controller()
export class ChangeRequestsController {
  constructor(private readonly changes: ChangeRequestsService) {}

  @Get('projects/:projectId/change-requests')
  @RequireAnyScope('project.read')
  list(@CurrentActor() actor: Actor, @Param('projectId', UuidPipe) projectId: string) {
    return this.changes.list(actor, projectId);
  }

  @Post('projects/:projectId/change-requests')
  @RequireAnyScope('project.manage_budget')
  create(
    @CurrentActor() actor: Actor,
    @Param('projectId', UuidPipe) projectId: string,
    @Body(new ZodPipe(createChangeRequestBody)) body: CreateChangeRequestBody,
  ) {
    return this.changes.create(actor, projectId, body);
  }

  @Get('change-requests/:id')
  @RequireAnyScope('project.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.changes.get(actor, id);
  }

  @Patch('change-requests/:id')
  @RequireAnyScope('project.manage_budget')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateChangeRequestBody)) body: UpdateChangeRequestBody,
  ) {
    return this.changes.update(actor, id, body);
  }

  @Post('change-requests/:id/submit')
  @HttpCode(200)
  @RequireAnyScope('project.manage_budget')
  submit(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(submitChangeRequestBody)) body: SubmitChangeRequestBody,
  ) {
    return this.changes.submit(actor, id, body);
  }

  @Post('change-requests/:id/withdraw')
  @HttpCode(200)
  @RequireAnyScope('project.manage_budget')
  withdraw(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(withdrawChangeRequestBody)) body: WithdrawChangeRequestBody,
  ) {
    return this.changes.withdraw(actor, id, body);
  }
}
