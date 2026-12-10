import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import {
  createRole,
  updateRole,
  type CreateRoleInput,
  type UpdateRoleInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RolesService } from './roles.service.js';

@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get('permissions')
  @RequireAnyScope('role.manage', 'role.grant')
  permissions() {
    return { items: this.roles.catalog() };
  }

  @Get('roles')
  @RequireAnyScope('role.manage', 'role.grant', 'member.invite', 'member.read')
  async list(@CurrentActor() actor: Actor) {
    return { items: await this.roles.list(actor) };
  }

  @Get('roles/:id')
  @RequireAnyScope('role.manage', 'role.grant', 'member.invite', 'member.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string) {
    return this.roles.get(actor, id);
  }

  @Post('roles')
  @RequirePermission('role.manage')
  create(@CurrentActor() actor: Actor, @Body(new ZodPipe(createRole)) body: CreateRoleInput) {
    return this.roles.create(actor, body);
  }

  @Patch('roles/:id')
  @RequirePermission('role.manage')
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateRole)) body: UpdateRoleInput,
  ) {
    return this.roles.update(actor, id, body);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermission('role.manage')
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.roles.remove(actor, id);
  }
}
