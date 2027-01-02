import { Module, type OnModuleInit } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ApprovalHooks, ApprovalsModule } from '../approvals/index.js';
import { ChangeRequestsModule } from '../change-requests/index.js';
import { ProjectCloseHooks, ProjectsModule } from '../projects/index.js';
import { GATE_RESOURCE } from './engine.js';
import { ExtraStagesService } from './extra-stages.service.js';
import { createProcedureGateHook, describeProcedureGates } from './gates.hook.js';
import { ProcedureInstantiator } from './instantiate.service.js';
import { ProcedureRolesController, ProcedureTemplatesController } from './procedures.controller.js';
import { ProjectProcedureController } from './project-procedure.controller.js';
import { PROFILE_SECRETS, loadProfileSecrets } from './profile.config.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';
import { ProgressService } from './progress.service.js';
import { RecommendService } from './recommend.service.js';
import { RolesService } from './roles.service.js';
import { StagesService } from './stages.service.js';
import { StarterService } from './starter.service.js';
import { TailoringService } from './tailoring.service.js';
import { TemplatesService } from './templates.service.js';

/** Delivery procedure (v1.2): templates, project stages and gates, progress, the project profile. */
@Module({
  imports: [ProjectsModule, ApprovalsModule, AiGatewayModule, ChangeRequestsModule],
  controllers: [
    ProcedureTemplatesController,
    ProcedureRolesController,
    ProjectProcedureController,
    ProfileController,
  ],
  providers: [
    TemplatesService,
    RolesService,
    ProcedureInstantiator,
    StagesService,
    StarterService,
    ExtraStagesService,
    ProgressService,
    RecommendService,
    TailoringService,
    ProfileService,
    // Read at boot: production without PROFILE_SECRET_KEYS (or with a malformed keyring) refuses to start.
    { provide: PROFILE_SECRETS, useFactory: () => loadProfileSecrets() },
  ],
  exports: [TemplatesService, RolesService, ProgressService],
})
export class ProceduresModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly stages: StagesService,
    private readonly closeHooks: ProjectCloseHooks,
  ) {}

  onModuleInit(): void {
    this.hooks.register(
      createProcedureGateHook((tx, actor, ctx) => this.stages.submitReadyGates(tx, actor, ctx)),
    );
    this.closeHooks.onClose((tx, actor, projectId, reason) =>
      this.stages.closeGates(tx, actor, projectId, reason),
    );
    this.closeHooks.onRestore((tx, actor, projectId) =>
      this.stages.resubmitGates(tx, actor, projectId),
    );
    this.hooks.registerDescriber(GATE_RESOURCE, describeProcedureGates);
    // Only the stage engine opens gate requests (it names the approvers): the public approvals API refuses them.
    this.hooks.reserveForOwner(GATE_RESOURCE);
  }
}
