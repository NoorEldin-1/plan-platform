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
 * "Edit details" for an existing project (`project.update`): every detail except its code. The department
 * matters for access: people whose role is granted for a department only see that department's projects.
 */
export function ProjectEditButton({
  project: p,
  departments,
  people,
}: {
  project: ProjectDetail;
  departments: { id: string; name: string }[];
  /** Who can own the project; null for people who may not change its team. */
  people: { id: string; displayName: string }[] | null;
}) {
  const t = useTranslations('projects.edit');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="edit" data-testid="project-edit" onClick={() => setOpen(true)}>
        {t('button')}
      </Button>
      {open ? (
        <ProjectEditModal
          project={p}
          departments={departments}
          people={people}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ProjectEditModal({
  project: p,
  departments,
  people,
  onClose,
}: {
  project: ProjectDetail;
  departments: { id: string; name: string }[];
  people: { id: string; displayName: string }[] | null;
  onClose: () => void;
}) {
  const t = useTranslations('projects.edit');
  const tv = useTranslations('projects.overview.visibility');
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState(p.title);
  const [titleAr, setTitleAr] = useState(p.titleAr ?? '');
  const [ownerId, setOwnerId] = useState(p.owner.membershipId);
  const [visibility, setVisibility] = useState(p.visibility);
  const [budget, setBudget] = useState(p.budget ?? '');
  const [currency, setCurrency] = useState(p.currency ?? '');
  const [scope, setScope] = useState(p.scope ?? '');
  const [client, setClient] = useState(p.clientReference ?? '');
  const [departmentId, setDepartmentId] = useState(p.departmentId ?? '');
  const [startDate, setStartDate] = useState(p.startDate);
  const [targetDate, setTargetDate] = useState(p.targetDate);
  const [objective, setObjective] = useState(p.objective ?? '');
  const datesOk = Boolean(startDate && targetDate && targetDate >= startDate);
  const money = budget.trim();
  const cur = currency.trim().toUpperCase();
  const budgetOk = money ? /^\d{1,16}(\.\d{1,2})?$/.test(money) && /^[A-Z]{3}$/.test(cur) : !cur;

  async function submit(): Promise<string | null> {
    // Send only what changed: the API refuses an update that changes nothing.
    const input: UpdateProjectBody = { expectedVersion: p.version };
    if (title.trim() !== p.title) input.title = title.trim();
    if ((titleAr.trim() || null) !== p.titleAr) input.titleAr = titleAr.trim() || null;
    if (ownerId !== p.owner.membershipId) input.ownerMembershipId = ownerId;
    if (visibility !== p.visibility) input.visibility = visibility;
    if ((money || null) !== p.budget || (cur || null) !== p.currency) {
      input.budget = money || null;
      input.currency = cur || null;
    }
    if ((scope.trim() || null) !== p.scope) input.scope = scope.trim() || null;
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
      valid={title.trim().length > 0 && datesOk && budgetOk}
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
      <Field label={t('nameAr')}>
        <Input
          maxLength={200}
          dir="rtl"
          value={titleAr}
          data-testid="project-edit-title-ar"
          onChange={(e) => setTitleAr(e.target.value)}
        />
      </Field>
      {people ? (
        <Field label={t('owner')} hint={t('ownerHint')}>
          <Select
            value={ownerId}
            onChange={setOwnerId}
            testId="project-edit-owner"
            options={[
              { value: p.owner.membershipId, label: p.owner.displayName },
              ...people
                .filter((x) => x.id !== p.owner.membershipId)
                .map((x) => ({ value: x.id, label: x.displayName })),
            ]}
          />
        </Field>
      ) : null}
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
      <Field label={t('visibility')}>
        <Select
          value={visibility}
          onChange={(v) => setVisibility(v as ProjectDetail['visibility'])}
          testId="project-edit-visibility"
          options={(['members', 'org', 'portal'] as const)
            .filter((v) => v !== 'portal' || p.visibility === 'portal')
            .map((v) => ({ value: v, label: tv(v) }))}
        />
      </Field>
      <Field label={t('budget')}>
        <Input
          inputMode="decimal"
          dir="ltr"
          value={budget}
          data-testid="project-edit-budget"
          onChange={(e) => setBudget(e.target.value)}
        />
      </Field>
      <Field label={t('currency')} hint={t('currencyHint')}>
        <Input
          maxLength={3}
          dir="ltr"
          value={currency}
          data-testid="project-edit-currency"
          onChange={(e) => setCurrency(e.target.value.toUpperCase())}
        />
      </Field>
      <Field label={t('objective')}>
        <Textarea
          rows={3}
          maxLength={2000}
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
        />
      </Field>
      <Field label={t('scope')}>
        <Textarea
          rows={4}
          maxLength={8000}
          value={scope}
          data-testid="project-edit-scope"
          onChange={(e) => setScope(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}
