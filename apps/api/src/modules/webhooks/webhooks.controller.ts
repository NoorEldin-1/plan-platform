import {
  Controller,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { Public } from '../../auth/decorators.js';
import {
  CHAIN_HEADER,
  DELIVERY_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
} from '../automation/hmac.js';
import { FeatureCheckedInHandler } from '../tenant-settings/index.js';
import { WebhookThrottleGuard } from './webhook-throttle.js';
import {
  WEBHOOK_ERROR,
  WebhookIntakeCappedException,
  WebhooksService,
} from './webhooks.service.js';

/**
 * Incoming webhooks. No user session: each provider authenticates the sender itself (the automation provider by a
 * per-hook HMAC signature). Bodies arrive as raw bytes (see `webhookRawBody`) and are parsed only after verification.
 */
@Controller('webhooks')
@Public()
@SkipPermissionCheck()
@UseGuards(WebhookThrottleGuard)
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post('automation/:hookId')
  @FeatureCheckedInHandler('automation')
  @HttpCode(202)
  async automation(
    @Param('hookId') hookId: string,
    @Req() req: { body?: unknown },
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void },
    @Headers('content-type') contentType: string | undefined,
    @Headers(TIMESTAMP_HEADER) timestamp: string | undefined,
    @Headers(SIGNATURE_HEADER) signature: string | undefined,
    @Headers(DELIVERY_HEADER) deliveryId: string | undefined,
    @Headers(CHAIN_HEADER) chain: string | undefined,
  ) {
    try {
      return await this.webhooks.receiveAutomation({
        hookId,
        body: req.body,
        contentType,
        timestamp,
        signature,
        deliveryId,
        chain,
      });
    } catch (e) {
      if (e instanceof WebhookIntakeCappedException)
        res.setHeader('Retry-After', String(e.retryAfterSeconds));
      throw e;
    }
  }

  /** Provider webhooks (social platforms, ...) register here when they are activated; none is active yet. */
  @Post(':provider')
  @HttpCode(202)
  provider(@Param('provider') _provider: string): never {
    throw new NotFoundException({
      code: WEBHOOK_ERROR.PROVIDER_UNKNOWN,
      message: 'No webhook provider is configured under this name',
    });
  }
}
