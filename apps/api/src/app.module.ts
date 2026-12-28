import { Module } from '@nestjs/common';
import { ClientIpModule } from './common/client-ip.js';
import { AuthModule } from './auth/auth.module.js';
import { SecurityModule } from './common/security/security.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { MetricsController } from './metrics.controller.js';
import { ActivityModule } from './modules/activity/index.js';
import { ApprovalsModule } from './modules/approvals/index.js';
import { AuditModule } from './modules/audit/index.js';
import { CommentsModule } from './modules/comments/index.js';
import { FilesModule } from './modules/files/index.js';
import { InvitationsModule } from './modules/invitations/index.js';
import { BlockersModule } from './modules/blockers/index.js';
import { DailyReportsModule } from './modules/daily-reports/index.js';
import { MyWorkModule } from './modules/my-work/index.js';
import { NotificationsModule } from './modules/notifications/index.js';
import { OrgAccessModule } from './modules/org-access.module.js';
import { ProjectsModule } from './modules/projects/index.js';
import { TasksModule } from './modules/tasks/index.js';
import { TaskTransitionsModule } from './modules/tasks/transitions/index.js';
import { DependenciesModule } from './modules/tasks/dependencies/index.js';
import { BudgetsModule } from './modules/budgets/index.js';
import { ChangeRequestsModule } from './modules/change-requests/index.js';
import { RisksModule } from './modules/risks/index.js';
import { SprintsModule } from './modules/sprints/index.js';
import { CapacityModule } from './modules/capacity/index.js';
import { DashboardsModule } from './modules/dashboards/index.js';
import { SavedViewsModule } from './modules/saved-views/index.js';
import { ProjectHealthModule } from './modules/project-health/index.js';
import { TaskBulkModule } from './modules/tasks/bulk/task-bulk.module.js';
import { TaskTemplatesModule } from './modules/task-templates/index.js';
import { SocialAccountsModule } from './modules/social-accounts/index.js';
import { GoalsModule } from './modules/goals/index.js';
import { KnowledgeModule } from './modules/knowledge/index.js';
import { GlobalSearchModule } from './modules/global-search/index.js';
import { ReportsModule } from './modules/reports/index.js';
import { TimeModule } from './modules/time/index.js';
import { TimesheetsModule } from './modules/timesheets/index.js';
import { BrandsModule } from './modules/brands/index.js';
import { CampaignsModule } from './modules/campaigns/index.js';
import { ContentModule } from './modules/content/index.js';
import { ContentPlanModule } from './modules/content-plan/index.js';
import { PortalModule } from './modules/portal/index.js';
import { ContentApprovalsModule } from './modules/content/approvals/index.js';
import { PublishingModule } from './modules/publishing/index.js';
import { AiGatewayModule } from './modules/ai-gateway/index.js';
import { AiModule } from './modules/ai/index.js';
import { AiAgentModule } from './modules/ai-agent/index.js';
import { TenantSettingsModule } from './modules/tenant-settings/index.js';
import { AgentToolsModule } from './modules/agent-tools/index.js';
import { McpServerModule } from './modules/mcp-server/index.js';
import { AutomationModule } from './modules/automation/index.js';
import { WebhooksModule } from './modules/webhooks/index.js';
import { ChatModule } from './modules/chat/index.js';
import { LegalHoldsModule } from './modules/legal-holds/index.js';
import { ProceduresModule } from './modules/procedures/index.js';
import { SupportAccessModule } from './modules/support-access/index.js';
import { RealtimeModule } from './realtime/index.js';
import { ReadinessModule } from './readiness/readiness.module.js';

@Module({
  imports: [
    DatabaseModule,
    ClientIpModule,
    ReadinessModule,
    AuthModule,
    // Right after AuthModule: its global guards need the authenticated caller (see SecurityModule).
    SecurityModule,
    OrgAccessModule,
    InvitationsModule,
    AuditModule,
    MyWorkModule,
    DailyReportsModule,
    BlockersModule,
    ApprovalsModule,
    RealtimeModule,
    NotificationsModule,
    ProjectsModule,
    FilesModule,
    TasksModule,
    TaskTransitionsModule,
    DependenciesModule,
    CommentsModule,
    ChatModule,
    ActivityModule,
    SprintsModule,
    RisksModule,
    BudgetsModule,
    ChangeRequestsModule,
    DashboardsModule,
    SavedViewsModule,
    TaskBulkModule,
    ProjectHealthModule,
    TaskTemplatesModule,
    SocialAccountsModule,
    GoalsModule,
    KnowledgeModule,
    GlobalSearchModule,
    TimeModule,
    TimesheetsModule,
    ReportsModule,
    CapacityModule,
    BrandsModule,
    CampaignsModule,
    ContentModule,
    ContentPlanModule,
    PortalModule,
    ContentApprovalsModule,
    PublishingModule,
    AiGatewayModule,
    AiModule,
    AiAgentModule,
    TenantSettingsModule,
    AgentToolsModule,
    McpServerModule,
    AutomationModule,
    WebhooksModule,
    SupportAccessModule,
    LegalHoldsModule,
    ProceduresModule,
  ],
  controllers: [HealthController, MetricsController],
})
export class AppModule {}
