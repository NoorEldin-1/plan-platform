import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import {
  createDepartment,
  listQuery,
  updateDepartment,
  type CreateDepartmentInput,
  type ListQuery,
  type UpdateDepartmentInput,
} from '@plan/validation';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { DepartmentsService, type DepartmentDto } from './departments.service.js';
import type { ResourceResolver } from '@plan/permissions/nest';

/** The department in the URL is the resource; existence/ownership is then checked by the service (404 for foreign ids). */
const departmentFromPath: ResourceResolver<{ params: { id?: string } }> = ({
  principal,
  request,
}) => ({
  organizationId: principal.organizationId,
  scopes: request.params.id ? [{ type: 'department', id: request.params.id }] : [],
});

@Controller('departments')
export class DepartmentsController {
  constructor(private readonly departments: DepartmentsService) {}

  @Get()
  @RequireAnyScope('department.manage', 'member.read')
  list(@CurrentActor() actor: Actor, @Query(new ZodPipe(listQuery)) query: ListQuery) {
    return this.departments.list(actor, query);
  }

  @Get(':id')
  @RequireAnyScope('department.manage', 'member.read')
  get(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<DepartmentDto> {
    return this.departments.get(actor, id);
  }

  @Post()
  @RequireAnyScope('department.manage')
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createDepartment)) body: CreateDepartmentInput,
  ) {
    return this.departments.create(actor, body);
  }

  @Patch(':id')
  @RequirePermission('department.manage', departmentFromPath as ResourceResolver)
  update(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(updateDepartment)) body: UpdateDepartmentInput,
  ) {
    return this.departments.update(actor, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('department.manage', departmentFromPath as ResourceResolver)
  remove(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<void> {
    return this.departments.remove(actor, id);
  }
}
