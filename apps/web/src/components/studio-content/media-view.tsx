'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, Modal, Select } from '@plan/ui';
import {
  createAssetAction,
  getAssetAction,
  updateAssetAction,
} from '../../app/(shell)/studio/content-actions';
import type { Asset, AssetDetail, BrandRef, MediaKind } from '../../lib/api/content';
import type { FileItem, FileStatus } from '../../lib/api/files';
import { useFormat } from '../../lib/use-format';
import { usePermissions } from '../../lib/session-context';
import { downloadLinkAction } from '../files/actions';
import { FileUpload } from '../files/file-upload';
import { FormModal } from '../organization/form-modal';
import { PAGE_SIZE } from './content-logic';
import { Pager } from './pager';
import { StudioContentTabs } from './studio-tabs';
import { useContentActions } from './use-content-actions';

const KINDS: MediaKind[] = ['image', 'video', 'document'];

/** Badge tone of an uploaded file: only a clean file is usable; the scan decides the rest. */
export const fileTone = (s: FileStatus): 'green' | 'amber' | 'red' =>
  s === 'clean' ? 'green' : s === 'quarantined' || s === 'rejected' ? 'red' : 'amber';

export function FileStateBadge({ file }: { file: FileItem }) {
  const t = useTranslations('studioContent.media.fileState');
  return (
    <Badge tone={fileTone(file.status)} data-testid="file-state">
      {t(file.status)}
    </Badge>
  );
}

export function MediaView({
  assets,
  total,
  page,
  brands,
  brandId,
  kind,
  showArchived,
}: {
  assets: Asset[];
  total: number;
  page: number;
  brands: BrandRef[];
  brandId: string;
  kind: string;
  showArchived: boolean;
}) {
  const t = useTranslations('studioContent.media');
  const tc = useTranslations('studioContent.common');
  const router = useRouter();
  const pathname = usePathname();
  const { exec } = useContentActions();
  const { can } = usePermissions();
  const f = useFormat();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const write = can('content.create');
  const brandName = (id: string) => brands.find((b) => b.id === id)?.name ?? '';

  const go = (next: { brandId?: string; kind?: string; archived?: boolean; page?: number }) => {
    const sp = new URLSearchParams();
    const b = next.brandId ?? brandId;
    const k = next.kind ?? kind;
    const a = next.archived ?? showArchived;
    if (b) sp.set('brandId', b);
    if (k) sp.set('kind', k);
    if (a) sp.set('archived', '1');
    if ((next.page ?? 1) > 1) sp.set('page', String(next.page));
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };

  return (
    <>
      <StudioContentTabs />
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <div className="row wrap">
          <Select
            aria-label={tc('brandFilter')}
            value={brandId}
            onChange={(v) => go({ brandId: v })}
            options={[
              { value: '', label: tc('allBrands') },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
          <Select
            aria-label={t('kindFilter')}
            value={kind}
            onChange={(v) => go({ kind: v })}
            options={[
              { value: '', label: t('allKinds') },
              ...KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) })),
            ]}
          />
          <Select
            aria-label={tc('statusFilter')}
            value={showArchived ? 'archived' : 'active'}
            onChange={(v) => go({ archived: v === 'archived' })}
            options={[
              { value: 'active', label: t('status.active') },
              { value: 'archived', label: t('status.archived') },
            ]}
          />
        </div>
        {write ? (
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

      {total === 0 ? (
        <EmptyState icon="image" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" role="list" aria-label={t('listLabel')}>
          {assets.map((a) => (
            <Card key={a.id} role="listitem" data-testid="asset-card">
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <h3 className="h3" style={{ margin: 0 }}>
                  {a.name}
                </h3>
                <Badge>{t(`kind.${a.kind}`)}</Badge>
              </div>
              <p className="muted">{brandName(a.brandId)}</p>
              <div className="row wrap">
                <span className="muted">{t('versions', { count: a.versionCount })}</span>
                {a.latestVersion ? <FileStateBadge file={a.latestVersion.file} /> : null}
                {a.status === 'archived' ? <Badge tone="gray">{t('status.archived')}</Badge> : null}
              </div>
              {a.latestVersion ? (
                <p className="muted">
                  {a.latestVersion.file.fileName} ·{' '}
                  <span className="num">
                    {f.num(Math.round(a.latestVersion.file.sizeBytes / 1024))} KB
                  </span>
                </p>
              ) : null}
              <div className="row wrap" style={{ marginTop: 8 }}>
                <Button size="sm" onClick={() => setOpenId(a.id)}>
                  {t('open')}
                </Button>
                {a.canWrite ? (
                  <Button
                    size="sm"
                    onClick={() =>
                      void exec(
                        updateAssetAction(a.id, a.version, {
                          status: a.status === 'active' ? 'archived' : 'active',
                        }),
                        a.status === 'active' ? t('archivedToast') : t('restoredToast'),
                      )
                    }
                  >
                    {a.status === 'active' ? t('archive') : t('restore')}
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Pager page={page} total={total} size={PAGE_SIZE} onPage={(p) => go({ page: p })} />

      {creating ? (
        <NewAssetDialog
          brands={brands}
          defaultBrandId={brandId}
          onClose={() => setCreating(false)}
          onCreated={(a) => setOpenId(a.id)}
        />
      ) : null}
      {openId ? (
        <AssetDialog
          assetId={openId}
          canUpload={write}
          onClose={() => {
            setOpenId(null);
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}

function NewAssetDialog({
  brands,
  defaultBrandId,
  onClose,
  onCreated,
}: {
  brands: BrandRef[];
  defaultBrandId: string;
  onClose: () => void;
  onCreated: (a: Asset) => void;
}) {
  const t = useTranslations('studioContent.media');
  const tc = useTranslations('studioContent.common');
  const { exec } = useContentActions();
  const [brand, setBrand] = useState(defaultBrandId || brands[0]?.id || '');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<MediaKind>('image');
  return (
    <FormModal
      title={t('newTitle')}
      submitLabel={tc('create')}
      valid={name.trim().length > 0 && brand !== ''}
      onClose={onClose}
      onSubmit={async () => {
        const r = await exec(
          createAssetAction({ brandId: brand, name: name.trim(), kind }),
          t('createdToast'),
        );
        if (r.ok) onCreated(r.data);
        return r.ok ? null : r.message;
      }}
    >
      <Field label={tc('brand')} required>
        <Select
          value={brand}
          onChange={setBrand}
          options={brands.map((b) => ({ value: b.id, label: b.name }))}
        />
      </Field>
      <Field label={tc('name')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus />
      </Field>
      <Field label={t('kindLabel')} hint={t('kindHint')} required>
        <Select
          value={kind}
          onChange={(v) => setKind(v as MediaKind)}
          options={KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) }))}
        />
      </Field>
    </FormModal>
  );
}

/** One asset: its versions with the scan state, a preview of clean ones, and the upload of a new version. */
function AssetDialog({
  assetId,
  canUpload,
  onClose,
}: {
  assetId: string;
  canUpload: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('studioContent.media');
  const f = useFormat();
  const [asset, setAsset] = useState<AssetDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<{ url: string; file: FileItem } | null>(null);
  const [previewError, setPreviewError] = useState(false);

  const load = useCallback(async () => {
    const r = await getAssetAction(assetId);
    if (r.ok) setAsset(r.data);
    else setFailed(true);
  }, [assetId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function show(file: FileItem) {
    setPreviewError(false);
    const r = await downloadLinkAction(file.id);
    if (r.ok) setPreview({ url: r.data.url, file });
    else setPreviewError(true);
  }

  return (
    <Modal open title={asset?.name ?? t('open')} onClose={onClose} width="640px">
      {failed ? (
        <div className="banner danger" role="alert">
          {t('loadFailed')}
        </div>
      ) : !asset ? (
        <p className="muted">{t('loading')}</p>
      ) : (
        <div className="col" style={{ gap: 14 }}>
          {canUpload && asset.canWrite && asset.status === 'active' ? (
            <>
              <p className="muted" data-testid="upload-kind-hint">
                {t(`uploadKindHint.${asset.kind}`)}
              </p>
              <FileUpload
                resourceType="media_asset"
                resourceId={asset.id}
                label={t('uploadLabel')}
                testId="media-upload"
                onUploaded={() => void load()}
                onClean={() => void load()}
              />
            </>
          ) : null}
          <h3 className="h3">{t('versionsTitle')}</h3>
          {asset.versions.length === 0 ? (
            <p className="muted">{t('noVersions')}</p>
          ) : (
            <ul
              className="col"
              style={{ gap: 8, listStyle: 'none', padding: 0 }}
              data-testid="asset-versions"
            >
              {asset.versions.map((v) => (
                <li key={v.id} className="row wrap" style={{ justifyContent: 'space-between' }}>
                  <span>
                    <b className="num">{t('versionNo', { no: f.num(v.versionNo) })}</b> ·{' '}
                    {v.file.fileName}
                    <span className="muted"> · {f.dateLong(v.createdAt)}</span>
                  </span>
                  <span className="row">
                    <FileStateBadge file={v.file} />
                    {v.file.usable ? (
                      <Button size="sm" onClick={() => void show(v.file)}>
                        {t('preview')}
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {previewError ? (
            <div className="banner danger" role="alert">
              {t('previewFailed')}
            </div>
          ) : null}
          {preview ? (
            <div data-testid="media-preview">
              {preview.file.mimeType.startsWith('image/') ? (
                <img src={preview.url} alt={preview.file.fileName} style={{ maxWidth: '100%' }} />
              ) : preview.file.mimeType.startsWith('video/') ? (
                <video src={preview.url} controls style={{ maxWidth: '100%' }}>
                  <track kind="captions" />
                </video>
              ) : (
                <a href={preview.url} target="_blank" rel="noreferrer">
                  {preview.file.fileName}
                </a>
              )}
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
