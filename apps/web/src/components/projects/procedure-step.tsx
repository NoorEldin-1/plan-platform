'use client';

import { useLocale, useTranslations } from 'next-intl';
import { ALLOWED_MERGES, ROLE_KEYS, type RoleKey } from '@plan/validation';
import { Badge, Field, Icon, Input, Switch, Textarea } from '@plan/ui';
import { Select } from '../controls';
import type { ProcedureTemplateSummary, RoleDefault } from '../../lib/api/procedures';
import type { CreateProjectProcedureBody } from '../../lib/api/projects';

export interface ProcedureDraft {
  brief: string;
  templateId: string;
  chosenReason: string;
  /** `m:<membershipId>` / `t:<teamId>` / '' per role. */
  roles: Record<RoleKey, string>;
  merges: Record<string, { on: boolean; reason: string }>;
  hybridCode: string;
  recommendationId: string;
}

export interface HolderOption {
  id: string;
  label: string;
}

const mergeKey = (m: { from: string; to: string }) => `${m.from}>${m.to}`;
const encode = (r: Pick<RoleDefault, 'membershipId' | 'teamId'>): string =>
  r.membershipId ? `m:${r.membershipId}` : r.teamId ? `t:${r.teamId}` : '';

/** `creatorId`: the project owner role starts with the person creating the project when it has no default. */
export function initialProcedureDraft(defaults: RoleDefault[], creatorId = ''): ProcedureDraft {
  const roles = Object.fromEntries(ROLE_KEYS.map((r) => [r, ''])) as Record<RoleKey, string>;
  for (const d of defaults) roles[d.role] = encode(d);
  if (!roles.project_owner && creatorId) roles.project_owner = `m:${creatorId}`;
  return {
    brief: '',
    templateId: '',
    chosenReason: '',
    roles,
    merges: Object.fromEntries(ALLOWED_MERGES.map((m) => [mergeKey(m), { on: false, reason: '' }])),
    hybridCode: '',
    recommendationId: '',
  };
}

/** Problems that stop creation ('' = none), keyed by field. */
export function procedureErrors(d: ProcedureDraft): {
  template: string;
  reason: string;
  merge: string;
} {
  return {
    template: d.templateId ? '' : 'template',
    reason: d.chosenReason.trim().length >= 3 ? '' : 'reason',
    merge: Object.values(d.merges).some((m) => m.on && m.reason.trim().length < 3) ? 'merge' : '',
  };
}

export function procedureBody(d: ProcedureDraft): CreateProjectProcedureBody {
  return {
    templateId: d.templateId,
    ...(d.recommendationId ? { recommendationId: d.recommendationId } : {}),
    chosenReason: d.chosenReason.trim(),
    roles: ROLE_KEYS.map((role) => {
      const v = d.roles[role] ?? '';
      return {
        role,
        membershipId: v.startsWith('m:') ? v.slice(2) : null,
        teamId: v.startsWith('t:') ? v.slice(2) : null,
      };
    }),
    tailoring: ALLOWED_MERGES.filter((m) => d.merges[mergeKey(m)]?.on).map((m) => ({
      action: { kind: 'merge' as const, from: m.from, to: m.to },
      reason: d.merges[mergeKey(m)]!.reason.trim(),
    })),
    hybridCodes: d.hybridCode ? [d.hybridCode] : [],
  };
}

/**
 * New-project wizard step "Delivery procedure": the brief, the template choice with its reason, the role
 * holders (prefilled from the organization defaults) and the allowed tailoring (merges with a reason, a hybrid
 * second template). The ranking (`children`, Task 6) sits between the brief and the template cards.
 */
export function ProcedureStep({
  draft,
  onChange,
  templates,
  members,
  teams,
  touched,
  ranking,
}: {
  draft: ProcedureDraft;
  onChange: (patch: Partial<ProcedureDraft>) => void;
  templates: ProcedureTemplateSummary[];
  members: HolderOption[];
  teams: HolderOption[];
  touched: boolean;
  ranking?: React.ReactNode;
}) {
  const t = useTranslations('procedures.wizard');
  const tr = useTranslations('procedures.roles');
  const ar = useLocale() === 'ar';
  const errs = procedureErrors(draft);
  const holderOptions = [
    ...members.map((m) => ({ value: `m:${m.id}`, label: `${tr('member')}: ${m.label}` })),
    ...teams.map((x) => ({ value: `t:${x.id}`, label: `${tr('team')}: ${x.label}` })),
  ];
  const chosen = templates.find((x) => x.id === draft.templateId);

  return (
    <div className="col" style={{ gap: 18 }} data-testid="procedure-step">
      <Field label={t('brief')} hint={t('briefHint')}>
        <Textarea
          value={draft.brief}
          rows={4}
          maxLength={8000}
          onChange={(e) => onChange({ brief: e.target.value })}
          data-testid="procedure-brief"
        />
      </Field>
      {ranking}
      <fieldset className="pj-fs">
        <legend>{t('template')}</legend>
        <div className="grid g2 pj-tpls" role="radiogroup" aria-label={t('template')}>
          {templates.map((x) => (
            <button
              key={x.id}
              type="button"
              role="radio"
              aria-checked={draft.templateId === x.id}
              className="pj-tpl"
              data-testid="procedure-option"
              data-code={x.code}
              onClick={() => onChange({ templateId: x.id })}
            >
              <span className="pj-tplico">
                <Icon name="layers" size={20} />
              </span>
              <span>
                <b>
                  {x.code} · {ar ? x.nameAr : x.name}
                </b>
                <span className="muted">{(ar && x.descriptionAr) || x.description}</span>
              </span>
              {draft.templateId === x.id ? (
                <Icon name="check" size={16} className="pj-tplck" />
              ) : null}
            </button>
          ))}
        </div>
        {touched && errs.template ? <div className="error-text">{t('errors.template')}</div> : null}
      </fieldset>
      <Field
        label={t('reason')}
        hint={t('reasonHint')}
        required
        error={touched && errs.reason ? t('errors.reason') : undefined}
      >
        <Input
          value={draft.chosenReason}
          maxLength={1000}
          onChange={(e) => onChange({ chosenReason: e.target.value })}
          data-testid="procedure-reason"
        />
      </Field>

      <fieldset className="pj-fs">
        <legend>{t('roles')}</legend>
        <p className="muted">{t('rolesHint')}</p>
        <div className="form-grid">
          {ROLE_KEYS.map((role) => (
            <Field key={role} label={tr(role)}>
              <Select
                value={draft.roles[role] ?? ''}
                emptyOption={tr('none')}
                onChange={(v) => onChange({ roles: { ...draft.roles, [role]: v } })}
                options={holderOptions}
                testId={`procedure-role-${role}`}
              />
            </Field>
          ))}
        </div>
      </fieldset>

      <fieldset className="pj-fs">
        <legend>{t('tailoring')}</legend>
        <p className="muted">{t('tailoringHint')}</p>
        {ALLOWED_MERGES.map((m) => {
          const k = mergeKey(m);
          const v = draft.merges[k] ?? { on: false, reason: '' };
          return (
            <div key={k} className="col mb" style={{ gap: 8 }}>
              <Switch
                label={t(`merge.${m.from}`)}
                checked={v.on}
                onChange={(e) =>
                  onChange({ merges: { ...draft.merges, [k]: { ...v, on: e.target.checked } } })
                }
                data-testid={`procedure-merge-${m.from}`}
              />
              {v.on ? (
                <Field
                  label={t('mergeReason')}
                  required
                  error={
                    touched && v.reason.trim().length < 3 ? t('errors.mergeReason') : undefined
                  }
                >
                  <Input
                    value={v.reason}
                    maxLength={1000}
                    onChange={(e) =>
                      onChange({
                        merges: { ...draft.merges, [k]: { ...v, reason: e.target.value } },
                      })
                    }
                    data-testid={`procedure-merge-${m.from}-reason`}
                  />
                </Field>
              ) : null}
            </div>
          );
        })}
        <Field label={t('hybrid')} hint={t('hybridHint')}>
          <Select
            value={draft.hybridCode}
            emptyOption={t('hybridNone')}
            onChange={(v) => onChange({ hybridCode: v })}
            options={templates
              .filter((x) => x.builtIn && x.id !== draft.templateId && x.code !== 'MASTER')
              .map((x) => ({ value: x.code, label: `${x.code} · ${ar ? x.nameAr : x.name}` }))}
            testId="procedure-hybrid"
          />
        </Field>
      </fieldset>
      {chosen ? (
        <p className="muted" data-testid="procedure-chosen">
          <Badge tone="blue">{chosen.code}</Badge>{' '}
          {t('versionLock', { version: chosen.latestVersion })}
        </p>
      ) : null}
    </div>
  );
}
