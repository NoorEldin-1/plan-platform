import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalHooks, ApprovalsModule, ApprovalsService } from '../../approvals/index.js';
import { ProjectCloseHooks, ProjectsModule } from '../../projects/index.js';
import { TaskIntegrationsModule } from '../integrations/task-integrations.module.js';
import { TasksModule } from '../tasks.module.js';
import { TaskEditHooks } from '../task-edit-hooks.js';
import { FileLifecycleHooks, FilesModule } from '../../files/index.js';
import { TaskAttachmentHook } from './task-attachment.hook.js';
import { TaskRevisionHook } from './task-revision.hook.js';
import { TaskApprovalHook } from './task-approval.hook.js';
import { TaskTransitionsService } from './task-transitions.service.js';
import { TransitionGuards } from './transition-guards.js';
import { TransitionNotifier } from './transition-notifier.js';
import { TaskTransitionsController } from './transitions.controller.js';

/**
 * Task state machine (task 2.3): `POST /tasks/:id/transitions`, `POST /tasks/:id/submit`,
 * `GET /tasks/:id/workflow`, the approval hook for resource type `task`, and the registrations that make a task
 * a comment / file / realtime resource (see `TaskIntegrationsModule`).
 *
 * Needs the global `DatabaseModule`, `AuthModule`, `NotificationsModule` and `RealtimeModule`.
 * Exports `TaskTransitionsService` (board moves in 2.5 call `transition`) and `TransitionGuards` (extra rules).
 */
@Module({
  imports: [ProjectsModule, TasksModule, ApprovalsModule, TaskIntegrationsModule, FilesModule],
  controllers: [TaskTransitionsController],
  providers: [
    TaskTransitionsService,
    TransitionGuards,
    TransitionNotifier,
    TaskApprovalHook,
    TaskRevisionHook,
    TaskAttachmentHook,
  ],
  exports: [TaskTransitionsService, TransitionGuards],
})
export class TaskTransitionsModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly hook: TaskApprovalHook,
    private readonly editHooks: TaskEditHooks,
    private readonly revisionHook: TaskRevisionHook,
    private readonly fileHooks: FileLifecycleHooks,
    private readonly attachmentHook: TaskAttachmentHook,
    private readonly closeHooks: ProjectCloseHooks,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.hooks.register(this.hook);
    this.editHooks.register(this.revisionHook);
    this.fileHooks.register(this.attachmentHook);
    this.closeHooks.onClose(async (tx, actor, projectId, reason) => {
      const tasks = await tx.task.findMany({
        where: { organizationId: actor.organizationId, projectId, status: 'pending_approval' },
        select: { id: true },
      });
      await this.approvals.cancelAllInTx(
        tx,
        actor,
        this.hook.resourceType,
        tasks.map((t) => t.id),
        reason,
      );
    });
  }
}
