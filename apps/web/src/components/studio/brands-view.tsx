'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Textarea } from '@plan/ui';
import { createBrandAction, updateBrandAction } from '../../app/(shell)/studio/actions';
import type { Brand } from '../../lib/api/studio';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import { useStudioActions } from './use-studio-actions';
import { Select } from '../controls';

type Editing = { mode: 'create' } | { mode: 'edit'; brand: Brand } | null;

const browserZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function BrandsView({
  brands,
  q,
  status,
}: {
  brands: Brand[];
  q: string;
  status: 'active' | 'archived';
}) {
  const t = useTranslations('studioAdmin.brands');
  const tc = useTranslations('studioAdmin.common');
  const router = useRouter();
  const pathname = usePathname();
  const { exec } = useStudioActions();
  const { can } = usePermissions();
  const [editing, setEditing] = useState<Editing>(null);
  const [search, setSearch] = useState(q);
  const manage = can('brand.manage');

  const go = (params: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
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
              { value: 'active', label: t('status.active') },
              { value: 'archived', label: t('status.archived') },
            ]}
          />
        </div>
        {manage ? (
          <Button variant="dark" icon="plus" onClick={() => setEditing({ mode: 'create' })}>
            {t('new')}
          </Button>
        ) : null}
      </div>

      {brands.length === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" role="list" aria-label={t('listLabel')}>
          {brands.map((brand) => (
            <Card key={brand.id} role="listitem" data-testid="brand-card">
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <h3 className="h3" style={{ margin: 0 }}>
                  <Link href={`/studio/brands/${brand.id}`}>{brand.name}</Link>
                </h3>
                <Badge tone={brand.status === 'active' ? 'green' : 'gray'}>
                  {t(`status.${brand.status}`)}
                </Badge>
              </div>
              {brand.description ? <p className="muted">{brand.description}</p> : null}
              <div className="row wrap muted">
                <span>{brand.timezone}</span>
                <span>{t('members', { count: brand.memberCount })}</span>
                <span>{t('accounts', { count: brand.accountCount })}</span>
              </div>
              {manage ? (
                <div className="row wrap" style={{ marginTop: 8 }}>
                  <Button size="sm" onClick={() => setEditing({ mode: 'edit', brand })}>
                    {tc('edit')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      void exec(
                        updateBrandAction(brand.id, brand.version, {
                          status: brand.status === 'active' ? 'archived' : 'active',
                        }),
                        brand.status === 'active' ? t('archivedToast') : t('restoredToast'),
                      )
                    }
                  >
                    {brand.status === 'active' ? t('archive') : t('restore')}
                  </Button>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      {editing ? <BrandDialog editing={editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function BrandDialog({ editing, onClose }: { editing: NonNullable<Editing>; onClose: () => void }) {
  const t = useTranslations('studioAdmin.brands');
  const tc = useTranslations('studioAdmin.common');
  const { exec } = useStudioActions();
  const current = editing.mode === 'edit' ? editing.brand : null;
  const [name, setName] = useState(current?.name ?? '');
  const [description, setDescription] = useState(current?.description ?? '');
  const [timezone, setTimezone] = useState(current?.timezone ?? browserZone());
  return (
    <FormModal
      title={current ? t('editTitle') : t('newTitle')}
      submitLabel={current ? tc('save') : tc('create')}
      valid={name.trim().length > 0 && timezone.trim().length > 0}
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          name: name.trim(),
          description: description.trim() || null,
          timezone: timezone.trim(),
        };
        const r = await exec(
          current ? updateBrandAction(current.id, current.version, body) : createBrandAction(body),
          current ? t('savedToast') : t('createdToast'),
        );
        return r.ok ? null : r.message;
      }}
    >
      <Field label={tc('name')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
      </Field>
      <Field label={t('timezone')} hint={t('timezoneHint')} required>
        <Input value={timezone} onChange={(e) => setTimezone(e.target.value)} maxLength={64} />
      </Field>
      <Field label={tc('description')}>
        <Textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={2000}
          rows={3}
        />
      </Field>
    </FormModal>
  );
}
