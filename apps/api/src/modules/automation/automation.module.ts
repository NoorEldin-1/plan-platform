import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ApprovalsModule } from '../approvals/index.js';
import { ProjectsModule } from '../projects/index.js';
import { ReportsModule } from '../reports/index.js';
import { TasksModule } from '../tasks/index.js';
import { TaskTransitionsModule } from '../tasks/transitions/index.js';
import { AutomationRegistry } from './actions/registry.js';
import {
  AUTOMATION_FEATURE,
  AUTOMATION_SECRETS,
  loadAutomationSecrets,
  type AutomationFeature,
} from './automation.config.js';
import { FeatureFlagsService } from '../tenant-settings/index.js';
import { AutomationController } from './automation.controller.js';
import { AutomationService } from './automation.service.js';
import { DescribeWorkflowService } from './describe-workflow.service.js';
import { AutomationExecutor } from './engine/executor.js';
import { AutomationRunner } from './engine/runner.js';
import { OUTBOUND_CONFIG, loadOutboundConfig } from './outbound/http-client.js';
import { MembershipService } from '../../auth/membership.service.js';

/**
 * Workflow automation (task 4.1): definitions, versions, runs, the action registry, the run executor and its runner.
 * Requires `DatabaseModule` (global `DB`), `AuthModule` (global guards) and the global `NotificationsModule`.
 */
@Module({
  imports: [
    TasksModule,
    TaskTransitionsModule,
    ApprovalsModule,
    ReportsModule,
    ProjectsModule,
    AiGatewayModule,
  ],
  controllers: [AutomationController],
  providers: [
    {
      provide: AUTOMATION_FEATURE,
      inject: [FeatureFlagsService],
      useFactory: (flags: FeatureFlagsService): AutomationFeature => ({
        isEnabled: (organizationId) => flags.isEnabled(organizationId, 'automation'),
      }),
    },
    { provide: AUTOMATION_SECRETS, useFactory: () => loadAutomationSecrets() },
    { provide: OUTBOUND_CONFIG, useFactory: () => loadOutboundConfig() },
    MembershipService,
    AutomationRegistry,
    AutomationService,
    DescribeWorkflowService,
    AutomationExecutor,
    AutomationRunner,
  ],
  exports: [
    AUTOMATION_FEATURE,
    AUTOMATION_SECRETS,
    AutomationRegistry,
    AutomationExecutor,
    AutomationRunner,
  ],
})
export class AutomationModule {}
