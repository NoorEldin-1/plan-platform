import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { NotificationsService } from '../notifications/index.js';

export type TimesheetEventKind =
  | 'submitted'
  | 'approved'
  | 'rejected'
  | 'changes_requested'
  | 'withdrawn'
  | 'cancelled'
  | 'reopened';

export interface TimesheetFacts {
  timesheetId: string;
  /** The timesheet's owner. */
  membershipId: string;
  periodStart: string;
  periodEnd: string;
  revision: number;
  kind: TimesheetEventKind;
  reason?: string | null | undefined;
}

interface Who {
  organizationId: string;
  /** Who caused it (null for an auto-approved request). */
  membershipId: string | null;
  correlationId?: string | undefined;
}

const COPY: Partial<Record<TimesheetEventKind, { en: string; ar: string }>> = {
  approved: { en: 'Your timesheet was approved', ar: 'تمت الموافقة على جدول وقتك' },
  rejected: { en: 'Your timesheet was rejected', ar: 'تم رفض جدول وقتك' },
  changes_requested: {
    en: 'Changes were requested on your timesheet',
    ar: 'طُلبت تعديلات على جدول وقتك',
  },
  reopened: {
    en: 'Your approved timesheet was reopened for a correction',
    ar: 'أُعيد فتح جدول وقتك المعتمد للتصحيح',
  },
};

/**
 * Domain events (`timesheet.<kind>` in the outbox, the same transaction as the change) and the in-app / e-mail
 * notification to the member when somebody else decided on, or reopened, their week.
 */
@Injectable()
export class TimesheetNotifier {
  constructor(private readonly notifications: NotificationsService) {}

  async notifyMember(tx: Tx, who: Who, f: TimesheetFacts): Promise<void> {
    await tx.outboxEvent.create({
      data: {
        organizationId: who.organizationId,
        eventType: `timesheet.${f.kind}`,
        resourceId: f.timesheetId,
        payload: {
          timesheetId: f.timesheetId,
          membershipId: f.membershipId,
          periodStart: f.periodStart,
          periodEnd: f.periodEnd,
          revision: f.revision,
          ...(f.reason ? { reason: f.reason } : {}),
        },
        correlationId: who.correlationId ?? null,
      },
    });
    const copy = COPY[f.kind];
    if (!copy || who.membershipId === f.membershipId) return;
    const member = await tx.membership.findFirst({
      where: { organizationId: who.organizationId, id: f.membershipId, status: 'active' },
      select: { userId: true },
    });
    if (!member) return;
    await this.notifications.notify(
      tx,
      {
        organizationId: who.organizationId,
        ...(who.correlationId ? { correlationId: who.correlationId } : {}),
      },
      {
        eventType: `timesheet.${f.kind}`,
        category: 'approval',
        recipients: [member.userId],
        title: copy,
        body: {
          en: `${f.periodStart} to ${f.periodEnd}${f.reason ? `: ${f.reason}` : ''}`.slice(0, 1500),
        },
        link: `/me/timesheets?week=${f.periodStart}`,
        resource: { type: 'timesheet', id: f.timesheetId },
        data: { timesheetId: f.timesheetId, kind: f.kind, revision: f.revision },
      },
    );
  }
}
