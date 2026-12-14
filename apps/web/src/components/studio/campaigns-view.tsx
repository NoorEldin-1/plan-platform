'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, Checkbox, EmptyState, Field, Input, Textarea } from '@plan/ui';
import { createCampaignAction, updateCampaignAction } from '../../app/(shell)/studio/actions';
import {
  CAMPAIGN_CHANNELS,
  CAMPAIGN_STATUSES,
  type Campaign,
  type CampaignChannel,
  type CampaignStatus,
} from '../../lib/api/studio';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import { useStudioActions } from './use-studio-actions';
import { DatePicker, Select } from '../controls';

type Editing = { mode: 'create' } | { mode: 'edit'; campaign: Campaign } | null;
type BrandOption = { id: string; name: string };

const TONE: Record<CampaignStatus, 'gray' | 'blue' | 'green' | 'amber' | 'red'> = {
  draft: 'gray',
  planned: 'blue',
  active: 'green',
  paused: 'amber',
  completed: 'blue',
  cancelled: 'red',
};

export function CampaignsView({
  campaigns,
  brands,
  archivedBrandIds = [],
  q,
  status,
}: {
  campaigns: Campaign[];
  brands: BrandOption[];
  /** Campaigns of these brands are shown read-only (an archived brand takes no new work). */
  archivedBrandIds?: string[];
  q: string;
  status: CampaignStatus | 'all';
}) {
  const t = useTranslations('studioAdmin.campaigns');
  const tc = useTranslations('studioAdmin.common');
  const router = useRouter();
  const pathname = usePathname();
  const { can } = usePermissions();
  const [editing, setEditing] = useState<Editing>(null);
  const [search, setSearch] = useState(q);
  const manage = can('campaign.manage');

  const go = (params: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v && v !== 'all'));
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    go({ q: search.trim(), status });
  };

  return (
    <>
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <div className="row wrap">
          <form className="search og-search" role="search" onSubmit={submitSearch}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchPlaceholder')}
            />
          </form>
          <Select
            aria-label={tc('statusFilter')}
            value={status}
            onChange={(v) => go({ q, status: v })}
            options={[
              { value: 'all', label: t('allStatuses') },
              ...CAMPAIGN_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })),
            ]}
          />
        </div>
        {manage ? (
          <Button
            variant="dark"
            icon="plus"
            disabled={brands.length === 0}
            onClick={() => setEditing({ mode: 'create' })}
          >
            {t('new')}
          </Button>
        ) : null}
      </div>

      {campaigns.length === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" role="list" aria-label={t('listLabel')}>
          {campaigns.map((c) => (
            <Card key={c.id} role="listitem" data-testid="campaign-card">
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <h3 className="h3" style={{ margin: 0 }}>
                  <Link href={`/studio/campaigns/${c.id}`}>{c.name}</Link>
                </h3>
                <Badge tone={TONE[c.status]}>{t(`status.${c.status}`)}</Badge>
              </div>
              <p className="muted">
                {c.brandName}{' '}
                {archivedBrandIds.includes(c.brandId) ? (
                  <Badge tone="gray">{t('brandArchived')}</Badge>
                ) : null}
              </p>
              {c.objective ? <p>{c.objective}</p> : null}
              <div className="row wrap muted">
                <span>
                  {c.startDate} – {c.endDate}
                </span>
                {c.budget ? (
                  <span>
                    {c.budget} {c.currency}
                  </span>
                ) : null}
                <span>{c.owner.displayName}</span>
              </div>
              {c.channels.length > 0 ? (
                <div className="row wrap" style={{ marginTop: 6 }}>
                  {c.channels.map((ch) => (
                    <Badge key={ch}>{t.has(`channel.${ch}`) ? t(`channel.${ch}`) : ch}</Badge>
                  ))}
                </div>
              ) : null}
              {manage ? (
                <div className="row wrap" style={{ marginTop: 8 }}>
                  <Button size="sm" onClick={() => setEditing({ mode: 'edit', campaign: c })}>
                    {tc('edit')}
                  </Button>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      {editing ? (
        <CampaignDialog editing={editing} brands={brands} onClose={() => setEditing(null)} />
      ) : null}
    </>
  );
}

function CampaignDialog({
  editing,
  brands,
  onClose,
}: {
  editing: NonNullable<Editing>;
  brands: BrandOption[];
  onClose: () => void;
}) {
  const t = useTranslations('studioAdmin.campaigns');
  const tc = useTranslations('studioAdmin.common');
  const { exec } = useStudioActions();
  const current = editing.mode === 'edit' ? editing.campaign : null;
  const [brandId, setBrandId] = useState(current?.brandId ?? brands[0]?.id ?? '');
  const [name, setName] = useState(current?.name ?? '');
  const [objective, setObjective] = useState(current?.objective ?? '');
  const [status, setStatus] = useState<CampaignStatus>(current?.status ?? 'draft');
  const [startDate, setStartDate] = useState(current?.startDate ?? '');
  const [endDate, setEndDate] = useState(current?.endDate ?? '');
  const [budget, setBudget] = useState(current?.budget ?? '');
  const [currency, setCurrency] = useState(current?.currency ?? '');
  const [channels, setChannels] = useState<string[]>(current?.channels ?? []);
  const [kpis, setKpis] = useState((current?.kpis ?? []).map((k) => k.name).join(', '));

  const budgetText = budget.trim() === '' ? null : budget.trim();
  const datesBad = endDate !== '' && startDate !== '' && endDate < startDate;
  const valid =
    name.trim().length > 0 &&
    brandId !== '' &&
    startDate !== '' &&
    endDate !== '' &&
    !datesBad &&
    (budgetText === null || /^\d{1,16}(\.\d{1,2})?$/.test(budgetText)) &&
    (budgetText === null || /^[A-Za-z]{3}$/.test(currency.trim()));

  return (
    <FormModal
      title={current ? t('editTitle') : t('newTitle')}
      submitLabel={current ? tc('save') : tc('create')}
      valid={valid}
      width="560px"
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          brandId,
          name: name.trim(),
          objective: objective.trim() || null,
          status,
          startDate,
          endDate,
          budget: budgetText,
          currency: budgetText === null ? null : currency.trim().toUpperCase(),
          channels: channels as CampaignChannel[],
          // existing targets are kept; the field edits the KPI names only
          kpis: kpis
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((n) => current?.kpis.find((k) => k.name === n) ?? { name: n }),
        };
        const r = await exec(
          current
            ? updateCampaignAction(current.id, current.version, body)
            : createCampaignAction(body),
          current ? t('savedToast') : t('createdToast'),
        );
        return r.ok ? null : r.message;
      }}
    >
      <Field label={t('brand')} required>
        <Select
          value={brandId}
          onChange={setBrandId}
          options={brands.map((b) => ({ value: b.id, label: b.name }))}
        />
      </Field>
      <Field label={tc('name')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
      </Field>
      <Field label={t('objective')}>
        <Textarea
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          maxLength={4000}
          rows={2}
        />
      </Field>
      <Field label={tc('status')}>
        <Select
          value={status}
          onChange={(v) => setStatus(v as CampaignStatus)}
          options={CAMPAIGN_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
        />
      </Field>
      <div className="row wrap">
        <Field label={t('startDate')} required>
          <DatePicker value={startDate} onChange={setStartDate} clearable={false} />
        </Field>
        <Field label={t('endDate')} required error={datesBad ? t('endBeforeStart') : undefined}>
          <DatePicker
            value={endDate}
            min={startDate || undefined}
            onChange={setEndDate}
            clearable={false}
          />
        </Field>
      </div>
      <div className="row wrap">
        <Field label={t('budget')}>
          <Input
            inputMode="decimal"
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            maxLength={16}
          />
        </Field>
        <Field label={t('currency')} hint={t('currencyHint')}>
          <Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} />
        </Field>
      </div>
      <fieldset className="col" style={{ border: 0, padding: 0, margin: 0, gap: 6 }}>
        <legend>{t('channels')}</legend>
        {CAMPAIGN_CHANNELS.map((ch) => (
          <Checkbox
            key={ch}
            label={t(`channel.${ch}`)}
            checked={channels.includes(ch)}
            onChange={(e) =>
              setChannels((cur) => (e.target.checked ? [...cur, ch] : cur.filter((x) => x !== ch)))
            }
          />
        ))}
      </fieldset>
      <Field label={t('kpis')} hint={t('kpisHint')}>
        <Input value={kpis} onChange={(e) => setKpis(e.target.value)} />
      </Field>
    </FormModal>
  );
}
