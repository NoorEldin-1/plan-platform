import { Module, type OnModuleInit } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ApprovalHooks, ApprovalsModule } from '../approvals/index.js';
import { ChangeRequestsModule } from '../change-requests/index.js';
import { ProjectsModule } from '../projects/index.js';
import { GATE_RESOURCE } from './engine.js';
import { procedureGateHook } from './gates.hook.js';
import { ProcedureInstantiator } from './instantiate.service.js';
import { ProcedureRolesController, ProcedureTemplatesController } from './procedures.controller.js';
import { ProjectProcedureController } from './project-procedure.controller.js';
import { ProgressService } from './progress.service.js';
import { RecommendService } from './recommend.service.js';
import { RolesService } from './roles.service.js';
import { StagesService } from './stages.service.js';
import { TailoringService } from './tailoring.service.js';
import { TemplatesService } from './templates.service.js';

/** Delivery procedure (v1.2): templates, project stages and gates, progress, the project profile. */
@Module({
  imports: [ProjectsModule, ApprovalsModule, AiGatewayModule, ChangeRequestsModule],
  controllers: [ProcedureTemplatesController, ProcedureRolesController, ProjectProcedureController],
  providers: [
    TemplatesService,
    RolesService,
    ProcedureInstantiator,
    StagesService,
    ProgressService,
    RecommendService,
    TailoringService,
  ],
  exports: [TemplatesService, RolesService, ProgressService],
})
export class ProceduresModule implements OnModuleInit {
  constructor(private readonly hooks: ApprovalHooks) {}

  onModuleInit(): void {
    this.hooks.register(procedureGateHook);
    // Only the stage engine opens gate requests (it names the approvers): the public approvals API refuses them.
    this.hooks.reserveForOwner(GATE_RESOURCE);
  }
}
