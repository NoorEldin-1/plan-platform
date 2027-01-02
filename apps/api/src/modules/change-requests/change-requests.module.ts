import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalHooks, ApprovalsModule, ApprovalsService } from '../approvals/index.js';
import { BudgetsModule, BudgetsService } from '../budgets/index.js';
import { ProjectCloseHooks, ProjectsModule } from '../projects/index.js';
import { ChangeRequestAppliers } from './change-requests.appliers.js';
import { ChangeRequestsController } from './change-requests.controller.js';
import { describeChangeRequests } from './change-requests.describe.js';
import { changeRequestHook } from './change-requests.hook.js';
import { CHANGE_REQUEST_RESOURCE } from './change-requests.constants.js';
import { ChangeRequestsService } from './change-requests.service.js';

/**
 * Change requests (task 2.6). Registers the approval hook for resource type `change_request`; an organization
 * needs one active approval template of that type (managed in the approvals UI) before requests can be submitted.
 */
@Module({
  imports: [ProjectsModule, ApprovalsModule, BudgetsModule],
  controllers: [ChangeRequestsController],
  providers: [ChangeRequestsService, ChangeRequestAppliers],
  exports: [ChangeRequestsService, ChangeRequestAppliers],
})
export class ChangeRequestsModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly budgets: BudgetsService,
    private readonly appliers: ChangeRequestAppliers,
    private readonly closeHooks: ProjectCloseHooks,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(changeRequestHook(this.budgets, this.appliers));
    this.hooks.registerDescriber(CHANGE_REQUEST_RESOURCE, describeChangeRequests);
    this.closeHooks.onClose(async (tx, actor, projectId, reason) => {
      const open = await tx.changeRequest.findMany({
        where: { organizationId: actor.organizationId, projectId, status: 'pending' },
        select: { id: true },
      });
      await this.approvals.cancelAllInTx(
        tx,
        actor,
        CHANGE_REQUEST_RESOURCE,
        open.map((c) => c.id),
        reason,
      );
    });
  }
}
