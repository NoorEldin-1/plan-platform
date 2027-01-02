import { Global, Module } from '@nestjs/common';
import { InvitationsModule } from '../invitations/invitations.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { PushService } from './push.service.js';
import { UnsubscribeController } from './unsubscribe.controller.js';
import { UnsubscribeService } from './unsubscribe.service.js';

/**
 * Notification center API + the `notify()` service other modules call. Global so a feature module can inject
 * `NotificationsService` without importing this module.
 */
@Global()
@Module({
  imports: [InvitationsModule],
  controllers: [NotificationsController, UnsubscribeController],
  providers: [NotificationsService, PushService, UnsubscribeService],
  exports: [NotificationsService, PushService],
})
export class NotificationsModule {}
