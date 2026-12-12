import { Module } from '@nestjs/common';
import { ClientIpModule } from './common/client-ip.js';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { ActivityModule } from './modules/activity/index.js';
import { ApprovalsModule } from './modules/approvals/index.js';
import { AuditModule } from './modules/audit/index.js';
import { CommentsModule } from './modules/comments/index.js';
import { FilesModule } from './modules/files/index.js';
import { InvitationsModule } from './modules/invitations/index.js';
import { NotificationsModule } from './modules/notifications/index.js';
import { OrgAccessModule } from './modules/org-access.module.js';
import { ProjectsModule } from './modules/projects/index.js';
import { TasksModule } from './modules/tasks/index.js';
import { RealtimeModule } from './realtime/index.js';
import { ReadinessModule } from './readiness/readiness.module.js';

@Module({
  imports: [
    DatabaseModule,
    ClientIpModule,
    ReadinessModule,
    AuthModule,
    OrgAccessModule,
    InvitationsModule,
    AuditModule,
    ApprovalsModule,
    RealtimeModule,
    NotificationsModule,
    ProjectsModule,
    FilesModule,
    TasksModule,
    CommentsModule,
    ActivityModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
