'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, Input, Select, useToast } from '@plan/ui';
import { createTaskAction } from '../../app/(shell)/tasks/actions';
import type { TaskPriority } from '../../lib/api/tasks';
import { FormModal } from '../organization/form-modal';

type CreateStatus = 'backlog' | 'todo';
const PRIORITIES: TaskPriority[] = ['low', 'normal', 'high', 'urgent'];

/**
 * "New task" dialog (reference task create modal): title, status (backlog or to do, the only two the API accepts
 * on creation), priority and due date. The API re-checks `task.create` and the project's archived state.
 */
export function NewTaskModal({
  projectId,
  defaultStatus = 'todo',
  onClose,
}: {
  projectId: string;
  defaultStatus?: CreateStatus;
  onClose: () => void;
}) {
  const t = useTranslations('projectViews.create');
  const ts = useTranslations('tasks.status');
  const tp = useTranslations('tasks.priority');
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<CreateStatus>(defaultStatus);
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [dueDate, setDueDate] = useState('');

  async function submit(): Promise<string | null> {
    const res = await createTaskAction(projectId, {
      title: title.trim(),
      status,
      priority,
      ...(dueDate ? { dueDate } : {}),
    });
    if (!res.ok) {
      return res.error.code === 'FORBIDDEN' || res.error.status === 403
        ? t('noPermission')
        : t('failed');
    }
    toast(t('created', { code: res.data.code }), { tone: 'green', icon: 'check' });
    router.refresh();
    return null;
  }

  return (
    <FormModal
      title={t('title')}
      submitLabel={t('submit')}
      valid={title.trim().length > 0}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={t('titleLabel')} required>
        <Input
          autoFocus
          maxLength={200}
          autoComplete="off"
          placeholder={t('titlePlaceholder')}
          value={title}
          data-testid="new-task-title"
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('status')}>
        <Select
          value={status}
          onChange={(v) => setStatus(v as CreateStatus)}
          options={[
            { value: 'backlog', label: ts('backlog') },
            { value: 'todo', label: ts('todo') },
          ]}
        />
      </Field>
      <Field label={t('priority')}>
        <Select
          value={priority}
          onChange={(v) => setPriority(v as TaskPriority)}
          options={PRIORITIES.map((p) => ({ value: p, label: tp(p) }))}
        />
      </Field>
      <Field label={t('due')}>
        <Input
          type="date"
          value={dueDate}
          data-testid="new-task-due"
          onChange={(e) => setDueDate(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}

/** A button that opens the dialog. Render it only when the caller may create tasks (see `canCreateTasks`). */
export function NewTaskButton({
  projectId,
  defaultStatus,
  variant = 'dark',
  size,
  label,
}: {
  projectId: string;
  defaultStatus?: CreateStatus;
  variant?: 'dark' | 'default';
  size?: 'sm';
  label?: string;
}) {
  const t = useTranslations('projectViews.create');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        size={size}
        icon="plus"
        data-testid="new-task"
        onClick={() => setOpen(true)}
      >
        {label ?? t('button')}
      </Button>
      {open ? (
        <NewTaskModal
          projectId={projectId}
          {...(defaultStatus ? { defaultStatus } : {})}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
