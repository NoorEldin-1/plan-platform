'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, Field, Input, useToast } from '@plan/ui';
import {
  createTaskFromTemplateAction,
  listTaskTemplatesAction,
} from '../../app/(shell)/projects/[id]/template-actions';
import { createTaskAction, updateTaskAction } from '../../app/(shell)/tasks/actions';
import type { TaskTemplate } from '../../lib/api/task-templates';
import type { TaskPriority } from '../../lib/api/tasks';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';
import { useWorkStage } from '../work/work-context';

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
  const { stage } = useWorkStage();
  const [title, setTitle] = useState('');
  const [status, setStatus] = useState<CreateStatus>(defaultStatus);
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [dueDate, setDueDate] = useState('');
  const tt = useTranslations('taskTemplates');
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const template = templates.find((x) => x.id === templateId);

  useEffect(() => {
    let live = true;
    void listTaskTemplatesAction(projectId).then((res) => {
      if (live && res.ok) setTemplates(res.data);
    });
    return () => {
      live = false;
    };
  }, [projectId]);

  function pickTemplate(id: string) {
    setTemplateId(id);
    const tpl = templates.find((x) => x.id === id);
    if (!tpl) return;
    setTitle(tpl.blueprint.title);
    setStatus(tpl.blueprint.status ?? 'backlog');
    setPriority(tpl.blueprint.priority ?? 'normal');
  }

  async function submit(): Promise<string | null> {
    // From a template: the template fixes status, priority, people, checklist and the rest; the title and the due
    // date may be overridden. The API applies the ordinary task rules either way.
    const res = template
      ? await createTaskFromTemplateAction(template.id, {
          title: title.trim(),
          ...(dueDate ? { dueDate } : {}),
        })
      : await createTaskAction(projectId, {
          title: title.trim(),
          status,
          priority,
          ...(stage ? { stageCode: stage } : {}),
          ...(dueDate ? { dueDate } : {}),
        });
    if (!res.ok) {
      return res.error.code === 'FORBIDDEN' || res.error.status === 403
        ? t('noPermission')
        : t('failed');
    }
    if (template && stage) {
      const placed = await updateTaskAction(res.data.id, {
        expectedVersion: res.data.version,
        stageCode: stage,
      });
      if (!placed.ok) toast(t('stageNotSet', { stage }), { tone: 'amber', icon: 'alert' });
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
      {templates.length > 0 ? (
        <Field label={tt('use.label')} hint={tt('use.hint')}>
          <Select
            value={templateId}
            onChange={pickTemplate}
            emptyOption={tt('use.none')}
            testId="new-task-template"
            options={templates.map((x) => ({ value: x.id, label: x.name }))}
          />
        </Field>
      ) : null}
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
          disabled={Boolean(template)}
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
          disabled={Boolean(template)}
          onChange={(v) => setPriority(v as TaskPriority)}
          options={PRIORITIES.map((p) => ({ value: p, label: tp(p) }))}
        />
      </Field>
      <Field label={t('due')}>
        <DatePicker value={dueDate} testId="new-task-due" clearable onChange={setDueDate} />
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
