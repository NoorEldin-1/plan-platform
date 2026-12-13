'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Textarea } from '@plan/ui';
import {
  convertIdeaAction,
  createIdeaAction,
  updateIdeaAction,
} from '../../app/(shell)/studio/content-actions';
import type { BrandRef, CampaignRef, Idea } from '../../lib/api/content';
import { useFormat } from '../../lib/use-format';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import {
  dateForColumn,
  IDEA_PAGE_SIZE,
  ideaColumn,
  shiftMonth,
  weekColumns,
} from './content-logic';
import { Pager } from './pager';
import { StudioContentTabs } from './studio-tabs';
import { useContentActions } from './use-content-actions';

export const IDEA_CHANNELS = [
  'facebook',
  'instagram',
  'linkedin',
  'tiktok',
  'x',
  'youtube',
  'threads',
  'pinterest',
  'google_business',
] as const;

type Editing = { mode: 'edit'; idea: Idea } | { mode: 'create' } | null;

export function IdeasView({
  ideas,
  total,
  page,
  month,
  brands,
  campaigns,
  brandId,
}: {
  ideas: Idea[];
  total: number;
  page: number;
  month: string;
  brands: BrandRef[];
  campaigns: CampaignRef[];
  brandId: string;
}) {
  const t = useTranslations('studioContent.ideas');
  const tc = useTranslations('studioContent.common');
  const router = useRouter();
  const pathname = usePathname();
  const { exec } = useContentActions();
  const { can } = usePermissions();
  const f = useFormat();
  const [editing, setEditing] = useState<Editing>(null);
  const [quick, setQuick] = useState('');
  const [showDiscarded, setShowDiscarded] = useState(false);
  const write = can('content.create');
  const brandName = (id: string) => brands.find((b) => b.id === id)?.name ?? '';
  const columns = weekColumns(month);

  const go = (next: { brandId?: string; month?: string; page?: number }) => {
    const sp = new URLSearchParams();
    const b = next.brandId ?? brandId;
    if (b) sp.set('brandId', b);
    sp.set('month', next.month ?? month);
    if ((next.page ?? page) > 1) sp.set('page', String(next.page ?? page));
    router.replace(`${pathname}?${sp}`);
  };

  const live = ideas.filter((i) => i.status !== 'discarded');
  const discarded = ideas.filter((i) => i.status === 'discarded');
  const inMonth = live.filter((i) => ideaColumn(i.targetDate, month) !== 'other');
  const elsewhere = live.length - inMonth.length;
  const converted = inMonth.filter((i) => i.status === 'converted').length;
  const monthLabel = f.date(`${month}-01`, { month: 'long', year: 'numeric' });
  const quickBrand = brandId || brands[0]?.id || '';

  async function quickAdd(e: FormEvent) {
    e.preventDefault();
    const title = quick.trim();
    if (!title || !quickBrand) return;
    const r = await exec(createIdeaAction({ brandId: quickBrand, title }), t('createdToast'));
    if (r.ok) setQuick('');
  }

  const cards = (list: Idea[]) =>
    list.map((idea) => (
      <Card key={idea.id} role="listitem" data-testid="idea-card">
        <h3 className="h3" style={{ margin: 0 }}>
          {idea.title}
        </h3>
        <div className="row wrap muted">
          <span>{brandName(idea.brandId)}</span>
          {idea.targetDate ? <span>{f.dateLong(idea.targetDate)}</span> : null}
        </div>
        <div className="row wrap">
          {idea.channels.map((c) => (
            <Badge key={c} tone="blue">
              {t(`channel.${c}`)}
            </Badge>
          ))}
          {idea.pillar ? <Badge>{idea.pillar}</Badge> : null}
        </div>
        {idea.description ? <p>{idea.description}</p> : null}
        <div className="row wrap" style={{ marginTop: 8 }}>
          {idea.status === 'open' && idea.canWrite ? (
            <>
              <Select
                aria-label={t('moveTo', { title: idea.title })}
                value={ideaColumn(idea.targetDate, month)}
                onChange={(col) =>
                  void exec(
                    updateIdeaAction(idea.id, idea.version, {
                      targetDate: dateForColumn(col, month),
                    }),
                    t('movedToast'),
                  )
                }
                options={[
                  { value: 'unscheduled', label: t('unscheduled') },
                  ...columns.map((c) => ({ value: c.id, label: t(`week.${c.id}`) })),
                  ...(ideaColumn(idea.targetDate, month) === 'other'
                    ? [{ value: 'other', label: t('otherMonth'), disabled: true }]
                    : []),
                ]}
              />
              <Button
                size="sm"
                variant="dark"
                onClick={async () => {
                  const r = await exec(convertIdeaAction(idea.id), t('convertedToast'), {
                    refresh: false,
                  });
                  if (r.ok) router.push(`/studio/content/${r.data.id}`);
                }}
              >
                {t('convert')}
              </Button>
              <Button size="sm" onClick={() => setEditing({ mode: 'edit', idea })}>
                {tc('edit')}
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  void exec(
                    updateIdeaAction(idea.id, idea.version, { status: 'discarded' }),
                    t('discardedToast'),
                  )
                }
              >
                {t('discard')}
              </Button>
            </>
          ) : null}
          {idea.status === 'discarded' && idea.canWrite ? (
            <Button
              size="sm"
              onClick={() =>
                void exec(
                  updateIdeaAction(idea.id, idea.version, { status: 'open' }),
                  t('reopenedToast'),
                )
              }
            >
              {t('reopen')}
            </Button>
          ) : null}
          {idea.status === 'converted' ? (
            <>
              <Badge tone="green">{t('column.converted')}</Badge>
              {idea.postId ? (
                <Link className="btn btn-sm" href={`/studio/content/${idea.postId}`}>
                  {t('openPost')}
                </Link>
              ) : null}
            </>
          ) : null}
        </div>
      </Card>
    ));

  const board: { id: string; label: string; items: Idea[] }[] = [
    {
      id: 'unscheduled',
      label: t('unscheduled'),
      items: inMonth.filter((i) => ideaColumn(i.targetDate, month) === 'unscheduled'),
    },
    ...columns.map((c) => ({
      id: c.id,
      label: t(`week.${c.id}`),
      items: inMonth.filter((i) => ideaColumn(i.targetDate, month) === c.id),
    })),
  ];

  return (
    <>
      <StudioContentTabs />
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <div className="row wrap">
          <Select
            aria-label={tc('brandFilter')}
            value={brandId}
            onChange={(v) => go({ brandId: v, page: 1 })}
            options={[
              { value: '', label: tc('allBrands') },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
          <Button
            size="sm"
            aria-label={t('previousMonth')}
            onClick={() => go({ month: shiftMonth(month, -1) })}
          >
            {'‹'}
          </Button>
          <b
            style={{ minWidth: 120, textAlign: 'center' }}
            aria-live="polite"
            data-testid="plan-month"
          >
            {monthLabel}
          </b>
          <Button
            size="sm"
            aria-label={t('nextMonth')}
            onClick={() => go({ month: shiftMonth(month, 1) })}
          >
            {'›'}
          </Button>
          <span className="muted">
            {t('summary', { count: f.num(inMonth.length), converted: f.num(converted) })}
            {elsewhere > 0 ? ` · ${t('elsewhere', { count: f.num(elsewhere) })}` : ''}
          </span>
        </div>
        {write ? (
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

      {write ? (
        <form className="row mb" onSubmit={(e) => void quickAdd(e)}>
          <Input
            aria-label={t('quickAdd')}
            placeholder={t('quickAddPlaceholder')}
            value={quick}
            maxLength={200}
            onChange={(e) => setQuick(e.target.value)}
          />
          <Button type="submit" variant="dark" disabled={!quick.trim() || !quickBrand}>
            {t('add')}
          </Button>
        </form>
      ) : null}

      {total === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" data-testid="ideas-board">
          {board.map((col) => (
            <section
              key={col.id}
              aria-labelledby={`ideas-${col.id}`}
              data-testid={`ideas-${col.id}`}
            >
              <h2 className="h3" id={`ideas-${col.id}`}>
                {col.label} <span className="muted num">{f.num(col.items.length)}</span>
              </h2>
              <div className="col" style={{ gap: 12 }} role="list">
                {cards(col.items)}
              </div>
            </section>
          ))}
        </div>
      )}

      {discarded.length > 0 ? (
        <section className="mt" aria-labelledby="ideas-discarded">
          <h2 className="h3" id="ideas-discarded">
            {t('column.discarded')} <span className="muted num">{f.num(discarded.length)}</span>{' '}
            <Button size="sm" onClick={() => setShowDiscarded(!showDiscarded)}>
              {showDiscarded ? t('hide') : t('show')}
            </Button>
          </h2>
          {showDiscarded ? (
            <div className="grid g3" role="list" data-testid="ideas-discarded">
              {cards(discarded)}
            </div>
          ) : null}
        </section>
      ) : null}
      <Pager page={page} total={total} size={IDEA_PAGE_SIZE} onPage={(p) => go({ page: p })} />

      {editing ? (
        <IdeaDialog
          editing={editing}
          brands={brands}
          campaigns={campaigns}
          defaultBrandId={brandId}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function IdeaDialog({
  editing,
  brands,
  campaigns,
  defaultBrandId,
  onClose,
}: {
  editing: NonNullable<Editing>;
  brands: BrandRef[];
  campaigns: CampaignRef[];
  defaultBrandId: string;
  onClose: () => void;
}) {
  const t = useTranslations('studioContent.ideas');
  const tc = useTranslations('studioContent.common');
  const { exec } = useContentActions();
  const current = editing.mode === 'edit' ? editing.idea : null;
  const [brand, setBrand] = useState(current?.brandId ?? (defaultBrandId || brands[0]?.id || ''));
  const [campaignId, setCampaignId] = useState(current?.campaignId ?? '');
  const [title, setTitle] = useState(current?.title ?? '');
  const [description, setDescription] = useState(current?.description ?? '');
  const [targetDate, setTargetDate] = useState(current?.targetDate ?? '');
  const [pillar, setPillar] = useState(current?.pillar ?? '');
  const [channels, setChannels] = useState<string[]>(current?.channels ?? []);
  const options = campaigns.filter((c) => c.brandId === brand);
  return (
    <FormModal
      title={current ? t('editTitle') : t('newTitle')}
      submitLabel={current ? tc('save') : tc('create')}
      valid={title.trim().length > 0 && brand !== ''}
      onClose={onClose}
      onSubmit={async () => {
        const common = {
          title: title.trim(),
          description: description.trim() || null,
          targetDate: targetDate || null,
          campaignId: campaignId || null,
          pillar: pillar.trim() || null,
          channels,
        };
        const r = await exec(
          current
            ? updateIdeaAction(current.id, current.version, common)
            : createIdeaAction({ brandId: brand, ...common }),
          current ? t('savedToast') : t('createdToast'),
        );
        return r.ok ? null : r.message;
      }}
    >
      {current ? null : (
        <Field label={tc('brand')} required>
          <Select
            value={brand}
            onChange={(v) => {
              setBrand(v);
              setCampaignId('');
            }}
            options={brands.map((b) => ({ value: b.id, label: b.name }))}
          />
        </Field>
      )}
      <Field label={tc('title')} required>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
      </Field>
      <Field label={tc('description')}>
        <Textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={4000}
          rows={3}
        />
      </Field>
      <Field label={t('targetDate')}>
        <Input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
      </Field>
      <Field label={t('pillar')} hint={t('pillarHint')}>
        <Input value={pillar} onChange={(e) => setPillar(e.target.value)} maxLength={60} />
      </Field>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend>{t('channels')}</legend>
        <div className="row wrap">
          {IDEA_CHANNELS.map((c) => (
            <label key={c} className="row" style={{ gap: 4 }}>
              <input
                type="checkbox"
                checked={channels.includes(c)}
                onChange={() =>
                  setChannels(
                    channels.includes(c) ? channels.filter((x) => x !== c) : [...channels, c],
                  )
                }
              />
              {t(`channel.${c}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <Field label={tc('campaign')}>
        <Select
          value={campaignId}
          onChange={setCampaignId}
          options={[
            { value: '', label: tc('noCampaign') },
            ...options.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </Field>
    </FormModal>
  );
}
