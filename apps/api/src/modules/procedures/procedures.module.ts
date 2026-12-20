import { Module } from '@nestjs/common';
import { ProcedureRolesController, ProcedureTemplatesController } from './procedures.controller.js';
import { ProcedureInstantiator } from './instantiate.service.js';
import { RolesService } from './roles.service.js';
import { ProjectsModule } from '../projects/index.js';
import { TemplatesService } from './templates.service.js';

/** Delivery procedure (v1.2): templates, project stages and gates, progress, the project profile. */
@Module({
  imports: [ProjectsModule],
  controllers: [ProcedureTemplatesController, ProcedureRolesController],
  providers: [TemplatesService, RolesService, ProcedureInstantiator],
  exports: [TemplatesService, RolesService],
})
export class ProceduresModule {}
