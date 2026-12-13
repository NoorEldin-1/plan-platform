import { Module } from '@nestjs/common';
import { AutomationModule } from '../automation/index.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebhooksService } from './webhooks.service.js';

/** Incoming webhooks (`POST /webhooks/automation/:hookId`, `POST /webhooks/:provider`). See `webhookRawBody`. */
@Module({
  imports: [AutomationModule],
  controllers: [WebhooksController],
  providers: [WebhooksService],
})
export class WebhooksModule {}
