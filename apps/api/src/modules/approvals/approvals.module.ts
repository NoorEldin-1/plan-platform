import { Module } from '@nestjs/common';
import { APPROVAL_CLOCK, systemClock } from './approvals.clock.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalDelegationsService } from './approvals.delegations.service.js';
import { ApprovalHooks } from './approvals.hooks.js';
import { ApprovalNotifier } from './approvals.notifier.js';
import { ApprovalsService } from './approvals.service.js';
import { ApprovalTemplatesService } from './approvals.templates.service.js';

/**
 * Approval engine API (task 2.9). Requires `DatabaseModule` (global `DB`) and `AuthModule`.
 *
 * Other modules import it to submit requests and to register their resource-transition hook:
 *
 * ```ts
 * @Module({ imports: [ApprovalsModule] })
 * class TasksModule implements OnModuleInit {
 *   constructor(private readonly hooks: ApprovalHooks) {}
 *   onModuleInit() { this.hooks.register(taskApprovalHook); }
 * }
 * ```
 */
@Module({
  controllers: [ApprovalsController],
  providers: [
    ApprovalHooks,
    ApprovalNotifier,
    ApprovalsService,
    ApprovalTemplatesService,
    ApprovalDelegationsService,
    { provide: APPROVAL_CLOCK, useValue: systemClock },
  ],
  exports: [ApprovalHooks, ApprovalsService, ApprovalTemplatesService, ApprovalDelegationsService],
})
export class ApprovalsModule {}
