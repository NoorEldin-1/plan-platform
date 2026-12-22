'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, Input, Textarea, useToast } from '@plan/ui';
import { updateProjectAction } from '../../app/(shell)/projects/actions';
import type { ProjectDetail, UpdateProjectBody } from '../../lib/api/projects';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';

/**
 * "Edit details" for an existing project (`project.update`): name, client, department, dates and objective. The department
 * matters for access: people whose role is granted for a department only see that department's projects.
 */
export function ProjectEditButton({
  project: p,
  departments,
}: {
  project: ProjectDetail;
  departments: { id: string; name: string }[];
}) {
  const t = useTranslations('projects.edit');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="edit" data-testid="project-edit" onClick={() => setOpen(true)}>
        {t('button')}
      </Button>
      {open ? (
        <ProjectEditModal project={p} departments={departments} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

function ProjectEditModal({
  project: p,
  departments,
  onClose,
}: {
  project: ProjectDetail;
  departments: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useTranslations('projects.edit');
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState(p.title);
  const [client, setClient] = useState(p.clientReference ?? '');
  const [departmentId, setDepartmentId] = useState(p.departmentId ?? '');
  const [startDate, setStartDate] = useState(p.startDate);
  const [targetDate, setTargetDate] = useState(p.targetDate);
  const [objective, setObjective] = useState(p.objective ?? '');
  const datesOk = Boolean(startDate && targetDate && targetDate >= startDate);

  async function submit(): Promise<string | null> {
    // Send only what changed: the API refuses an update that changes nothing.
    const input: UpdateProjectBody = { expectedVersion: p.version };
    if (title.trim() !== p.title) input.title = title.trim();
    if ((client.trim() || null) !== p.clientReference)
      input.clientReference = client.trim() || null;
    if ((departmentId || null) !== p.departmentId) input.departmentId = departmentId || null;
    if (startDate !== p.startDate) input.startDate = startDate;
    if (targetDate !== p.targetDate) input.targetDate = targetDate;
    if ((objective.trim() || null) !== p.objective) input.objective = objective.trim() || null;
    if (Object.keys(input).length === 1) {
      onClose();
      return null;
    }
    const res = await updateProjectAction(p.id, input);
    if (!res.ok) {
      if (res.error.status === 403) return t('noPermission');
      if (res.error.status === 409) return t('stale');
      return t('failed');
    }
    toast(t('saved'), { tone: 'green', icon: 'check' });
    router.refresh();
    return null;
  }

  return (
    <FormModal
      title={t('title')}
      submitLabel={t('save')}
      valid={title.trim().length > 0 && datesOk}
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={t('name')} required>
        <Input
          maxLength={200}
          value={title}
          data-testid="project-edit-title"
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('client')}>
        <Input
          maxLength={200}
          value={client}
          data-testid="project-edit-client"
          onChange={(e) => setClient(e.target.value)}
        />
      </Field>
      <Field label={t('department')} hint={t('departmentHint')}>
        <Select
          value={departmentId}
          onChange={setDepartmentId}
          emptyOption={t('departmentNone')}
          testId="project-edit-department"
          options={departments.map((d) => ({ value: d.id, label: d.name }))}
        />
      </Field>
      <Field label={t('start')} required>
        <DatePicker value={startDate} testId="project-edit-start" onChange={setStartDate} />
      </Field>
      <Field label={t('target')} required>
        <DatePicker value={targetDate} testId="project-edit-target" onChange={setTargetDate} />
      </Field>
      <Field label={t('objective')}>
        <Textarea
          rows={3}
          maxLength={2000}
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}
