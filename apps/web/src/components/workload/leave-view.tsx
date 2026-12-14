'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import {
  cancelLeaveAction,
  requestLeaveAction,
} from '../../app/(shell)/organization/schedules/actions';
import type { LeaveEntry, LeaveKind, LeaveStatus } from '../../lib/api/capacity';
import { FormSelect } from '../approvals/controls';
import { useFormat } from '../../lib/use-format';
import { DatePicker } from '../controls';

export const LEAVE_KINDS: readonly LeaveKind[] = ['annual', 'sick', 'unpaid', 'other'];
export const STATUS_TONE: Record<LeaveStatus, 'amber' | 'green' | 'red' | 'gray'> = {
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  cancelled: 'gray',
};

/** "My leave" (task 3.10): ask for leave, follow the decision, withdraw a pending request. */
export function LeaveView({ entries }: { entries: LeaveEntry[] }) {
  const t = useTranslations('leave');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [pending, run] = useTransition();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [kind, setKind] = useState<LeaveKind>('annual');
  const [minutes, setMinutes] = useState('');
  const [note, setNote] = useState('');

  const errorText = (code: string): string =>
    ['LEAVE_APPROVAL_NOT_CONFIGURED', 'STALE_VERSION', 'LEAVE_NOT_CANCELLABLE'].includes(code)
      ? t(`errors.${code}`)
      : t('errors.generic');

  function act(
    fn: () => Promise<{ ok: true } | { ok: false; error: { code: string } }>,
    ok: string,
    after?: () => void,
  ) {
    run(async () => {
      const res = await fn();
      if (res.ok) {
        toast(ok, { tone: 'green', icon: 'check' });
        after?.();
        router.refresh();
      } else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
    });
  }

  return (
    <div className="wl-page" data-testid="leave">
      <Card title={t('form.title')} sub={t('form.sub')}>
        <form
          className="wl-form"
          data-testid="leave-form"
          onSubmit={(e) => {
            e.preventDefault();
            const perDay = minutes.trim() === '' ? null : Number(minutes);
            act(
              () =>
                requestLeaveAction({
                  startDate: start,
                  endDate: end,
                  kind,
                  minutesPerDay: perDay,
                  note: note.trim() || null,
                }),
              t('requested'),
              () => setNote(''),
            );
          }}
        >
          <Field label={t('form.start')}>
            <DatePicker value={start} onChange={setStart} clearable={false} required />
          </Field>
          <Field label={t('form.end')}>
            <DatePicker
              value={end}
              min={start || undefined}
              onChange={setEnd}
              clearable={false}
              required
            />
          </Field>
          <Field label={t('form.kind')}>
            <FormSelect
              value={kind}
              onChange={(v) => setKind(v as LeaveKind)}
              options={LEAVE_KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
            />
          </Field>
          <Field label={t('form.minutes')} hint={t('form.minutesHint')}>
            <Input
              type="number"
              min={1}
              max={1440}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </Field>
          <Field label={t('form.note')}>
            <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
          <Button type="submit" disabled={pending} data-testid="leave-request">
            {t('form.submit')}
          </Button>
        </form>
      </Card>
      <Card title={t('list.title')} sub={t('list.sub')}>
        {entries.length === 0 ? (
          <EmptyState
            icon="calendar"
            title={t('list.emptyTitle')}
            description={t('list.emptyText')}
          />
        ) : (
          <ul className="wl-list" data-testid="leave-list">
            {entries.map((l) => (
              <li key={l.id} data-testid={`leave-${l.id}`}>
                <strong>{`${f.dateLong(l.startDate)} - ${f.dateLong(l.endDate)}`}</strong>{' '}
                <Badge tone={STATUS_TONE[l.status]} data-testid="leave-status">
                  {t(`status.${l.status}`)}
                </Badge>
                <div className="muted">
                  {t(`kind.${l.kind}`)}
                  {l.minutesPerDay
                    ? ` - ${t('list.partial', { minutes: f.num(l.minutesPerDay) })}`
                    : ''}
                  {l.decisionNote ? ` - ${l.decisionNote}` : ''}
                </div>
                {l.status === 'pending' ? (
                  <Button
                    variant="default"
                    disabled={pending}
                    onClick={() => act(() => cancelLeaveAction(l.id, l.version), t('withdrawn'))}
                  >
                    {t('list.withdraw')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
