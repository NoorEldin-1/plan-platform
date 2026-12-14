'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Badge, Button, Field, Icon, Textarea, useConfirm, useToast } from '@plan/ui';
import {
  resetProjectHealthOverrideAction,
  setProjectHealthOverrideAction,
} from '../../app/(shell)/projects/[id]/health-actions';
import type { ProjectHealth, ProjectHealthValue } from '../../lib/api/project-health';
import { useFormat } from '../../lib/use-format';
import { FormModal } from '../organization/form-modal';

const TONE = { on_track: 'green', at_risk: 'amber', off_track: 'red' } as const;
const VALUES: ProjectHealthValue[] = ['on_track', 'at_risk', 'off_track'];

/** The health value as a badge; an edit mark says it was set by hand. */
export function HealthBadge({
  value,
  manual = false,
}: {
  value: ProjectHealthValue | null;
  manual?: boolean;
}) {
  const t = useTranslations('projectHealth');
  if (!value) return <span className="muted">{t('none')}</span>;
  return (
    <Badge tone={TONE[value]} dot data-testid="project-health">
      {t(`value.${value}`)}
      {manual ? <Icon name="edit" size={11} /> : null}
    </Badge>
  );
}

/**
 * The Health fact of a project: calculated unless someone overrode it. An override needs a reason, is shown with
 * the person and the time to everyone who sees the project, and can be reset to the calculated value.
 */
export function ProjectHealthFact({
  health,
  projectId,
}: {
  health: ProjectHealth;
  projectId: string;
}) {
  const t = useTranslations('projectHealth');
  const [open, setOpen] = useState(false);
  return (
    <>
      <dd className="row wrap gap-sm">
        <HealthBadge value={health.effective} manual={health.override !== null} />
        {health.canOverride ? (
          <Button
            size="sm"
            variant="ghost"
            icon="edit"
            onClick={() => setOpen(true)}
            data-testid="health-override"
          >
            {t('override')}
          </Button>
        ) : null}
      </dd>
      {open ? (
        <HealthModal health={health} projectId={projectId} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}

/** The note under the facts: what was replaced, why, by whom and when, with the reset action. */
export function HealthOverrideNote({
  health,
  projectId,
}: {
  health: ProjectHealth;
  projectId: string;
}) {
  const t = useTranslations('projectHealth');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const o = health.override;
  if (!o) return null;

  async function reset() {
    const ok = await confirm({
      title: t('resetTitle'),
      text: t('resetText'),
      confirmLabel: t('reset'),
    });
    if (!ok) return;
    const res = await resetProjectHealthOverrideAction(projectId, health.version);
    if (res.ok) {
      toast(t('resetDone'), { tone: 'green', icon: 'check' });
      router.refresh();
    } else {
      toast(res.error.code === 'STALE_VERSION' ? t('stale') : t('failed'), { tone: 'red' });
      if (res.error.code === 'STALE_VERSION') router.refresh();
    }
  }

  return (
    <div className="pj-override" role="note" data-testid="health-override-note">
      <Icon name="edit" size={14} />
      <div>
        <b>{t('manual')}:</b>{' '}
        {health.calculated.value
          ? t('replaced', {
              calculated: t(`value.${health.calculated.value}`),
              value: t(`value.${o.value}`),
            })
          : t('setTo', { value: t(`value.${o.value}`) })}{' '}
        — <i>{o.reason}</i>{' '}
        <span className="muted">
          · {o.by.displayName} · {f.dateLong(o.at)}
        </span>
        {health.canOverride ? (
          <button
            type="button"
            className="pj-linkbtn"
            onClick={() => void reset()}
            data-testid="health-reset"
          >
            {t('reset')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function HealthModal({
  health,
  projectId,
  onClose,
}: {
  health: ProjectHealth;
  projectId: string;
  onClose: () => void;
}) {
  const t = useTranslations('projectHealth');
  const router = useRouter();
  const toast = useToast();
  const group = useId();
  const [value, setValue] = useState<ProjectHealthValue | ''>(health.override?.value ?? '');
  const [reason, setReason] = useState(health.override?.reason ?? '');
  const calc = health.calculated.value;
  const options: { v: ProjectHealthValue | ''; label: string }[] = [
    {
      v: '',
      label: calc ? `${t('calculated')} — ${t(`value.${calc}`)}` : t('calculatedNone'),
    },
    ...VALUES.map((v) => ({ v, label: t(`value.${v}`) })),
  ];

  async function submit(): Promise<string | null> {
    const res =
      value === ''
        ? await resetProjectHealthOverrideAction(projectId, health.version)
        : await setProjectHealthOverrideAction(projectId, {
            value,
            reason: reason.trim(),
            expectedVersion: health.version,
          });
    if (!res.ok) {
      if (res.error.code === 'STALE_VERSION') {
        router.refresh();
        return t('stale');
      }
      if (res.error.status === 403) return t('noPermission');
      if (res.error.code === 'PROJECT_ARCHIVED') return t('archived');
      return t('failed');
    }
    toast(value === '' ? t('resetDone') : t('saved', { value: t(`value.${value}`) }), {
      tone: 'green',
      icon: 'check',
    });
    router.refresh();
    return null;
  }

  return (
    <FormModal
      title={t('modalTitle')}
      submitLabel={t('save')}
      valid={value === '' || reason.trim().length > 0}
      onClose={onClose}
      onSubmit={submit}
      width="520px"
    >
      <p className="muted" style={{ margin: 0 }}>
        {t('modalHint')}
      </p>
      {calc && health.calculated.reasons.length > 0 ? (
        <div className="banner info" role="note">
          <Icon name="info" size={16} />
          <div>
            <b>{t('why', { value: t(`value.${calc}`) })}</b>
            <ul className="pj-errs">
              {health.calculated.reasons.map((r) => (
                <li key={r}>{t(`reasons.${r}`)}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
      <fieldset className="col" style={{ border: 0, padding: 0, margin: 0, gap: 8 }}>
        <legend className="sr-only">{t('valueLabel')}</legend>
        {options.map((o) => (
          <label key={o.v || 'calculated'} className="row gap-sm">
            <input
              type="radio"
              name={group}
              value={o.v}
              checked={value === o.v}
              onChange={() => setValue(o.v)}
              data-testid={`health-${o.v || 'calculated'}`}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </fieldset>
      {value !== '' ? (
        <Field label={t('reason')} required hint={t('reasonHint')}>
          <Textarea
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            data-testid="health-reason"
          />
        </Field>
      ) : null}
    </FormModal>
  );
}
