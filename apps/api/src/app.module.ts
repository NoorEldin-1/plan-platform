import { Module } from '@nestjs/common';
import { ClientIpModule } from './common/client-ip.js';
import { AuthModule } from './auth/auth.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health.controller.js';
import { AuditModule } from './modules/audit/index.js';
import { InvitationsModule } from './modules/invitations/index.js';
import { OrgAccessModule } from './modules/org-access.module.js';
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
  ],
  controllers: [HealthController],
})
export class AppModule {}
