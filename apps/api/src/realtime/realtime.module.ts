import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { loadRealtimeConfig, REALTIME_CONFIG, type RealtimeConfig } from './realtime.config.js';
import { RealtimeGateway } from './realtime.gateway.js';
import { PresenceService } from './presence.service.js';
import { RealtimeService } from './realtime.service.js';
import { ResourceAuthorizers } from './resource-authorizers.js';

/**
 * Realtime (Socket.IO) for the API. Global: any feature module can inject `RealtimeService` to publish and
 * `ResourceAuthorizers` to make its resources subscribable. Overridable provider: `REALTIME_CONFIG` (tests).
 */
@Global()
@Module({
  imports: [AuthModule],
  providers: [
    { provide: REALTIME_CONFIG, useFactory: (): RealtimeConfig => loadRealtimeConfig() },
    RealtimeService,
    ResourceAuthorizers,
    PresenceService,
    RealtimeGateway,
  ],
  exports: [RealtimeService, ResourceAuthorizers, PresenceService],
})
export class RealtimeModule {}
