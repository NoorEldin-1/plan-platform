import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import {
  readUnsubscribeToken,
  unsubscribeLinks,
  type NotificationCategory,
  type UnsubscribeTarget,
} from '@plan/notifications';
import { DB } from '../../database/database.module.js';
import { INVITATIONS_CONFIG, type InvitationsConfig } from '../invitations/invitations.config.js';
import { recordChange } from '../organizations/audit.js';

export const UNSUBSCRIBE_ERROR = { INVALID: 'UNSUBSCRIBE_LINK_INVALID' } as const;

/** Turns off the e-mails of one category for the person an e-mail was sent to. The sealed token is the only proof. */
@Injectable()
export class UnsubscribeService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(INVITATIONS_CONFIG) private readonly config: InvitationsConfig,
  ) {}

  /** What the link is about. Changes nothing: mail scanners open every link they see. */
  describe(token: unknown): { category: NotificationCategory } {
    return { category: this.read(token).category };
  }

  /** The page of the web app for somebody who opened the address of the mail header in a browser. */
  pageUrl(token: unknown): string {
    return unsubscribeLinks(this.config.appUrl, typeof token === 'string' ? token : '').page;
  }

  /** The same answer whether the e-mails were on, already off, or the person has left the organization. */
  async unsubscribe(
    token: unknown,
    correlationId?: string,
  ): Promise<{ unsubscribed: true; category: NotificationCategory }> {
    const { organizationId, userId, category } = this.read(token);
    await withTenant(
      organizationId,
      userId,
      async (tx) => {
        const member = await tx.membership.count({ where: { organizationId, userId } });
        if (member === 0) return;
        const key = { organizationId, userId, category, channel: 'email' };
        const stored = await tx.notificationPreference.findUnique({
          where: { organizationId_userId_category_channel: key },
          select: { id: true, enabled: true },
        });
        if (stored && !stored.enabled) return;
        const saved = await tx.notificationPreference.upsert({
          where: { organizationId_userId_category_channel: key },
          create: { ...key, enabled: false },
          update: { enabled: false },
        });
        await recordChange(
          tx,
          { organizationId, userId, ...(correlationId ? { correlationId } : {}) },
          {
            operation: 'notification.unsubscribe',
            resourceType: 'notification_preference',
            resourceId: saved.id,
            summary: { category, channel: 'email', via: 'email_link' },
          },
        );
      },
      { db: this.db },
    );
    return { unsubscribed: true, category };
  }

  private read(token: unknown): UnsubscribeTarget {
    const target = readUnsubscribeToken(this.config.unsubscribeKey, token);
    if (!target)
      throw new BadRequestException({
        code: UNSUBSCRIBE_ERROR.INVALID,
        message: 'This unsubscribe link is not valid or has expired',
      });
    return target;
  }
}
