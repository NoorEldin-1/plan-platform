import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalHooks, ApprovalsModule } from '../approvals/index.js';
import { ProjectsModule } from '../projects/index.js';
import { TimesheetApprovalHook } from './timesheets.approval.hook.js';
import { TimesheetNotifier } from './timesheets.notify.js';
import { TimesheetsController } from './timesheets.controller.js';
import { TimesheetsService } from './timesheets.service.js';

/** Timesheets (task 3.9): periods, submit -> approval engine, correction, export. Needs `DatabaseModule` and `AuthModule`. */
@Module({
  imports: [ProjectsModule, ApprovalsModule],
  controllers: [TimesheetsController],
  providers: [TimesheetsService, TimesheetApprovalHook, TimesheetNotifier],
  exports: [TimesheetsService],
})
export class TimesheetsModule implements OnModuleInit {
  constructor(
    private readonly hooks: ApprovalHooks,
    private readonly hook: TimesheetApprovalHook,
  ) {}

  onModuleInit(): void {
    this.hooks.register(this.hook);
  }
}
