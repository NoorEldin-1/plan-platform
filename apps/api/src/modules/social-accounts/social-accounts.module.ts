import { Module } from '@nestjs/common';
import { BrandsModule } from '../brands/index.js';
import { SOCIAL_RUNTIME, loadSocialRuntime } from './social-accounts.config.js';
import { CompetitorsController } from './competitors.controller.js';
import { CompetitorsService } from './competitors.service.js';
import { SocialAccountsController } from './social-accounts.controller.js';
import { SocialInboxController } from './social-inbox.controller.js';
import { SocialInboxService } from './social-inbox.service.js';
import { SocialAccountsService } from './social-accounts.service.js';
import { SocialPublishService } from './social-publish.service.js';

/**
 * Social accounts and the connector runtime (task 3.4). Requires `DatabaseModule` (global `DB`) and `AuthModule`
 * (global guards). Exports the services the publishing jobs build on.
 */
@Module({
  imports: [BrandsModule],
  controllers: [SocialAccountsController, SocialInboxController, CompetitorsController],
  providers: [
    { provide: SOCIAL_RUNTIME, useFactory: () => loadSocialRuntime() },
    SocialAccountsService,
    SocialPublishService,
    SocialInboxService,
    CompetitorsService,
  ],
  exports: [SocialAccountsService, SocialPublishService, SocialInboxService, CompetitorsService],
})
export class SocialAccountsModule {}
