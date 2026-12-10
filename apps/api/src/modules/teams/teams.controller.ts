import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  createTeam,
  listQuery,
  type ListQuery,
  updateTeam,
  uuid,
  type CreateTeamInput,
  type UpdateTeamInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { TeamsService } from './teams.service.js';

const teamListQuery = listQuery.extend({ departmentId: uuid.optional() });
type TeamListQuery = ListQuery & { departmentId?: string | undefined };

@Controller('teams')
export class TeamsController {
  constructor(private readonly teams: TeamsService) {}

  @Get()
  @RequireAnyScope('team.manage', 'member.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(teamListQuery)) query: TeamListQuery) {
    return this.teams.list(actor, query);
  }

  @Get(':id')
  @RequireAnyScope('team.manage', 'member.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.teams.get(actor, id);
  }

  @Post()
  @RequireAnyScope('team.manage')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createTeam)) body: CreateTeamInput) {
    return this.teams.create(actor, body);
  }

  @Patch(':id')
  @RequireAnyScope('team.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateTeam)) body: UpdateTeamInput,
  ) {
    return this.teams.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireAnyScope('team.manage')
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.teams.remove(actor, id);
  }
}
