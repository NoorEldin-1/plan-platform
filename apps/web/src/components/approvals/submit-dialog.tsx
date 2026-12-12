'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Field, Input, Textarea, useToast } from '@plan/ui';
import { submitRequestAction } from '../../app/(shell)/approvals/actions';
import type { ApprovalTemplate } from '../../lib/api/approvals';
import { FormModal } from '../organization/form-modal';
import { NativeSelect } from './controls';
import { useErrorMessage } from './use-approval-actions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SubmitInitial {
  templateKey: string;
  resourceType: string;
  resourceId: string;
  revision: number;
  data: Record<string, unknown>;
}

/**
 * Submit a resource for approval, or resubmit it after changes were requested (new revision, same resource). The
 * API is the authority on everything: the template, the resource and the revision are all checked there.
 */
export function SubmitDialog({
  templates,
  initial,
  resubmit,
  onClose,
}: {
  templates: ApprovalTemplate[];
  initial?: SubmitInitial;
  resubmit?: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('approvals.submit');
  const router = useRouter();
  const toast = useToast();
  const message = useErrorMessage();
  const active = templates.filter((x) => !x.archivedAt);
  const [templateKey, setTemplateKey] = useState(initial?.templateKey ?? active[0]?.key ?? '');
  const [resourceId, setResourceId] = useState(initial?.resourceId ?? '');
  const [revision, setRevision] = useState(String(initial?.revision ?? 1));
  const [dataText, setDataText] = useState(
    initial && Object.keys(initial.data).length ? JSON.stringify(initial.data, null, 2) : '{}',
  );
  const template = active.find((x) => x.key === templateKey);

  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(dataText || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      data = parsed as Record<string, unknown>;
  } catch {
    data = null;
  }
  const rev = /^\d+$/.test(revision) ? Number(revision) : 0;
  const errors = {
    template: !template,
    resourceId: !UUID.test(resourceId.trim()),
    revision: rev < 1 || rev > 2_147_483_647,
    data: data === null,
  };
  const valid = !Object.values(errors).some(Boolean);
  const [touched, setTouched] = useState(false);

  return (
    <FormModal
      title={resubmit ? t('resubmitTitle') : t('title')}
      submitLabel={resubmit ? t('resubmit') : t('submit')}
      valid={valid || !touched}
      onClose={onClose}
      width="560px"
      onSubmit={async () => {
        setTouched(true);
        if (!valid || !template || !data) return t('fixErrors');
        const result = await submitRequestAction({
          templateKey: template.key,
          resourceType: template.resourceType,
          resourceId: resourceId.trim(),
          resourceRevision: rev,
          data,
        });
        if (!result.ok) return message(result.error);
        toast(t('done'), { tone: 'green', icon: 'check' });
        router.push(`/approvals/requests/${result.data.id}`);
        return null;
      }}
    >
      <Field
        label={t('template')}
        required
        error={touched && errors.template ? t('templateRequired') : undefined}
      >
        <NativeSelect
          testId="submit-template"
          value={templateKey}
          onChange={setTemplateKey}
          disabled={resubmit}
          options={active.map((x) => ({ value: x.key, label: `${x.name} (${x.resourceType})` }))}
          placeholder={t('templatePlaceholder')}
        />
      </Field>
      <Field
        label={t('resourceId')}
        hint={t('resourceIdHint')}
        required
        error={touched && errors.resourceId ? t('resourceIdInvalid') : undefined}
      >
        <Input
          value={resourceId}
          onChange={(e) => setResourceId(e.target.value)}
          readOnly={resubmit}
          spellCheck={false}
          data-testid="submit-resource-id"
        />
      </Field>
      <Field
        label={t('revision')}
        hint={resubmit ? t('revisionResubmitHint') : t('revisionHint')}
        required
        error={touched && errors.revision ? t('revisionInvalid') : undefined}
      >
        <Input
          type="number"
          min={1}
          value={revision}
          onChange={(e) => setRevision(e.target.value)}
          data-testid="submit-revision"
        />
      </Field>
      <Field
        label={t('data')}
        hint={t('dataHint')}
        error={touched && errors.data ? t('dataInvalid') : undefined}
      >
        <Textarea
          rows={6}
          value={dataText}
          onChange={(e) => setDataText(e.target.value)}
          spellCheck={false}
          style={{ fontFamily: 'ui-monospace, monospace' }}
          data-testid="submit-data"
        />
      </Field>
    </FormModal>
  );
}
