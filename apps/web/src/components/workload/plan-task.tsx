'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, Input, useToast } from '@plan/ui';
import { updateTaskAction } from '../../app/(shell)/tasks/actions';
import type { WorkloadTask } from '../../lib/api/capacity';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';

export interface Person {
  id: string;
  /** Name with the person's load in this period, so work can move to someone with room. */
  label: string;
}

/** "Plan" on a task row: estimate, dates and who does it, without leaving the workload. */
export function PlanTask({
  taskId,
  task,
  membershipId,
  people,
}: {
  taskId: string;
  task: WorkloadTask;
  membershipId: string;
  people: Person[];
}) {
  const t = useTranslations('workload.plan');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        aria-label={t('open', { code: task.code })}
        data-testid={`plan-${taskId}`}
        onClick={() => setOpen(true)}
      >
        {t('button')}
      </Button>
      {open ? (
        <PlanModal
          taskId={taskId}
          task={task}
          membershipId={membershipId}
          people={people}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function PlanModal({
  taskId,
  task,
  membershipId,
  people,
  onClose,
}: {
  taskId: string;
  task: WorkloadTask;
  membershipId: string;
  people: Person[];
  onClose: () => void;
}) {
  const t = useTranslations('workload.plan');
  const router = useRouter();
  const toast = useToast();
  const [hours, setHours] = useState(
    task.estimateMinutes === null ? '' : String(Math.round(task.estimateMinutes / 6) / 10),
  );
  const [start, setStart] = useState(task.startDate ?? '');
  const [due, setDue] = useState(task.dueDate ?? '');
  const [who, setWho] = useState(membershipId);
  const hoursNumber = Number(hours);
  const hoursOk = hours === '' || (hoursNumber > 0 && hoursNumber <= 1000);
  const datesOk = !start || !due || start <= due;

  async function submit(): Promise<string | null> {
    const estimate = hours === '' ? null : Math.round(hoursNumber * 60);
    const res = await updateTaskAction(taskId, {
      expectedVersion: task.version,
      // Hours are shown rounded: an untouched field must not change the stored minutes.
      ...(estimate !== null &&
      task.estimateMinutes !== null &&
      Math.abs(estimate - task.estimateMinutes) < 3
        ? {}
        : { estimateMinutes: estimate }),
      ...(start !== (task.startDate ?? '') ? { startDate: start || null } : {}),
      ...(due !== (task.dueDate ?? '') ? { dueDate: due || null } : {}),
      ...(who !== membershipId
        ? {
            assigneeMembershipIds: [
              ...new Set(task.assigneeIds.map((x) => (x === membershipId ? who : x))),
            ],
          }
        : {}),
    });
    if (!res.ok) {
      if (res.error.status === 403) return t('noPermission');
      if (res.error.status === 409) return t('changed');
      return res.error.message || t('failed');
    }
    toast(t('saved', { code: task.code }), { tone: 'green', icon: 'check' });
    router.refresh();
    return null;
  }

  return (
    <FormModal
      title={`${task.code} · ${task.title}`}
      submitLabel={t('save')}
      valid={hoursOk && datesOk}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={t('estimate')} hint={t('estimateHint')}>
        <Input
          type="number"
          min={0.5}
          step={0.5}
          inputMode="decimal"
          value={hours}
          data-testid="plan-estimate"
          onChange={(e) => setHours(e.target.value)}
        />
      </Field>
      <Field label={t('start')}>
        <DatePicker value={start} clearable testId="plan-start" onChange={setStart} />
      </Field>
      <Field label={t('due')} {...(datesOk ? {} : { error: t('datesOrder') })}>
        <DatePicker value={due} clearable testId="plan-due" onChange={setDue} />
      </Field>
      <Field label={t('who')} hint={t('whoHint')}>
        <Select
          value={who}
          testId="plan-who"
          options={people.map((p) => ({ value: p.id, label: p.label }))}
          onChange={setWho}
        />
      </Field>
    </FormModal>
  );
}
