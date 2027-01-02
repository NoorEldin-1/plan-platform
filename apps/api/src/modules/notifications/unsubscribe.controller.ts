import {
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { Public } from '../../auth/decorators.js';
import { InviteThrottleGuard } from '../invitations/invite-throttle.js';
import { UnsubscribeService } from './unsubscribe.service.js';

/** The part of the HTTP response the page link needs. */
interface LinkResponse {
  redirect(status: number, url: string): void;
  json(body: unknown): void;
}

/**
 * The address in the `List-Unsubscribe` header of notification e-mails. No sign-in: the sealed token names the person,
 * the organization and the category, and can do nothing but turn those e-mails off.
 */
@Controller('notifications')
export class UnsubscribeController {
  constructor(private readonly unsubscribes: UnsubscribeService) {}

  /** What the link stops. A browser is sent to the page with the button; nothing changes here. */
  @Get('unsubscribe')
  @Public()
  @SkipPermissionCheck()
  @UseGuards(InviteThrottleGuard)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  show(
    @Query('token') token: unknown,
    @Req() req: AuthenticatedRequest & { headers: { accept?: string } },
    @Res() res: LinkResponse,
  ): void {
    if (String(req.headers.accept ?? '').includes('text/html')) {
      res.redirect(302, this.unsubscribes.pageUrl(token));
      return;
    }
    res.json(this.unsubscribes.describe(token));
  }

  /** One click (RFC 8058): the mail program posts `List-Unsubscribe=One-Click`; the token alone decides. */
  @Post('unsubscribe')
  @HttpCode(200)
  @Public()
  @SkipPermissionCheck()
  @UseGuards(InviteThrottleGuard)
  @Header('Cache-Control', 'no-store')
  unsubscribe(
    @Query('token') token: unknown,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ unsubscribed: true; category: string }> {
    return this.unsubscribes.unsubscribe(token, req.correlationId);
  }
}
