'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Select } from '@plan/ui';
import { createPostAction } from '../../app/(shell)/studio/content-actions';
import {
  CONTENT_STATUSES,
  type BrandRef,
  type CampaignRef,
  type ContentStatus,
  type PostSummary,
} from '../../lib/api/content';
import { useFormat } from '../../lib/use-format';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import { paginate } from './content-logic';
import { StudioContentTabs } from './studio-tabs';
import { useContentActions } from './use-content-actions';

export const statusTone = (s: ContentStatus): 'gray' | 'blue' | 'green' | 'amber' | 'red' =>
  s === 'approved' || s === 'published'
    ? 'green'
    : s === 'in_review' || s === 'scheduled' || s === 'publishing'
      ? 'blue'
      : s === 'changes_requested'
        ? 'amber'
        : s === 'failed' || s === 'cancelled'
          ? 'red'
          : 'gray';

export function StatusBadge({ status }: { status: ContentStatus }) {
  const t = useTranslations('studioContent.status');
  return (
    <Badge tone={statusTone(status)} data-testid="post-status">
      {t(status)}
    </Badge>
  );
}

export interface ContentFilters {
  brandId: string;
  campaignId: string;
  status: string;
  q: string;
  page: number;
}

export function ContentListView({
  posts,
  brands,
  campaigns,
  filters,
}: {
  posts: PostSummary[];
  brands: BrandRef[];
  campaigns: CampaignRef[];
  filters: ContentFilters;
}) {
  const t = useTranslations('studioContent.list');
  const tc = useTranslations('studioContent.common');
  const ts = useTranslations('studioContent.status');
  const router = useRouter();
  const pathname = usePathname();
  const { can } = usePermissions();
  const f = useFormat();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(filters.q);
  const view = paginate(posts, filters.page);
  const brandName = (id: string) => brands.find((b) => b.id === id)?.name ?? '';
  const visibleCampaigns = filters.brandId
    ? campaigns.filter((c) => c.brandId === filters.brandId)
    : campaigns;

  const go = (next: Partial<ContentFilters>) => {
    const merged = { ...filters, page: 1, ...next };
    const sp = new URLSearchParams();
    if (merged.brandId) sp.set('brandId', merged.brandId);
    if (merged.campaignId) sp.set('campaignId', merged.campaignId);
    if (merged.status && merged.status !== 'all') sp.set('status', merged.status);
    if (merged.q) sp.set('q', merged.q);
    if (merged.page > 1) sp.set('page', String(merged.page));
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    go({ q: search.trim() });
  };

  return (
    <>
      <StudioContentTabs />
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
            aria-label={tc('brandFilter')}
            value={filters.brandId}
            onChange={(v) => go({ brandId: v, campaignId: '' })}
            options={[
              { value: '', label: tc('allBrands') },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
          <Select
            aria-label={t('campaignFilter')}
            value={filters.campaignId}
            onChange={(v) => go({ campaignId: v })}
            options={[
              { value: '', label: t('allCampaigns') },
              ...visibleCampaigns.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
          <Select
            aria-label={tc('statusFilter')}
            value={filters.status}
            onChange={(v) => go({ status: v })}
            options={[
              { value: 'all', label: t('allStatuses') },
              ...CONTENT_STATUSES.map((s) => ({ value: s, label: ts(s) })),
            ]}
          />
        </div>
        {can('content.create') ? (
          <Button
            variant="dark"
            icon="plus"
            disabled={brands.length === 0}
            onClick={() => setCreating(true)}
          >
            {t('new')}
          </Button>
        ) : null}
      </div>

      {posts.length === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <>
          <div className="col" style={{ gap: 12 }} role="list" aria-label={t('listLabel')}>
            {view.rows.map((p) => (
              <Card key={p.id} role="listitem" data-testid="post-card">
                <div className="row wrap" style={{ justifyContent: 'space-between' }}>
                  <h3 className="h3" style={{ margin: 0 }}>
                    <Link href={`/studio/content/${p.id}`}>{p.title}</Link>
                  </h3>
                  <StatusBadge status={p.status} />
                </div>
                <div className="row wrap muted">
                  <span>{brandName(p.brandId)}</span>
                  <span>{t('targets', { count: p.targets.length })}</span>
                  <span>{f.dateLong(p.updatedAt)}</span>
                </div>
              </Card>
            ))}
          </div>
          <nav className="row mt" aria-label={t('pagination')} style={{ justifyContent: 'center' }}>
            <Button size="sm" disabled={view.page <= 1} onClick={() => go({ page: view.page - 1 })}>
              {tc('previous')}
            </Button>
            <span className="muted" aria-live="polite">
              {t('pageOf', { page: f.num(view.page), pages: f.num(view.pages) })}
            </span>
            <Button
              size="sm"
              disabled={view.page >= view.pages}
              onClick={() => go({ page: view.page + 1 })}
            >
              {tc('next')}
            </Button>
          </nav>
        </>
      )}

      {creating ? (
        <NewPostDialog
          brands={brands}
          campaigns={campaigns}
          defaultBrandId={filters.brandId}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}

function NewPostDialog({
  brands,
  campaigns,
  defaultBrandId,
  onClose,
}: {
  brands: BrandRef[];
  campaigns: CampaignRef[];
  defaultBrandId: string;
  onClose: () => void;
}) {
  const t = useTranslations('studioContent.list');
  const tc = useTranslations('studioContent.common');
  const router = useRouter();
  const { exec } = useContentActions();
  const [brand, setBrand] = useState(defaultBrandId || brands[0]?.id || '');
  const [campaignId, setCampaignId] = useState('');
  const [title, setTitle] = useState('');
  return (
    <FormModal
      title={t('newTitle')}
      submitLabel={tc('create')}
      valid={title.trim().length > 0 && brand !== ''}
      onClose={onClose}
      onSubmit={async () => {
        const r = await exec(
          createPostAction({
            brandId: brand,
            title: title.trim(),
            ...(campaignId ? { campaignId } : {}),
          }),
          t('createdToast'),
          { refresh: false },
        );
        if (r.ok) router.push(`/studio/content/${r.data.id}`);
        return r.ok ? null : r.message;
      }}
    >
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
      <Field label={tc('title')} required>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} autoFocus />
      </Field>
      <Field label={tc('campaign')}>
        <Select
          value={campaignId}
          onChange={setCampaignId}
          options={[
            { value: '', label: tc('noCampaign') },
            ...campaigns
              .filter((c) => c.brandId === brand)
              .map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </Field>
    </FormModal>
  );
}
