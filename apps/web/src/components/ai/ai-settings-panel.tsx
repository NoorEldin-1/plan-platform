'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Icon, Progress } from '@plan/ui';
import type { AiPolicyState, AiUsageSummary } from '../../lib/api/admin';
import { useFormat } from '../../lib/use-format';

export interface AiPolicyView {
  state: AiPolicyState;
  usage: AiUsageSummary | null;
}

/**
 * The organization's AI settings next to the assistant (reference "AI settings" card): people who manage the policy
 * see provider, models, budget, redaction and retention at a glance; everyone else sees who can change them. The
 * policy itself is edited on the admin settings page (one form, one audit trail).
 */
export function AiSettingsCard({ policy }: { policy: AiPolicyView | null }) {
  const t = useTranslations('ai.settings');
  const f = useFormat();
  const p = policy?.state.policy;
  const budget = policy?.usage?.monthlyTokenBudget ?? p?.monthlyTokenBudget ?? null;
  const used = policy?.usage?.tokensUsed ?? 0;
  const pct = budget ? used / budget : 0;
  const costBudget = policy?.usage?.monthlyCostBudgetMicros ?? p?.monthlyCostBudgetMicros ?? null;
  const costUsed = policy?.usage?.costMicrosUsed ?? 0;
  const masked = p
    ? ([
        p.redaction.emails ? t('redactEmails') : null,
        p.redaction.phones ? t('redactPhones') : null,
        p.redaction.tokens ? t('redactSecrets') : null,
        ...p.redaction.customPatterns.map((x) => x.name),
      ].filter(Boolean) as string[])
    : [];
  return (
    <section className="card" aria-labelledby="ai-settings-h" data-testid="ai-settings">
      <div className="card-head">
        <div>
          <h2 className="h3" id="ai-settings-h">
            {t('title')}
          </h2>
          <div className="sub">{t('sub')}</div>
        </div>
        <Icon name="settings" size={18} />
      </div>
      {!p ? (
        <div className="banner info">
          <Icon name="lock" size={16} />
          <div>{t('readOnly')}</div>
        </div>
      ) : (
        <div className="col" style={{ gap: 14 }}>
          <dl className="ai-meta">
            <dt>{t('provider')}</dt>
            <dd>
              {p.defaultProvider ?? t('platformDefault')}
              <div className="hint">
                {p.externalProvidersAllowed ? t('externalAllowed') : t('localOnly')}
              </div>
            </dd>
            <dt>{t('models')}</dt>
            <dd>{p.allowedModels.length > 0 ? p.allowedModels.join(', ') : t('allModels')}</dd>
            <dt>{t('redaction')}</dt>
            <dd>
              {masked.length > 0 ? masked.join(', ') : t('redactNone')}
              <div className="hint">{t('redactHint')}</div>
            </dd>
            <dt>{t('retention')}</dt>
            <dd>
              {p.retentionDays === 0
                ? t('retentionNone')
                : t('retentionDays', { n: p.retentionDays })}
            </dd>
          </dl>
          <div>
            <div className="label">{t('budget')}</div>
            <div className="row between" style={{ fontSize: 13 }}>
              <span className="num">
                <b>{f.num(used)}</b> / {budget === null ? t('unlimited') : f.num(budget)}
              </span>
              {budget ? (
                <span className={pct >= 0.8 ? 'ai-warn' : 'muted'}>{f.pct(pct)}</span>
              ) : null}
            </div>
            {budget ? (
              <Progress
                value={pct}
                brand={pct < 0.8}
                label={t('budgetUsed')}
                className={pct >= 0.8 ? 'ai-budget-warn' : undefined}
              />
            ) : null}
            <div className="label" style={{ marginTop: 10 }}>
              {t('costBudget')}
            </div>
            <div className="row between" style={{ fontSize: 13 }} data-testid="ai-cost-budget">
              <span className="num">
                <b>{f.money(costUsed / 1_000_000)}</b> /{' '}
                {costBudget === null ? t('unlimited') : f.money(costBudget / 1_000_000)}
              </span>
              {costBudget ? (
                <span className={costUsed / costBudget >= 0.8 ? 'ai-warn' : 'muted'}>
                  {f.pct(costUsed / costBudget)}
                </span>
              ) : null}
            </div>
            <div className="hint">{t('budgetHint')}</div>
          </div>
          <Link className="btn btn-dark" href="/admin/settings" data-testid="ai-manage-link">
            {t('manage')}
          </Link>
        </div>
      )}
    </section>
  );
}

/** Reference "Safety model" card: what the assistant can and cannot do. */
export function SafetyCard() {
  const t = useTranslations('ai.safety');
  return (
    <section className="card inset" aria-labelledby="ai-safety-h">
      <div className="eyebrow" id="ai-safety-h">
        {t('title')}
      </div>
      <ul className="ai-bullets">
        <li>{t('proposals')}</li>
        <li>{t('human')}</li>
        <li>{t('audit')}</li>
        <li>{t('scope')}</li>
      </ul>
    </section>
  );
}
