'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import {
  createAllocationAction,
  createAssignmentAction,
  decideLeaveAction,
  deleteAllocationAction,
  deleteAssignmentAction,
  cancelLeaveAction,
  recordLeaveAction,
} from '../../app/(shell)/organization/schedules/actions';
import type {
  Allocation,
  LeaveEntry,
  LeaveKind,
  ScheduleAssignment,
  WorkSchedule,
} from '../../lib/api/capacity';
import { FormSelect } from '../approvals/controls';
import { useFormat } from '../../lib/use-format';
import { LEAVE_KINDS, STATUS_TONE } from './leave-view';
import { DatePicker } from '../controls';

export interface PersonOption {
  id: string;
  name: string;
}
export interface ProjectOption {
  id: string;
  label: string;
}

/**
 * Assignments, leave and allocations (task 3.10) for the people the caller manages. Leave requests of members are
 * decided here through the approval engine (the API checks who may approve); managers can also record leave directly.
 */
export function PeopleCapacityView({
  people,
  projects,
  schedules,
  assignments,
  leave,
  allocations,
  canManage,
  canDecide,
  selfId,
}: {
  people: PersonOption[];
  projects: ProjectOption[];
  schedules: WorkSchedule[];
  assignments: ScheduleAssignment[];
  leave: LeaveEntry[];
  allocations: Allocation[];
  canManage: boolean;
  canDecide: boolean;
  /** The signed-in member: their own leave is requested, never recorded. */
  selfId: string | null;
}) {
  const t = useTranslations('people');
  const tl = useTranslations('leave');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [pending, run] = useTransition();
  const name = (id: string): string => people.find((p) => p.id === id)?.name ?? id.slice(0, 8);
  const project = (id: string): string =>
    projects.find((p) => p.id === id)?.label ?? id.slice(0, 8);
  const schedule = (id: string): string => schedules.find((s) => s.id === id)?.name ?? '';

  const [aMember, setAMember] = useState(people[0]?.id ?? '');
  const [aSchedule, setASchedule] = useState(schedules[0]?.id ?? '');
  const [aFrom, setAFrom] = useState('');
  const others = people.filter((p) => p.id !== selfId);
  const [lMember, setLMember] = useState(others[0]?.id ?? '');
  const [lStart, setLStart] = useState('');
  const [lEnd, setLEnd] = useState('');
  const [lKind, setLKind] = useState<LeaveKind>('annual');
  const [reason, setReason] = useState('');
  const [rMember, setRMember] = useState(people[0]?.id ?? '');
  const [rProject, setRProject] = useState(projects[0]?.id ?? '');
  const [rStart, setRStart] = useState('');
  const [rEnd, setREnd] = useState('');
  const [rUnit, setRUnit] = useState<'minutes_per_week' | 'percent'>('minutes_per_week');
  const [rAmount, setRAmount] = useState('');

  const errorText = (code: string): string =>
    [
      'CAPACITY_DUPLICATE',
      'STALE_VERSION',
      'LEAVE_NOT_PENDING',
      'LEAVE_NOT_CANCELLABLE',
      'LEAVE_SELF_RECORD',
      'FORBIDDEN',
    ].includes(code)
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

  const select = (
    value: string,
    set: (v: string) => void,
    options: { id: string; label: string }[],
  ) => (
    <FormSelect
      value={value}
      onChange={set}
      options={options.map((o) => ({ value: o.id, label: o.label }))}
    />
  );
  const peopleOptions = people.map((p) => ({ id: p.id, label: p.name }));

  return (
    <div className="wl-page" data-testid="people-capacity">
      <Card title={t('assignments.title')} sub={t('assignments.sub')}>
        {assignments.length === 0 ? (
          <p className="muted">{t('assignments.empty')}</p>
        ) : (
          <ul className="wl-list" data-testid="assignment-list">
            {assignments.map((a) => (
              <li key={a.id}>
                <strong>{name(a.membershipId)}</strong> - {schedule(a.scheduleId)} (
                {t('assignments.from', { date: f.dateLong(a.effectiveFrom) })})
                {canManage ? (
                  <Button
                    variant="default"
                    disabled={pending}
                    onClick={() =>
                      act(() => deleteAssignmentAction(a.id), t('assignments.removed'))
                    }
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage && schedules.length > 0 ? (
          <form
            className="wl-form"
            data-testid="assignment-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(
                () =>
                  createAssignmentAction({
                    membershipId: aMember,
                    scheduleId: aSchedule,
                    effectiveFrom: aFrom,
                  }),
                t('assignments.created'),
              );
            }}
          >
            <Field label={t('person')}>{select(aMember, setAMember, peopleOptions)}</Field>
            <Field label={t('assignments.schedule')}>
              {select(
                aSchedule,
                setASchedule,
                schedules.map((s) => ({ id: s.id, label: s.name })),
              )}
            </Field>
            <Field label={t('assignments.effectiveFrom')}>
              <DatePicker value={aFrom} onChange={setAFrom} clearable={false} required />
            </Field>
            <Button type="submit" disabled={pending} data-testid="assignment-create">
              {t('assignments.create')}
            </Button>
          </form>
        ) : null}
      </Card>

      <Card title={t('leave.title')} sub={t('leave.sub')}>
        {leave.length === 0 ? (
          <p className="muted">{t('leave.empty')}</p>
        ) : (
          <ul className="wl-list" data-testid="people-leave-list">
            {leave.map((l) => (
              <li key={l.id} data-testid={`people-leave-${l.id}`}>
                <strong>{name(l.membershipId)}</strong>{' '}
                <Badge tone={STATUS_TONE[l.status]}>{tl(`status.${l.status}`)}</Badge>
                <div className="muted">
                  {`${f.dateLong(l.startDate)} - ${f.dateLong(l.endDate)}`} - {tl(`kind.${l.kind}`)}
                </div>
                <div className="row wrap">
                  {l.status === 'pending' && canDecide ? (
                    <>
                      <Button
                        disabled={pending}
                        data-testid="leave-approve"
                        onClick={() =>
                          act(() => decideLeaveAction(l.id, 'approve'), t('leave.approved'))
                        }
                      >
                        {t('leave.approve')}
                      </Button>
                      <Button
                        variant="default"
                        disabled={pending || reason.trim().length < 3}
                        data-testid="leave-reject"
                        onClick={() =>
                          act(
                            () => decideLeaveAction(l.id, 'reject', reason.trim()),
                            t('leave.rejected'),
                          )
                        }
                      >
                        {t('leave.reject')}
                      </Button>
                    </>
                  ) : null}
                  {canManage && (l.status === 'pending' || l.status === 'approved') ? (
                    <Button
                      variant="default"
                      disabled={pending}
                      onClick={() =>
                        act(() => cancelLeaveAction(l.id, l.version), t('leave.cancelled'))
                      }
                    >
                      {t('leave.cancel')}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {canDecide ? (
          <Field label={t('leave.reason')} hint={t('leave.reasonHint')}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} />
          </Field>
        ) : null}
        {canManage ? (
          <form
            className="wl-form"
            data-testid="record-leave-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(
                () =>
                  recordLeaveAction({
                    membershipId: lMember,
                    startDate: lStart,
                    endDate: lEnd,
                    kind: lKind,
                  }),
                t('leave.recorded'),
              );
            }}
          >
            <h3>{t('leave.recordTitle')}</h3>
            <p className="muted" data-testid="own-leave">
              <Link href="/me/leave">{t('leave.ownLeave')}</Link>
            </p>
            <Field label={t('person')}>
              {select(
                lMember,
                setLMember,
                others.map((p) => ({ id: p.id, label: p.name })),
              )}
            </Field>
            <Field label={tl('form.start')}>
              <DatePicker value={lStart} onChange={setLStart} clearable={false} required />
            </Field>
            <Field label={tl('form.end')}>
              <DatePicker
                value={lEnd}
                min={lStart || undefined}
                onChange={setLEnd}
                clearable={false}
                required
              />
            </Field>
            <Field label={tl('form.kind')}>
              {select(
                lKind,
                (v) => setLKind(v as LeaveKind),
                LEAVE_KINDS.map((k) => ({ id: k, label: tl(`kind.${k}`) })),
              )}
            </Field>
            <Button type="submit" disabled={pending || !lMember} data-testid="record-leave">
              {t('leave.record')}
            </Button>
          </form>
        ) : null}
      </Card>

      <Card title={t('allocations.title')} sub={t('allocations.sub')}>
        {allocations.length === 0 ? (
          <EmptyState
            icon="users"
            title={t('allocations.emptyTitle')}
            description={t('allocations.emptyText')}
          />
        ) : (
          <ul className="wl-list" data-testid="allocation-list">
            {allocations.map((a) => (
              <li key={a.id}>
                <strong>{name(a.membershipId)}</strong> - {project(a.projectId)}
                <div className="muted">
                  {a.unit === 'percent'
                    ? t('allocations.percent', { value: f.num(a.amount) })
                    : t('allocations.hours', { value: f.mins(a.amount) })}
                  {' - '}
                  {`${f.dateLong(a.startDate)} - ${f.dateLong(a.endDate)}`}
                </div>
                {canManage ? (
                  <Button
                    variant="default"
                    disabled={pending}
                    onClick={() =>
                      act(() => deleteAllocationAction(a.id), t('allocations.removed'))
                    }
                  >
                    {t('remove')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage && projects.length > 0 ? (
          <form
            className="wl-form"
            data-testid="allocation-form"
            onSubmit={(e) => {
              e.preventDefault();
              const raw = Number(rAmount);
              act(
                () =>
                  createAllocationAction({
                    membershipId: rMember,
                    projectId: rProject,
                    startDate: rStart,
                    endDate: rEnd,
                    unit: rUnit,
                    // Hours are typed, whole minutes are stored.
                    amount: rUnit === 'percent' ? raw : Math.round(raw * 60),
                  }),
                t('allocations.created'),
              );
            }}
          >
            <Field label={t('person')}>{select(rMember, setRMember, peopleOptions)}</Field>
            <Field label={t('allocations.project')}>
              {select(rProject, setRProject, projects)}
            </Field>
            <Field label={tl('form.start')}>
              <DatePicker value={rStart} onChange={setRStart} clearable={false} required />
            </Field>
            <Field label={tl('form.end')}>
              <DatePicker
                value={rEnd}
                min={rStart || undefined}
                onChange={setREnd}
                clearable={false}
                required
              />
            </Field>
            <Field label={t('allocations.unit')}>
              {select(rUnit, (v) => setRUnit(v as 'minutes_per_week' | 'percent'), [
                { id: 'minutes_per_week', label: t('allocations.unitHours') },
                { id: 'percent', label: t('allocations.unitPercent') },
              ])}
            </Field>
            <Field
              label={
                rUnit === 'percent' ? t('allocations.amountPercent') : t('allocations.amountHours')
              }
            >
              <Input
                type="number"
                min={1}
                max={rUnit === 'percent' ? 100 : 168}
                step={rUnit === 'percent' ? 1 : 0.25}
                value={rAmount}
                onChange={(e) => setRAmount(e.target.value)}
                required
              />
            </Field>
            <Button type="submit" disabled={pending} data-testid="allocation-create">
              {t('allocations.create')}
            </Button>
          </form>
        ) : null}
      </Card>
    </div>
  );
}
