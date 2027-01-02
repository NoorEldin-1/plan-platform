'use client';

import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import type { FeatureFlagKey } from '@plan/types';
import { Badge, Button, Card, Field, Input, Switch, useConfirm } from '@plan/ui';
import {
  putAiPolicyAction,
  setFlagAction,
  updateSettingsAction,
} from '../../app/(shell)/admin/settings/actions';
import type {
  AiPolicyState,
  AiPolicyValues,
  AiUsageSummary,
  FeatureFlagInfo,
  RedactionPattern,
  TenantSettings,
} from '../../lib/api/admin';
import { microsToUsd, parseBudget, usdToMicros } from '../../lib/api/admin';
import { useFormat } from '../../lib/use-format';
import { useOrgActions } from '../organization/use-org-actions';
import { Select } from '../controls';

/** Message keys cannot contain dots: `ai.external_providers` is `ai_external_providers`. */
const msgKey = (k: string): string => k.replace(/\./g, '_');
const NONE = '__none';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The org settings card (`settings.manage`). Digest hour and guest invites are stored; no module enforces them yet. */
export function OrgSettingsCard({ settings }: { settings: TenantSettings }) {
  const t = useTranslations('adminSettings.org');
  const { exec } = useOrgActions();
  const confirm = useConfirm();
  const [email, setEmail] = useState(settings.supportEmail ?? '');
  const [hour, setHour] = useState(String(settings.notificationDigestHour));
  const [guests, setGuests] = useState(settings.allowGuestInvites);
  const [keep, setKeep] = useState(settings.chatRetentionDays?.toString() ?? '');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; hour?: string; keep?: string }>({});

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: { email?: string; hour?: string; keep?: string } = {};
    const trimmed = email.trim();
    if (trimmed !== '' && (trimmed.length > 254 || !EMAIL.test(trimmed)))
      next.email = t('emailInvalid');
    const h = Number(hour);
    if (!/^\d{1,2}$/.test(hour.trim()) || h > 23) next.hour = t('hourInvalid');
    const days = keep.trim() === '' ? null : Number(keep);
    if (days !== null && (!/^\d{2,4}$/.test(keep.trim()) || days < 30 || days > 3650))
      next.keep = t('chatKeepInvalid');
    setErrors(next);
    if (next.email || next.hour || next.keep) return;
    if (days !== null && days < (settings.chatRetentionDays ?? Infinity)) {
      const ok = await confirm({
        title: t('chatKeepTitle', { count: days }),
        text: t('chatKeepText'),
        confirmLabel: t('save'),
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    await exec(
      updateSettingsAction({
        expectedVersion: settings.version,
        supportEmail: trimmed === '' ? null : trimmed,
        notificationDigestHour: h,
        allowGuestInvites: guests,
        chatRetentionDays: days,
      }),
      t('saved'),
    );
    setBusy(false);
  }

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="org-settings">
      <form className="col" style={{ gap: 14 }} onSubmit={submit} noValidate>
        <Field label={t('supportEmail')} hint={t('supportEmailHint')} error={errors.email}>
          <Input
            type="email"
            value={email}
            maxLength={254}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label={t('digestHour')} hint={t('digestHourHint')} error={errors.hour}>
          <Input
            inputMode="numeric"
            value={hour}
            maxLength={2}
            onChange={(e) => setHour(e.target.value)}
          />
        </Field>
        <Field label={t('chatKeep')} hint={t('chatKeepHint')} error={errors.keep}>
          <Input
            inputMode="numeric"
            value={keep}
            maxLength={4}
            onChange={(e) => setKeep(e.target.value)}
          />
        </Field>
        <Switch
          label={t('allowGuests')}
          checked={guests}
          onChange={(e) => setGuests(e.target.checked)}
        />
        <p className="muted">{t('allowGuestsHint')}</p>
        <div className="row">
          <Button type="submit" variant="dark" loading={busy}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Feature flag switches (`settings.manage`). Switching one asks for confirmation first. */
export function FeatureFlagsCard({ flags }: { flags: FeatureFlagInfo[] }) {
  const t = useTranslations('adminSettings.flags');
  const tf = useTranslations('featureFlags');
  const confirm = useConfirm();
  const { exec } = useOrgActions();
  const [pending, setPending] = useState<FeatureFlagKey | null>(null);

  async function toggle(flag: FeatureFlagInfo, value: boolean | null) {
    const label = tf(`${msgKey(flag.key)}.label`);
    const ok = await confirm({
      title:
        value === null
          ? t('confirmResetTitle', { name: label })
          : value
            ? t('confirmOnTitle', { name: label })
            : t('confirmOffTitle', { name: label }),
      text: value === false ? t('confirmOffText') : t('confirmText'),
      confirmLabel: t('confirmLabel'),
      danger: value === false,
    });
    if (!ok) return;
    setPending(flag.key);
    await exec(setFlagAction(flag.key, value), t('saved'));
    setPending(null);
  }

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="feature-flags">
      <ul className="col" style={{ gap: 14, listStyle: 'none', padding: 0, margin: 0 }}>
        {flags.map((f) => (
          <li
            key={f.key}
            className="row wrap"
            style={{ justifyContent: 'space-between', gap: 12 }}
            data-flag={f.key}
          >
            <div className="col" style={{ gap: 2 }}>
              <strong>{tf(`${msgKey(f.key)}.label`)}</strong>
              <span className="muted">{tf(`${msgKey(f.key)}.description`)}</span>
              <span className="row" style={{ gap: 6 }}>
                <Badge tone={f.overridden ? 'violet' : 'gray'}>
                  {f.overridden ? t('overridden') : t('platformDefault')}
                </Badge>
                {f.overridden ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => void toggle(f, null)}
                  >
                    {t('reset', { state: f.defaultEnabled ? t('on') : t('off') })}
                  </Button>
                ) : null}
              </span>
            </div>
            <Switch
              label={tf(`${msgKey(f.key)}.label`)}
              checked={f.enabled}
              disabled={pending !== null}
              onChange={(e) => void toggle(f, e.target.checked)}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}

type PolicyErrors = Partial<
  Record<
    'tokenBudget' | 'costBudget' | 'retention' | 'patterns' | 'defaultProvider' | 'form',
    string
  >
>;

/** The AI policy form (`ai.manage_policy`), backed by the 4.3 API. Reachable while the `ai` flag is off. */
export function AiPolicyCard({
  state,
  usage,
}: {
  state: AiPolicyState;
  usage: AiUsageSummary | null;
}) {
  const t = useTranslations('adminSettings.ai');
  const f = useFormat();
  const { exec } = useOrgActions();
  const p = state.policy;
  const [providers, setProviders] = useState<string[]>(p.allowedProviders);
  const [models, setModels] = useState<string[]>(p.allowedModels);
  const [external, setExternal] = useState(p.externalProvidersAllowed);
  const [defProvider, setDefProvider] = useState(p.defaultProvider ?? '');
  const [defModel, setDefModel] = useState(p.defaultModel ?? '');
  const [tokenBudget, setTokenBudget] = useState(p.monthlyTokenBudget?.toString() ?? '');
  const [costBudget, setCostBudget] = useState(microsToUsd(p.monthlyCostBudgetMicros));
  const [retention, setRetention] = useState(String(p.retentionDays));
  const [emails, setEmails] = useState(p.redaction.emails);
  const [phones, setPhones] = useState(p.redaction.phones);
  const [tokens, setTokens] = useState(p.redaction.tokens);
  const [patterns, setPatterns] = useState<RedactionPattern[]>(p.redaction.customPatterns);
  const [errors, setErrors] = useState<PolicyErrors>({});
  const [busy, setBusy] = useState(false);

  const toggle = (list: string[], set: (v: string[]) => void, v: string) =>
    set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: PolicyErrors = {};
    const tb = parseBudget(tokenBudget);
    const cb = usdToMicros(costBudget);
    if (tb === undefined) next.tokenBudget = t('budgetInvalid');
    if (cb === undefined) next.costBudget = t('costBudgetInvalid');
    const r = Number(retention);
    if (!/^\d{1,4}$/.test(retention.trim()) || r > 3650) next.retention = t('retentionInvalid');
    const names = patterns.map((x) => x.name.trim().toLowerCase());
    if (
      patterns.some((x) => x.name.trim() === '' || x.pattern === '') ||
      new Set(names).size !== names.length
    )
      next.patterns = t('patternsInvalid');
    if (defProvider && providers.length > 0 && !providers.includes(defProvider))
      next.defaultProvider = t('defaultProviderInvalid');
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const values: AiPolicyValues = {
      allowedProviders: providers,
      allowedModels: models,
      externalProvidersAllowed: external,
      defaultProvider: defProvider || null,
      defaultModel: defModel || null,
      monthlyTokenBudget: tb ?? null,
      monthlyCostBudgetMicros: cb ?? null,
      retentionDays: r,
      redaction: {
        emails,
        phones,
        tokens,
        customPatterns: patterns.map((x) => ({ name: x.name.trim(), pattern: x.pattern })),
      },
    };
    setBusy(true);
    const res = await exec(putAiPolicyAction(state.version, values), t('saved'));
    if (!res.ok) {
      const d = res.error.details as { field?: string } | undefined;
      const field = d?.field ?? '';
      setErrors(
        field.startsWith('redaction.customPatterns')
          ? { patterns: res.message ?? t('patternsInvalid') }
          : field === 'defaultProvider'
            ? { defaultProvider: res.message ?? t('defaultProviderInvalid') }
            : { form: res.message ?? t('failed') },
      );
    } else setErrors({});
    setBusy(false);
  }

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="ai-policy">
      <form className="col" style={{ gap: 16 }} onSubmit={submit} noValidate>
        {errors.form ? (
          <div className="banner danger" role="alert">
            {errors.form}
          </div>
        ) : null}
        {usage ? (
          <p className="muted" data-testid="ai-usage">
            {t('usage', {
              tokens: f.num(usage.tokensUsed),
              budget:
                usage.monthlyTokenBudget === null
                  ? t('unlimited')
                  : f.num(usage.monthlyTokenBudget),
            })}{' '}
            {t('usageCost', {
              cost: f.money(usage.costMicrosUsed / 1_000_000),
              budget:
                usage.monthlyCostBudgetMicros === null
                  ? t('unlimited')
                  : f.money(usage.monthlyCostBudgetMicros / 1_000_000),
            })}
          </p>
        ) : null}
        <fieldset className="col" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
          <legend className="label">{t('providers')}</legend>
          <p className="muted">{t('providersHint')}</p>
          {state.providers.map((pr) => (
            <div key={pr.id} className="col" style={{ gap: 6 }}>
              <Switch
                label={`${pr.id} (${t(pr.kind === 'local' ? 'kindLocal' : 'kindExternal')})`}
                checked={providers.includes(pr.id)}
                onChange={() => toggle(providers, setProviders, pr.id)}
              />
              {pr.chatModels.map((m) => (
                <div key={m} style={{ paddingInlineStart: 28 }}>
                  <Switch
                    label={m}
                    checked={models.includes(m)}
                    onChange={() => toggle(models, setModels, m)}
                  />
                </div>
              ))}
            </div>
          ))}
          <p className="muted">{t('modelsHint')}</p>
        </fieldset>
        <Switch
          label={t('external')}
          checked={external}
          onChange={(e) => setExternal(e.target.checked)}
        />
        <p className="muted">{t('externalHint')}</p>
        <div className="row wrap" style={{ gap: 14 }}>
          <Field label={t('defaultProvider')} error={errors.defaultProvider}>
            <Select
              value={defProvider || NONE}
              onChange={(v) => setDefProvider(v === NONE ? '' : v)}
              options={[
                { value: NONE, label: t('platformChoice') },
                ...state.providers.map((pr) => ({ value: pr.id, label: pr.id })),
              ]}
            />
          </Field>
          <Field label={t('defaultModel')}>
            <Select
              value={defModel || NONE}
              onChange={(v) => setDefModel(v === NONE ? '' : v)}
              options={[
                { value: NONE, label: t('platformChoice') },
                ...[...new Set(state.providers.flatMap((pr) => pr.chatModels))].map((m) => ({
                  value: m,
                  label: m,
                })),
              ]}
            />
          </Field>
        </div>
        <div className="row wrap" style={{ gap: 14 }}>
          <Field label={t('tokenBudget')} hint={t('budgetHint')} error={errors.tokenBudget}>
            <Input
              inputMode="numeric"
              value={tokenBudget}
              onChange={(e) => setTokenBudget(e.target.value)}
            />
          </Field>
          <Field label={t('costBudget')} hint={t('costBudgetHint')} error={errors.costBudget}>
            <Input
              inputMode="decimal"
              value={costBudget}
              onChange={(e) => setCostBudget(e.target.value)}
            />
          </Field>
          <Field label={t('retention')} hint={t('retentionHint')} error={errors.retention}>
            <Input
              inputMode="numeric"
              value={retention}
              onChange={(e) => setRetention(e.target.value)}
            />
          </Field>
        </div>
        <fieldset className="col" style={{ gap: 8, border: 0, padding: 0, margin: 0 }}>
          <legend className="label">{t('redaction')}</legend>
          <Switch
            label={t('redactEmails')}
            checked={emails}
            onChange={(e) => setEmails(e.target.checked)}
          />
          <Switch
            label={t('redactPhones')}
            checked={phones}
            onChange={(e) => setPhones(e.target.checked)}
          />
          <Switch
            label={t('redactTokens')}
            checked={tokens}
            onChange={(e) => setTokens(e.target.checked)}
          />
          {patterns.map((pt, i) => (
            <div key={i} className="row wrap" style={{ gap: 8 }}>
              <Input
                aria-label={t('patternName')}
                placeholder={t('patternName')}
                value={pt.name}
                maxLength={40}
                onChange={(e) =>
                  setPatterns(
                    patterns.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                  )
                }
              />
              <Input
                aria-label={t('patternRegex')}
                placeholder={t('patternRegex')}
                value={pt.pattern}
                maxLength={200}
                onChange={(e) =>
                  setPatterns(
                    patterns.map((x, j) => (j === i ? { ...x, pattern: e.target.value } : x)),
                  )
                }
              />
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('removePatternNamed', { name: pt.name.trim() || String(i + 1) })}
                onClick={() => setPatterns(patterns.filter((_, j) => j !== i))}
              >
                {t('removePattern')}
              </Button>
            </div>
          ))}
          {errors.patterns ? (
            <div className="error-text" role="alert">
              {errors.patterns}
            </div>
          ) : null}
          <div className="row">
            <Button
              size="sm"
              disabled={patterns.length >= 20}
              onClick={() => setPatterns([...patterns, { name: '', pattern: '' }])}
            >
              {t('addPattern')}
            </Button>
          </div>
        </fieldset>
        <div className="row">
          <Button type="submit" variant="dark" loading={busy}>
            {t('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
