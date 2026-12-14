'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge, Button, useToast } from '@plan/ui';
import {
  createDocumentAction,
  createFolderAction,
  listDocumentFilesAction,
  transitionDocumentAction,
  updateDocumentAction,
} from '../../app/(shell)/knowledge/actions';
import { downloadLinkAction } from '../files/actions';
import { FileUpload } from '../files/file-upload';
import type { FileItem } from '../../lib/api/files';
import { plainToRich, type DocumentKind } from '../../lib/api/knowledge';
import './knowledge.css';
import { Select } from '../controls';

const KNOWN = [
  'STALE_VERSION',
  'FORBIDDEN',
  'NOT_FOUND',
  'REFERENCE_INVALID',
  'KNOWLEDGE_INVALID_BODY',
  'KNOWLEDGE_INVALID_STATE',
  'KNOWLEDGE_SELF_REVIEW_FORBIDDEN',
  'KNOWLEDGE_NOT_REVIEWER',
  'KNOWLEDGE_REVIEWER_NOT_ELIGIBLE',
  'KNOWLEDGE_EMPTY_ARTICLE',
  'KNOWLEDGE_FOLDER_NAME_TAKEN',
  'KNOWLEDGE_FOLDER_NOT_EMPTY',
];
function useErrorText() {
  const t = useTranslations('knowledge.errors');
  return (code: string): string => (KNOWN.includes(code) ? t(code) : t('generic'));
}

export function CreateFolderForm({
  parentId,
  departments,
}: {
  parentId: string | null;
  departments: { id: string; name: string }[];
}) {
  const t = useTranslations('knowledge');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setBusy(true);
    const res = await createFolderAction({
      name: String(fd.get('name') ?? '').trim(),
      parentId,
      departmentId: parentId ? null : String(fd.get('departmentId') ?? '') || null,
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    setFormKey((k) => k + 1);
    router.refresh();
  }

  return (
    <form
      key={formKey}
      className="kb-form"
      onSubmit={(e) => void onSubmit(e)}
      data-testid="create-folder"
    >
      <h3 className="h3">{t('newFolder')}</h3>
      <div>
        <label className="label" htmlFor="kb-folder-name">
          {t('fields.name')}
        </label>
        <input id="kb-folder-name" name="name" className="input" required maxLength={120} />
      </div>
      {parentId ? null : (
        <div>
          <label className="label" htmlFor="kb-folder-dept">
            {t('fields.department')}
          </label>
          <Select
            id="kb-folder-dept"
            name="departmentId"
            defaultValue=""
            emptyOption={t('wholeOrganization')}
            options={departments.map((d) => ({ value: d.id, label: d.name }))}
          />
        </div>
      )}
      <div>
        <Button type="submit" loading={busy}>
          {t('create')}
        </Button>
      </div>
    </form>
  );
}

export function CreateDocumentForm({ folderId }: { folderId: string | null }) {
  const t = useTranslations('knowledge');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const text = String(fd.get('body') ?? '').trim();
    setBusy(true);
    const res = await createDocumentAction({
      title: String(fd.get('title') ?? '').trim(),
      kind: String(fd.get('kind') ?? 'document') as DocumentKind,
      folderId,
      body: text ? plainToRich(text) : null,
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    router.push(`/knowledge/${res.data.id}`);
  }

  return (
    <form className="kb-form" onSubmit={(e) => void onSubmit(e)} data-testid="create-document">
      <h3 className="h3">{t('newDocument')}</h3>
      <div>
        <label className="label" htmlFor="kb-doc-title">
          {t('fields.title')}
        </label>
        <input id="kb-doc-title" name="title" className="input" required maxLength={200} />
      </div>
      <div>
        <label className="label" htmlFor="kb-doc-kind">
          {t('fields.kind')}
        </label>
        <Select
          id="kb-doc-kind"
          name="kind"
          defaultValue="document"
          options={[
            { value: 'document', label: t('kind.document') },
            { value: 'article', label: t('kind.article') },
          ]}
        />
      </div>
      <div>
        <label className="label" htmlFor="kb-doc-body">
          {t('fields.body')}
        </label>
        <textarea id="kb-doc-body" name="body" className="input" rows={5} />
      </div>
      <div>
        <Button type="submit" variant="dark" loading={busy}>
          {t('create')}
        </Button>
      </div>
    </form>
  );
}

export function DocumentEditor({
  id,
  version,
  title,
  text,
}: {
  id: string;
  version: number;
  title: string;
  text: string;
}) {
  const t = useTranslations('knowledge');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const body = String(fd.get('body') ?? '').trim();
    setBusy(true);
    const res = await updateDocumentAction(id, {
      expectedVersion: version,
      title: String(fd.get('title') ?? '').trim(),
      body: body ? plainToRich(body) : null,
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    toast(t('saved'), { tone: 'green', icon: 'check' });
    router.refresh();
  }

  return (
    <form
      className="kb-form"
      onSubmit={(e) => void onSubmit(e)}
      data-testid="edit-document"
      key={version}
    >
      <div>
        <label className="label" htmlFor="kb-ed-title">
          {t('fields.title')}
        </label>
        <input
          id="kb-ed-title"
          name="title"
          className="input"
          required
          maxLength={200}
          defaultValue={title}
        />
      </div>
      <div>
        <label className="label" htmlFor="kb-ed-body">
          {t('fields.body')}
        </label>
        <textarea id="kb-ed-body" name="body" className="input" rows={8} defaultValue={text} />
      </div>
      <div>
        <Button type="submit" loading={busy}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/** Review workflow buttons: only the ones the API says are possible are rendered. */
export function DocumentWorkflow({
  id,
  version,
  kind,
  status,
  canEdit,
  canReview,
  canManage,
}: {
  id: string;
  version: number;
  kind: DocumentKind;
  status: string;
  canEdit: boolean;
  canReview: boolean;
  canManage: boolean;
}) {
  const t = useTranslations('knowledge');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  async function go(step: 'submit' | 'approve' | 'reject' | 'archive' | 'revise') {
    setBusy(true);
    const res = await transitionDocumentAction(id, version, step, note.trim() || null);
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    setNote('');
    router.refresh();
  }

  return (
    <div className="stack" data-testid="document-workflow">
      <div className="row wrap gap-sm">
        {kind === 'article' && status === 'draft' && canEdit ? (
          <Button variant="dark" disabled={busy} onClick={() => void go('submit')}>
            {t('submit')}
          </Button>
        ) : null}
        {canReview ? (
          <>
            <Button variant="dark" disabled={busy} onClick={() => void go('approve')}>
              {t('approve')}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void go('reject')}>
              {t('reject')}
            </Button>
          </>
        ) : null}
        {canManage && kind === 'article' && (status === 'published' || status === 'archived') ? (
          <Button disabled={busy} onClick={() => void go('revise')}>
            {t('revise')}
          </Button>
        ) : null}
        {canManage && (status === 'draft' || status === 'published') ? (
          <Button variant="ghost" disabled={busy} onClick={() => void go('archive')}>
            {t('archive')}
          </Button>
        ) : null}
      </div>
      {canReview ? (
        <div>
          <label className="label" htmlFor="kb-review-note">
            {t('fields.reviewNote')}
          </label>
          <input
            id="kb-review-note"
            className="input"
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      ) : null}
    </div>
  );
}

export function DocumentFiles({
  documentId,
  initial,
  canUpload,
}: {
  documentId: string;
  initial: FileItem[] | null;
  canUpload: boolean;
}) {
  const t = useTranslations('knowledge');
  const tf = useTranslations('files');
  const toast = useToast();
  const [files, setFiles] = useState<FileItem[] | null>(initial);

  const reload = useCallback(async () => {
    const res = await listDocumentFilesAction(documentId);
    if (res.ok) setFiles(res.data);
  }, [documentId]);
  useEffect(() => {
    if (initial === null) void reload();
  }, [initial, reload]);

  async function download(file: FileItem) {
    const res = await downloadLinkAction(file.id);
    if (!res.ok) {
      toast(tf('errors.notAvailable'), { tone: 'amber', icon: 'lock' });
      return;
    }
    window.location.assign(res.data.url);
  }

  return (
    <section className="stack" data-testid="document-files">
      <h2 className="h3">{t('attachments')}</h2>
      {files && files.length ? (
        <ul className="kb-list">
          {files.map((f) => (
            <li key={f.id} className="row between wrap" data-testid="file-row">
              <span dir="auto">{f.fileName}</span>
              <span className="row gap-sm">
                <Badge
                  tone={
                    f.status === 'clean'
                      ? 'green'
                      : f.status === 'quarantined' || f.status === 'rejected'
                        ? 'red'
                        : 'amber'
                  }
                >
                  {tf(`status.${f.status}`)}
                </Badge>
                <Button
                  size="sm"
                  icon="download"
                  disabled={!f.usable}
                  onClick={() => void download(f)}
                >
                  {tf('download')}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('noAttachments')}</p>
      )}
      {canUpload ? (
        <FileUpload
          resourceType="knowledge_document"
          resourceId={documentId}
          testId="knowledge-upload"
          onUploaded={() => void reload()}
          onClean={() => void reload()}
        />
      ) : null}
    </section>
  );
}
