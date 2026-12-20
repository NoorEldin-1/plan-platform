import { Module } from '@nestjs/common';
import { ProcedureRolesController, ProcedureTemplatesController } from './procedures.controller.js';
import { RolesService } from './roles.service.js';
import { TemplatesService } from './templates.service.js';

/** Delivery procedure (v1.2): templates, project stages and gates, progress, the project profile. */
@Module({
  controllers: [ProcedureTemplatesController, ProcedureRolesController],
  providers: [TemplatesService, RolesService],
  exports: [TemplatesService, RolesService],
})
export class ProceduresModule {}
