import { Module } from '@nestjs/common';
import { DepartmentsController } from './departments/departments.controller.js';
import { DepartmentsService } from './departments/departments.service.js';
import { GrantsService } from './members/grants.service.js';
import { MemberLifecycleHooks } from './members/member-lifecycle.hooks.js';
import { MembersController } from './members/members.controller.js';
import { MembersService } from './members/members.service.js';
import { OrganizationsController } from './organizations/organizations.controller.js';
import { OrganizationsService } from './organizations/organizations.service.js';
import { RolesController } from './roles/roles.controller.js';
import { RolesService } from './roles/roles.service.js';
import { TeamsController } from './teams/teams.controller.js';
import { TeamsService } from './teams/teams.service.js';

/**
 * Organization & access API (task 1.9): organization profile and owner transfer,
 * departments, teams, members, roles and scoped grants. Requires `DatabaseModule`
 * (global `DB`) and `AuthModule` (global authentication + permissions guards).
 */
@Module({
  controllers: [
    OrganizationsController,
    DepartmentsController,
    TeamsController,
    MembersController,
    RolesController,
  ],
  providers: [
    OrganizationsService,
    DepartmentsService,
    TeamsService,
    MembersService,
    GrantsService,
    RolesService,
    MemberLifecycleHooks,
  ],
  exports: [MemberLifecycleHooks],
})
export class OrgAccessModule {}
