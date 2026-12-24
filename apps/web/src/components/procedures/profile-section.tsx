'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import {
  Button,
  Card,
  Field,
  Icon,
  Input,
  Modal,
  Segmented,
  Textarea,
  useConfirm,
  useToast,
} from '@plan/ui';
import { Select } from '../controls';
import { downloadLinkAction, listFilesAction } from '../files/actions';
import { FileUpload } from '../files/file-upload';
import '../files/files.css';
import {
  deleteProfileItemAction,
  saveProfileItemAction,
} from '../../app/(shell)/projects/[id]/profile/actions';
import type { FileItem } from '../../lib/api/files';
import type { ProfileItem, ProfileSection, ProjectProfile } from '../../lib/api/procedures';

const HTTPS = /^https:\/\/\S+$/;
type Link = 'none' | 'url' | 'file';

/** One section of the profile: what the stages feed and what people added, with "Add" for those who manage it. */
export function ProfileSectionCard({
  section,
  profile: p,
  locale,
}: {
  section: ProfileSection;
  profile: ProjectProfile;
  locale: 'en' | 'ar';
}) {
  const t = useTranslations('procedures.profile');
  const items = p.sections[section];
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ProfileItem | null>(null);
  const show = (item: ProfileItem | null) => {
    setEditing(item);
    setOpen(true);
  };
  return (
    <Card
      title={t(`section.${section}`)}
      sub={t(`sectionSub.${section}`)}
      actions={
        p.can.manage ? (
          <Button
            size="sm"
            icon="plus"
            aria-label={t('addTo', { section: t(`section.${section}`) })}
            onClick={() => show(null)}
            data-testid={`item-add-${section}`}
          >
            {t('add')}
          </Button>
        ) : null
      }
      data-testid={`profile-section-${section}`}
    >
      {items.length ? (
        <ul className="pf-items" data-testid={`section-${section}`}>
          {items.map((i) => (
            <SectionItem
              key={i.id ?? `${i.stageCode}-${i.key}`}
              item={i}
              projectId={p.projectId}
              canManage={p.can.manage}
              locale={locale}
              onEdit={() => show(i)}
            />
          ))}
        </ul>
      ) : (
        <p className="pf-empty" data-testid={`section-empty-${section}`}>
          {t(p.can.manage ? 'sectionEmptyManage' : 'sectionEmpty')}
        </p>
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? t('editItem') : t('addTo', { section: t(`section.${section}`) })}
        closeLabel={t('close')}
        width="520px"
      >
        <ItemForm
          projectId={p.projectId}
          section={section}
          item={editing}
          onClose={() => setOpen(false)}
        />
      </Modal>
    </Card>
  );
}

function SectionItem({
  item: i,
  projectId,
  canManage,
  locale,
  onEdit,
}: {
  item: ProfileItem;
  projectId: string;
  canManage: boolean;
  locale: 'en' | 'ar';
  onEdit: () => void;
}) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = locale === 'ar' && i.nameAr ? i.nameAr : i.name;
  const file = i.file;
  const media = file?.usable && /^(image|video)\//.test(file.mimeType);

  const link = async (fileId: string): Promise<string | null> => {
    const res = await downloadLinkAction(fileId);
    if (res.ok) return res.data.url;
    toast(t('fileUnavailable'), { tone: 'amber', icon: 'lock' });
    return null;
  };
  const remove = async (itemId: string) => {
    const ok = await confirm({
      title: t('deleteItemTitle', { name }),
      text: t(file ? 'deleteItemFileText' : 'deleteItemText'),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    const res = await deleteProfileItemAction(projectId, itemId);
    setBusy(false);
    if (!res.ok) toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
    else router.refresh();
  };

  return (
    <li
      className="pf-item"
      data-testid={`profile-item-${i.source === 'stage' ? `${i.stageCode}-${i.key}` : i.id}`}
      data-source={i.source}
    >
      <span className="pf-item-icon">
        <Icon
          name={
            i.linkKind === 'url'
              ? 'link'
              : i.linkKind === 'knowledge'
                ? 'book'
                : i.linkKind === 'file'
                  ? 'file'
                  : 'message'
          }
          size={16}
        />
      </span>
      <div className="pf-item-main">
        <b className="pf-item-name">
          {i.linkKind === 'url' && i.url ? (
            <a href={i.url} target="_blank" rel="noopener noreferrer">
              <bdi>{name}</bdi>
            </a>
          ) : i.linkKind === 'knowledge' && i.knowledge ? (
            <a href={`/knowledge/${encodeURIComponent(i.knowledge.id)}`}>
              <bdi>{name}</bdi>
            </a>
          ) : (
            <bdi>{name}</bdi>
          )}
        </b>
        {i.source === 'stage' ? (
          <span className="pf-item-sub">
            {t('fromStage', {
              stage: `${i.stageCode} ${(locale === 'ar' && i.stageNameAr) || i.stageName}`,
            })}
          </span>
        ) : null}
        {i.url || i.knowledge || file ? (
          <span className="pf-item-sub">
            <bdi>
              {i.url ? i.url.replace(/^https:\/\//, '') : (i.knowledge?.title ?? file?.fileName)}
            </bdi>
          </span>
        ) : null}
        {i.notes ? (
          <p className="pf-item-notes">
            <bdi>{i.notes}</bdi>
          </p>
        ) : null}
      </div>
      <span className="pf-acts">
        {file && media && !preview ? (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="eye"
            aria-label={t('previewNamed', { name })}
            onClick={() => void link(file.id).then((u) => u && setPreview(u))}
          />
        ) : null}
        {file ? (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="download"
            aria-label={t('downloadNamed', { name })}
            disabled={!file.usable}
            onClick={() => void link(file.id).then((u) => u && window.location.assign(u))}
          />
        ) : null}
        {canManage && i.id ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="edit"
              aria-label={t('editNamed', { name })}
              onClick={onEdit}
              data-testid="item-edit"
            />
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon="trash"
              aria-label={t('deleteNamed', { name })}
              disabled={busy}
              onClick={() => void remove(i.id!)}
              data-testid="item-delete"
            />
          </>
        ) : null}
      </span>
      {preview && file ? (
        file.mimeType.startsWith('video/') ? (
          <video className="pf-media" src={preview} controls preload="metadata" />
        ) : (
          <img className="pf-media" src={preview} alt={name} />
        )
      ) : null}
    </li>
  );
}

/** A title with, if wanted, an address or a project file, and notes. Mounted by the dialog each time it opens. */
function ItemForm({
  projectId,
  section,
  item,
  onClose,
}: {
  projectId: string;
  section: ProfileSection;
  item: ProfileItem | null;
  onClose: () => void;
}) {
  const t = useTranslations('procedures.profile');
  const router = useRouter();
  const toast = useToast();
  const [title, setTitle] = useState(item?.name ?? '');
  const [kind, setKind] = useState<Link>(
    item ? (item.file ? 'file' : item.url ? 'url' : 'none') : 'url',
  );
  const [url, setUrl] = useState(item?.url ?? '');
  const [fileId, setFileId] = useState(item?.file?.id ?? '');
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [files, setFiles] = useState<Pick<FileItem, 'id' | 'fileName'>[]>(
    item?.file ? [item.file] : [],
  );
  const [error, setError] = useState<'title' | 'url' | 'file' | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (kind !== 'file') return;
    let live = true;
    void listFilesAction({ resourceType: 'project', resourceId: projectId }).then((res) => {
      if (!live || !res.ok) return;
      const usable = res.data.filter((f) => f.status === 'clean' || f.status === 'uploaded');
      // Keep what is chosen already (a Studio file, or an upload that finished meanwhile).
      setFiles((cur) => [...usable, ...cur.filter((c) => !usable.some((f) => f.id === c.id))]);
    });
    return () => {
      live = false;
    };
  }, [kind, projectId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = !title.trim()
      ? 'title'
      : kind === 'url' && !HTTPS.test(url.trim())
        ? 'url'
        : kind === 'file' && !fileId
          ? 'file'
          : null;
    setError(problem);
    if (problem) return;
    setBusy(true);
    const res = await saveProfileItemAction(projectId, item?.id ?? null, {
      section,
      title: title.trim(),
      url: kind === 'url' ? url.trim() : null,
      fileId: kind === 'file' ? fileId : null,
      notes: notes.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      toast(res.error.message || t('failed'), { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('saved'), { tone: 'green', icon: 'check' });
    onClose();
    router.refresh();
  };

  return (
    <form className="pf-form" onSubmit={(e) => void submit(e)} noValidate data-testid="item-form">
      <Field label={t('itemTitle')} error={error === 'title' ? t('titleMissing') : undefined}>
        <Input
          value={title}
          maxLength={160}
          onChange={(e) => setTitle(e.target.value)}
          data-testid="item-title"
        />
      </Field>
      <Segmented
        aria-label={t('attach')}
        value={kind}
        onChange={(v) => {
          setKind(v as Link);
          setError(null);
        }}
        items={[
          { value: 'url', label: t('attachUrl') },
          { value: 'file', label: t('attachFile') },
          { value: 'none', label: t('attachNone') },
        ]}
      />
      {kind === 'url' ? (
        <Field
          label={t('url')}
          hint={t('httpsOnly')}
          error={error === 'url' ? t('urlInvalid') : undefined}
        >
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            inputMode="url"
            dir="ltr"
            placeholder="https://"
            data-testid="item-url"
          />
        </Field>
      ) : null}
      {kind === 'file' ? (
        <>
          <Field label={t('file')} error={error === 'file' ? t('fileMissing') : undefined}>
            <Select
              value={fileId}
              onChange={setFileId}
              options={[
                { value: '', label: t(files.length ? 'chooseFile' : 'noFiles') },
                ...files.map((f) => ({ value: f.id, label: f.fileName })),
              ]}
              testId="item-file"
            />
          </Field>
          <FileUpload
            resourceType="project"
            resourceId={projectId}
            label={t('uploadNew')}
            testId="item-upload"
            onUploaded={(f) => {
              setFiles((cur) => [f, ...cur.filter((c) => c.id !== f.id)]);
              setFileId(f.id);
              setError(null);
            }}
          />
        </>
      ) : null}
      <Field label={t('notes')}>
        <Textarea
          value={notes}
          maxLength={2000}
          rows={3}
          onChange={(e) => setNotes(e.target.value)}
          data-testid="item-notes"
        />
      </Field>
      <div className="row gap-sm">
        <Button type="submit" variant="primary" loading={busy} data-testid="item-save">
          {t('save')}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
