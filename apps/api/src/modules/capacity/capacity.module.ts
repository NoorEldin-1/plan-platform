import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalHooks, ApprovalsModule } from '../approvals/index.js';
import { ProjectsModule } from '../projects/index.js';
import { CapacityController } from './capacity.controller.js';
import { leaveRequestHook } from './capacity.leave.hook.js';
import { CapacityService } from './capacity.service.js';
import { WorkloadService } from './workload.service.js';

/** Capacity and workload (task 3.10). Requires `DatabaseModule` (global `DB`) and `AuthModule` (global guards). */
@Module({
  imports: [ProjectsModule, ApprovalsModule],
  controllers: [CapacityController],
  providers: [CapacityService, WorkloadService],
})
export class CapacityModule implements OnModuleInit {
  constructor(private readonly hooks: ApprovalHooks) {}

  /** Leave requests are decided by the approval engine; an organization needs one `leave_request` template. */
  onModuleInit(): void {
    this.hooks.register(leaveRequestHook());
  }
}
