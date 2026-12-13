import { Global, Module } from '@nestjs/common';
import { NON_MEMBER_ACCESS } from '../../auth/auth.guard.js';
import { SupportAccessResolver } from './support-access.access.js';
import { loadSupportAccessConfig, SUPPORT_ACCESS_CONFIG } from './support-access.config.js';
import { SupportAccessController } from './support-access.controller.js';
import { SupportAccessService } from './support-access.service.js';

/**
 * Support-access grants (task 4.8a). Global so `AuthGuard` can resolve an operator's grant through
 * `NON_MEMBER_ACCESS` without AuthModule importing this module.
 */
@Global()
@Module({
  controllers: [SupportAccessController],
  providers: [
    { provide: SUPPORT_ACCESS_CONFIG, useFactory: () => loadSupportAccessConfig() },
    SupportAccessService,
    SupportAccessResolver,
    { provide: NON_MEMBER_ACCESS, useExisting: SupportAccessResolver },
  ],
  exports: [NON_MEMBER_ACCESS, SupportAccessService],
})
export class SupportAccessModule {}
