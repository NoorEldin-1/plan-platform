import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createGrant,
  memberAction,
  memberListQuery,
  updateMember,
  type CreateGrantInput,
  type MemberActionInput,
  type MemberListQuery,
  type UpdateMemberInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { GrantsService } from './grants.service.js';
import { MembersService } from './members.service.js';

@Controller()
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly grants: GrantsService,
  ) {}

  @Get('members')
  @RequireAnyScope('member.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(memberListQuery)) query: MemberListQuery) {
    return this.members.list(actor, query);
  }

  @Get('members/:id')
  @RequireAnyScope('member.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.members.get(actor, id);
  }

  @Patch('members/:id')
  @RequireAnyScope('member.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateMember)) body: UpdateMemberInput,
  ) {
    return this.members.update(actor, id, body);
  }

  @Post('members/:id/suspend')
  @HttpCode(200)
  @RequireAnyScope('member.suspend')
  suspend(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(memberAction)) body: MemberActionInput,
  ) {
    return this.members.suspend(actor, id, body);
  }

  @Post('members/:id/reactivate')
  @HttpCode(200)
  @RequireAnyScope('member.suspend')
  reactivate(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(memberAction)) body: MemberActionInput,
  ) {
    return this.members.reactivate(actor, id, body);
  }

  @Delete('members/:id')
  @HttpCode(204)
  @RequireAnyScope('member.suspend')
  remove(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(memberAction)) body: MemberActionInput,
  ): Promise<void> {
    return this.members.remove(actor, id, body);
  }

  @Get('memberships/:id/grants')
  @RequireAnyScope('member.read')
  listGrants(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.grants.list(actor, id);
  }

  @Post('memberships/:id/grants')
  @RequireAnyScope('role.grant', 'client.manage_access')
  createGrant(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(createGrant)) body: CreateGrantInput,
  ) {
    return this.grants.create(actor, id, body);
  }

  @Delete('memberships/:id/grants/:grantId')
  @HttpCode(204)
  @RequireAnyScope('role.grant', 'client.manage_access')
  revokeGrant(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Param('grantId', UuidPipe) grantId: string,
  ): Promise<void> {
    return this.grants.revoke(actor, id, grantId);
  }
}
