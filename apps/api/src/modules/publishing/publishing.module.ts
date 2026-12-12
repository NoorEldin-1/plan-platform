import { Module, type OnModuleInit } from '@nestjs/common';
import { BrandsModule } from '../brands/index.js';
import { ContentHooks, ContentModule } from '../content/index.js';
import { SocialAccountsModule } from '../social-accounts/index.js';
import { PublishingController } from './publishing.controller.js';
import { PublishingService } from './publishing.service.js';

/**
 * Scheduling and publishing jobs (task 3.6). The worker runs the jobs; this module schedules, cancels, reschedules,
 * retries and resolves them, and invalidates pending schedules when the content changes.
 */
@Module({
  imports: [BrandsModule, ContentModule, SocialAccountsModule],
  controllers: [PublishingController],
  providers: [PublishingService],
  exports: [PublishingService],
})
export class PublishingModule implements OnModuleInit {
  constructor(
    private readonly hooks: ContentHooks,
    private readonly publishing: PublishingService,
  ) {}

  onModuleInit(): void {
    this.hooks.register({
      // a material edit (or a reopen) requires fresh approval: the pending schedules of the old revision are void
      onMaterialEdit: (tx, actor, edit) =>
        this.publishing.invalidateForPost(tx, actor, edit.postId, 'material_edit'),
      onStatusChange: async (tx, actor, change) => {
        if (change.to === 'cancelled' && !('system' in actor)) {
          await this.publishing.invalidateForPost(tx, actor, change.postId, 'post_cancelled');
        }
      },
    });
  }
}
