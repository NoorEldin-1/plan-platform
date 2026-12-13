'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Textarea } from '@plan/ui';
import {
  convertIdeaAction,
  createIdeaAction,
  updateIdeaAction,
} from '../../app/(shell)/studio/content-actions';
import type { BrandRef, CampaignRef, Idea, IdeaStatus } from '../../lib/api/content';
import { useFormat } from '../../lib/use-format';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import { StudioContentTabs } from './studio-tabs';
import { useContentActions } from './use-content-actions';

type Editing = { mode: 'create' } | { mode: 'edit'; idea: Idea } | null;
const COLUMNS: IdeaStatus[] = ['open', 'converted', 'discarded'];

export function IdeasView({
  ideas,
  brands,
  campaigns,
  brandId,
}: {
  ideas: Idea[];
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
  const write = can('content.create');
  const brandName = (id: string) => brands.find((b) => b.id === id)?.name ?? '';

  return (
    <>
      <StudioContentTabs />
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <Select
          aria-label={tc('brandFilter')}
          value={brandId}
          onChange={(v) => router.replace(v ? `${pathname}?brandId=${v}` : pathname)}
          options={[
            { value: '', label: tc('allBrands') },
            ...brands.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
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

      {ideas.length === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3">
          {COLUMNS.map((status) => {
            const list = ideas.filter((i) => i.status === status);
            return (
              <section
                key={status}
                aria-labelledby={`ideas-${status}`}
                data-testid={`ideas-${status}`}
              >
                <h2 className="h3" id={`ideas-${status}`}>
                  {t(`column.${status}`)} <span className="muted num">{f.num(list.length)}</span>
                </h2>
                <div className="col" style={{ gap: 12 }} role="list">
                  {list.map((idea) => (
                    <Card key={idea.id} role="listitem" data-testid="idea-card">
                      <h3 className="h3" style={{ margin: 0 }}>
                        {idea.title}
                      </h3>
                      <p className="muted">{brandName(idea.brandId)}</p>
                      {idea.description ? <p>{idea.description}</p> : null}
                      {idea.targetDate ? (
                        <Badge>{t('target', { date: f.dateLong(idea.targetDate) })}</Badge>
                      ) : null}
                      <div className="row wrap" style={{ marginTop: 8 }}>
                        {status === 'open' && idea.canWrite ? (
                          <>
                            <Button
                              size="sm"
                              variant="dark"
                              onClick={async () => {
                                const r = await exec(
                                  convertIdeaAction(idea.id),
                                  t('convertedToast'),
                                  { refresh: false },
                                );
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
                        {status === 'discarded' && idea.canWrite ? (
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
                        {status === 'converted' && idea.postId ? (
                          <Link className="btn btn-sm" href={`/studio/content/${idea.postId}`}>
                            {t('openPost')}
                          </Link>
                        ) : null}
                      </div>
                    </Card>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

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
