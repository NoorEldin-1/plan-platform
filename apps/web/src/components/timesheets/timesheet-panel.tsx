'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import {
  reopenTimesheetAction,
  submitTimesheetAction,
  withdrawTimesheetAction,
} from '../../app/(shell)/me/timesheets/actions';
import type { TimesheetView } from '../../lib/api/timesheets';
import { useFormat } from '../../lib/use-format';
import { TimesheetStatusBadge } from './status-badge';

const KNOWN_ERRORS = new Set([
  'TIMESHEET_ALREADY_SUBMITTED',
  'TIMESHEET_NOT_SUBMITTED',
  'TIMESHEET_NOT_APPROVED',
  'TIMESHEET_EMPTY',
  'TIMESHEET_ENTRIES_NEED_REVIEW',
  'TIMESHEET_TIMER_RUNNING',
  'TIMESHEET_FUTURE_PERIOD',
  'TIMESHEET_PERIOD_NOT_ENDED',
  'TIMESHEET_APPROVAL_POLICY_MISSING',
  'TIMESHEET_PERIOD_LOCKED',
  'STALE_VERSION',
  'FORBIDDEN',
]);

/**
 * A week of time: the member's own (submit / withdraw) or a reviewer's view of somebody else's (correction).
 * The week is locked in the database once submitted or approved; the buttons only mirror what the API allows.
 */
export function TimesheetPanel({
  view,
  mode,
  prevHref,
  nextHref,
  reviewHref,
  canSubmit,
}: {
  view: TimesheetView;
  mode: 'own' | 'review';
  prevHref: string | null;
  nextHref: string | null;
  reviewHref: string | null;
  canSubmit: boolean;
}) {
  const t = useTranslations('timesheets');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [pending, run] = useTransition();
  const [reason, setReason] = useState('');
  const { timesheet: ts, entries, actions, events } = view;

  const errorText = (code: string): string =>
    KNOWN_ERRORS.has(code) ? t(`errors.${code}`) : t('errors.generic');

  function act(
    fn: () => Promise<{ ok: true } | { ok: false; error: { code: string } }>,
    ok: string,
  ) {
    run(async () => {
      const res = await fn();
      if (res.ok) {
        toast(ok, { tone: 'green', icon: 'check' });
        setReason('');
        router.refresh();
      } else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
    });
  }

  const days = new Map<string, number>();
  for (const e of entries) days.set(e.workDate, (days.get(e.workDate) ?? 0) + e.durationMinutes);

  return (
    <div className="stack" data-testid="timesheet-panel">
      <Card>
        <div className="row wrap" style={{ gap: 12, alignItems: 'center' }}>
          {prevHref ? (
            <Link className="chip" href={prevHref} data-testid="week-prev">
              {t('week.prev')}
            </Link>
          ) : null}
          <h2 className="h3" data-testid="timesheet-period">
            <bdi>
              {f.dateLong(ts.periodStart)} – {f.dateLong(ts.periodEnd)}
            </bdi>
          </h2>
          {nextHref ? (
            <Link className="chip" href={nextHref} data-testid="week-next">
              {t('week.next')}
            </Link>
          ) : null}
          <span data-testid="timesheet-status">
            <TimesheetStatusBadge status={ts.status} />
          </span>
          {reviewHref ? (
            <Link className="chip" href={reviewHref} data-testid="timesheet-review-link-top">
              {t('review.open')}
            </Link>
          ) : null}
        </div>
        {mode === 'review' ? (
          <p className="muted" data-testid="timesheet-member">
            {ts.member.displayName ?? t('review.unknownMember')}
          </p>
        ) : null}
        <p data-testid="timesheet-total">{t('total', { hours: f.mins(ts.totalMinutes) })}</p>
        {ts.locked ? (
          <p className="muted" role="status" data-testid="timesheet-locked">
            {ts.status === 'approved' ? t('lockedApproved') : t('lockedSubmitted')}
          </p>
        ) : null}
        {view.partial ? <p className="muted">{t('partial')}</p> : null}
      </Card>

      <Card>
        <h2 className="h3">{t('entries.title')}</h2>
        {entries.length === 0 ? (
          <EmptyState title={t('entries.emptyTitle')} description={t('entries.emptyText')} />
        ) : (
          <ul className="stack" aria-label={t('entries.title')} data-testid="timesheet-entries">
            {entries.map((e) => (
              <li key={e.id} className="row wrap" style={{ gap: 12 }}>
                <span>{f.dateLong(e.workDate)}</span>
                <span>{e.projectCode ? `${e.projectCode} ${e.projectTitle ?? ''}` : ''}</span>
                <span>{e.taskCode ?? ''}</span>
                <span>{f.mins(e.durationMinutes)}</span>
                <span className="muted">{e.note ?? ''}</span>
              </li>
            ))}
          </ul>
        )}
        {entries.length > 0 ? (
          <p className="muted" data-testid="timesheet-days">
            {[...days.entries()].map(([d, m]) => `${f.dateLong(d)}: ${f.mins(m)}`).join(' · ')}
          </p>
        ) : null}
      </Card>

      {mode === 'own' && canSubmit ? (
        <Card>
          <div className="row wrap" style={{ gap: 12 }}>
            {actions.submit ? (
              <Button
                disabled={pending || entries.length === 0}
                onClick={() => act(() => submitTimesheetAction(ts.periodStart), t('submitted'))}
                data-testid="timesheet-submit"
                aria-describedby={entries.length === 0 ? 'timesheet-submit-hint' : undefined}
              >
                {ts.status === 'open' ? t('actions.submit') : t('actions.resubmit')}
              </Button>
            ) : null}
            {actions.submit && entries.length === 0 ? (
              <span
                className="muted"
                id="timesheet-submit-hint"
                data-testid="timesheet-submit-hint"
              >
                {t('submitNeedsEntries')}
              </span>
            ) : null}
            {actions.withdraw && ts.id ? (
              <Button
                disabled={pending}
                onClick={() => act(() => withdrawTimesheetAction(ts.id as string), t('withdrawn'))}
                data-testid="timesheet-withdraw"
              >
                {t('actions.withdraw')}
              </Button>
            ) : null}
            {ts.status === 'submitted' ? <span className="muted">{t('waiting')}</span> : null}
            {ts.status === 'changes_requested' || ts.status === 'rejected' ? (
              <span className="muted">{t('fixAndResubmit')}</span>
            ) : null}
            {ts.status === 'reopened' ? <span className="muted">{t('reopenedHint')}</span> : null}
          </div>
        </Card>
      ) : null}

      {mode === 'review' && actions.reopen && ts.id ? (
        <Card>
          <h2 className="h3">{t('reopen.title')}</h2>
          <p className="muted">{t('reopen.help')}</p>
          <form
            className="row wrap"
            style={{ gap: 12, alignItems: 'flex-end' }}
            onSubmit={(e) => {
              e.preventDefault();
              act(
                () => reopenTimesheetAction(ts.id as string, reason.trim(), ts.version),
                t('reopen.done'),
              );
            }}
          >
            <Field label={t('reopen.reason')} required>
              <Input
                value={reason}
                minLength={3}
                maxLength={500}
                required
                onChange={(e) => setReason(e.target.value)}
                data-testid="reopen-reason"
              />
            </Field>
            <Button
              type="submit"
              disabled={pending || reason.trim().length < 3}
              data-testid="timesheet-reopen"
            >
              {t('reopen.action')}
            </Button>
          </form>
        </Card>
      ) : null}

      <Card>
        <h2 className="h3">{t('history.title')}</h2>
        {events.length === 0 ? (
          <p className="muted">{t('history.empty')}</p>
        ) : (
          <ul className="stack" aria-label={t('history.title')} data-testid="timesheet-history">
            {events.map((e) => (
              <li key={e.id} className="row wrap" style={{ gap: 12 }}>
                <span className="chip">{t(`history.kind.${e.kind}`)}</span>
                <span>{t('history.revision', { revision: e.revision })}</span>
                <span>{e.actor?.displayName ?? ''}</span>
                {e.totalMinutes !== null ? <span>{f.mins(e.totalMinutes)}</span> : null}
                {e.reason ? <span className="muted">{e.reason}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
