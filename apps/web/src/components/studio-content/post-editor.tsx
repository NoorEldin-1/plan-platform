'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, Field, Input, Modal, Select, Textarea } from '@plan/ui';
import {
  listAssetsAction,
  submitPostAction,
  updatePostAction,
  validatePostAction,
  withdrawPostAction,
} from '../../app/(shell)/studio/content-actions';
import type { ApprovalRequest } from '../../lib/api/approvals';
import type {
  AccountRef,
  Asset,
  CampaignRef,
  ContentVersion,
  PostApproval,
  PostDetail,
  ValidationIssue,
  Variant,
} from '../../lib/api/content';
import { usePermissions } from '../../lib/session-context';
import { useFormat } from '../../lib/use-format';
import {
  canSubmit,
  canWithdraw,
  isDirty,
  isReadOnly,
  isResubmit,
  issuesFor,
  mediaInputs,
  needsTargetSelection,
  patchFromDraft,
  setVariantCopy,
  toggleTarget,
  variantInputs,
} from './content-logic';
import { StatusBadge } from './content-list-view';
import { StudioContentTabs } from './studio-tabs';
import { useContentActions } from './use-content-actions';

export interface PostEditorProps {
  post: PostDetail;
  campaigns: CampaignRef[];
  accounts: AccountRef[];
  versions: ContentVersion[];
  approvals: PostApproval[];
  /** The newest approval request of the post (null when none or not visible). */
  request: ApprovalRequest | null;
  brandName: string;
}

export function PostEditor({
  post,
  campaigns,
  accounts,
  versions,
  approvals,
  request,
  brandName,
}: PostEditorProps) {
  const t = useTranslations('studioContent.editor');
  const tc = useTranslations('studioContent.common');
  const ts = useTranslations('studioContent.status');
  const { exec } = useContentActions();
  const { can } = usePermissions();
  const router = useRouter();
  const readOnly = isReadOnly(post) || !can('content.create');
  const [draft, setDraft] = useState({
    title: post.title,
    brief: post.brief ?? '',
    caption: post.caption,
    campaignId: post.campaignId ?? '',
  });
  const [note, setNote] = useState('');
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);

  // a refresh after an action (or a stale conflict) delivers a newer post: show it
  useEffect(() => {
    setDraft({
      title: post.title,
      brief: post.brief ?? '',
      caption: post.caption,
      campaignId: post.campaignId ?? '',
    });
    setIssues(null);
  }, [post.version, post.title, post.brief, post.caption, post.campaignId]);

  const dirty = isDirty(post, draft);
  const patch = (body: Parameters<typeof updatePostAction>[2], toast: string) =>
    exec(updatePostAction(post.id, post.version, body), toast);
  const variants = variantInputs(post.variants);
  const shownIssues = issues ?? post.issues;

  async function run<T>(fn: () => Promise<T>): Promise<T> {
    setBusy(true);
    try {
      return await fn();
    } finally {
      setBusy(false);
    }
  }

  const reasonKey = !can('content.create')
    ? 'noPermission'
    : post.status === 'in_review'
      ? 'inReview'
      : post.status === 'approved'
        ? 'approved'
        : isReadOnly(post)
          ? 'locked'
          : null;

  return (
    <>
      <StudioContentTabs />
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <div className="row wrap">
          <StatusBadge status={post.status} />
          <span className="muted">{brandName}</span>
          <span className="muted num">{t('revision', { n: post.revision })}</span>
        </div>
        <Button onClick={() => router.push('/studio/content')}>{t('back')}</Button>
      </div>

      {reasonKey ? (
        <div className="banner info mb" role="status" data-testid="readonly-banner">
          {t(`readOnly.${reasonKey}`)}
        </div>
      ) : null}
      {post.status === 'changes_requested' ? (
        <div className="banner warn mb" role="status">
          {t('changesRequested')}
        </div>
      ) : null}

      <div className="grid g2">
        <div className="col" style={{ gap: 16 }}>
          <Card>
            <h2 className="h3">{t('contentTitle')}</h2>
            <div className="col" style={{ gap: 12 }}>
              <Field label={tc('title')} required>
                <Input
                  value={draft.title}
                  maxLength={200}
                  readOnly={readOnly}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </Field>
              <Field label={t('brief')}>
                <Textarea
                  value={draft.brief}
                  rows={2}
                  maxLength={8000}
                  readOnly={readOnly}
                  onChange={(e) => setDraft({ ...draft, brief: e.target.value })}
                />
              </Field>
              <Field label={t('caption')} hint={t('captionHint')}>
                <Textarea
                  value={draft.caption}
                  rows={5}
                  maxLength={10000}
                  readOnly={readOnly}
                  onChange={(e) => setDraft({ ...draft, caption: e.target.value })}
                />
              </Field>
              <Field label={tc('campaign')}>
                <Select
                  value={draft.campaignId}
                  disabled={readOnly}
                  onChange={(v) => setDraft({ ...draft, campaignId: v })}
                  options={[
                    { value: '', label: tc('noCampaign') },
                    ...campaigns.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
              </Field>
              {!readOnly ? (
                <div>
                  <Button
                    variant="dark"
                    disabled={!dirty || draft.title.trim() === '' || busy}
                    onClick={() => void run(() => patch(patchFromDraft(draft), t('savedToast')))}
                  >
                    {tc('save')}
                  </Button>
                </div>
              ) : null}
            </div>
          </Card>

          <Card>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 className="h3">{t('mediaTitle')}</h2>
              {!readOnly ? (
                <Button size="sm" icon="plus" onClick={() => setPicking(true)}>
                  {t('attachMedia')}
                </Button>
              ) : null}
            </div>
            {post.media.length === 0 ? (
              <p className="muted">{t('noMedia')}</p>
            ) : (
              <ul
                className="col"
                style={{ gap: 8, listStyle: 'none', padding: 0 }}
                data-testid="post-media"
              >
                {post.media.map((m) => (
                  <li
                    key={m.assetVersionId}
                    className="row wrap"
                    style={{ justifyContent: 'space-between' }}
                  >
                    <span>
                      {m.assetName} <span className="muted">· {m.fileName}</span>{' '}
                      <Badge tone={m.usable ? 'green' : 'amber'}>
                        {m.usable ? t('mediaReady') : t('mediaNotReady')}
                      </Badge>
                    </span>
                    {!readOnly ? (
                      <Button
                        size="sm"
                        onClick={() =>
                          void run(() =>
                            patch(
                              {
                                media: mediaInputs(
                                  post.media.filter((x) => x.assetVersionId !== m.assetVersionId),
                                ),
                              },
                              t('mediaRemovedToast'),
                            ),
                          )
                        }
                      >
                        {t('removeMedia')}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="h3">{t('targetsTitle')}</h2>
            <p className="muted">{t('targetsHint')}</p>
            <TargetPicker
              accounts={accounts}
              selected={variants.map((v) => v.socialAccountId)}
              readOnly={readOnly}
              onToggle={(accountId) =>
                void run(() =>
                  patch({ variants: toggleTarget(variants, accountId) }, t('targetsSavedToast')),
                )
              }
            />
            <div className="col" style={{ gap: 12, marginTop: 12 }} data-testid="variants">
              {post.variants.map((v) => (
                <VariantCard
                  key={v.id}
                  variant={v}
                  readOnly={readOnly}
                  issues={issuesFor(shownIssues, v.socialAccountId)}
                  onSaveCopy={(copy) =>
                    run(() =>
                      patch(
                        { variants: setVariantCopy(variants, v.socialAccountId, copy) },
                        t('variantSavedToast'),
                      ),
                    )
                  }
                />
              ))}
            </div>
          </Card>
        </div>

        <div className="col" style={{ gap: 16 }}>
          <Card>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2 className="h3">{t('checkTitle')}</h2>
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const r = await validatePostAction(post.id);
                    if (r.ok) setIssues(r.data.issues);
                  })
                }
              >
                {t('check')}
              </Button>
            </div>
            <IssueList issues={issuesFor(shownIssues)} empty={shownIssues.length === 0} />
          </Card>

          <ApprovalPanel
            post={post}
            approvals={approvals}
            request={request}
            note={note}
            setNote={setNote}
            dirty={dirty}
            busy={busy}
            onSubmit={() =>
              void run(async () => {
                const r = await exec(
                  submitPostAction(post.id, post.version, note.trim() || undefined),
                  isResubmit(post) ? t('resubmittedToast') : t('submittedToast'),
                );
                if (r.ok) setNote('');
              })
            }
            onWithdraw={() =>
              void run(() => exec(withdrawPostAction(post.id, post.version), t('withdrawnToast')))
            }
          />

          <Card>
            <h2 className="h3">{t('versionsTitle')}</h2>
            {versions.length === 0 ? (
              <p className="muted">{t('noVersions')}</p>
            ) : (
              <ul
                className="col"
                style={{ gap: 6, listStyle: 'none', padding: 0 }}
                data-testid="post-versions"
              >
                {versions.map((v) => (
                  <VersionRow key={v.id} v={v} />
                ))}
              </ul>
            )}
          </Card>
          <span className="sr-only">{ts(post.status)}</span>
        </div>
      </div>

      {picking ? (
        <MediaPicker
          brandId={post.brandId}
          attached={post.media.map((m) => m.assetVersionId)}
          onClose={() => setPicking(false)}
          onPick={(assetVersionId) =>
            patch(
              { media: [...mediaInputs(post.media), { assetVersionId }] },
              t('mediaAttachedToast'),
            )
          }
        />
      ) : null}
    </>
  );
}

function VersionRow({ v }: { v: ContentVersion }) {
  const t = useTranslations('studioContent.editor');
  const f = useFormat();
  return (
    <li className="row wrap" style={{ justifyContent: 'space-between' }}>
      <span>
        <b className="num">{t('versionNo', { no: f.num(v.versionNo) })}</b>{' '}
        <span className="muted">
          · {t('revision', { n: v.revision })} · {f.dateLong(v.createdAt)}
        </span>
      </span>
      <Badge tone={v.current ? 'green' : 'gray'}>
        {v.current ? t('current') : t('superseded')}
      </Badge>
    </li>
  );
}

function IssueList({ issues, empty }: { issues: ValidationIssue[]; empty: boolean }) {
  const t = useTranslations('studioContent.editor');
  const ti = useTranslations('studioContent.issues');
  if (empty) return <p className="muted">{t('noIssues')}</p>;
  if (issues.length === 0) return <p className="muted">{t('channelIssuesBelow')}</p>;
  return (
    <ul className="col" style={{ gap: 6, listStyle: 'none', padding: 0 }} data-testid="post-issues">
      {issues.map((i, n) => (
        <li key={`${i.code}${n}`}>
          <Badge tone={i.severity === 'error' ? 'red' : 'amber'}>
            {i.severity === 'error' ? t('error') : t('warning')}
          </Badge>{' '}
          {ti.has(i.code) ? ti(i.code) : i.code}
        </li>
      ))}
    </ul>
  );
}

/** Choose the accounts this post goes to. Accounts that cannot be targeted say why instead of failing later. */
function TargetPicker({
  accounts,
  selected,
  readOnly,
  onToggle,
}: {
  accounts: AccountRef[];
  selected: string[];
  readOnly: boolean;
  onToggle: (accountId: string) => void;
}) {
  const t = useTranslations('studioContent.editor');
  if (accounts.length === 0) return <p className="muted">{t('noAccounts')}</p>;
  return (
    <ul
      className="col"
      style={{ gap: 8, listStyle: 'none', padding: 0 }}
      aria-label={t('targetPicker')}
      data-testid="target-picker"
    >
      {accounts.map((a) => {
        const checked = selected.includes(a.id);
        const needsSelection = needsTargetSelection(a);
        const blocked = a.status !== 'connected' || needsSelection;
        const inputId = `target-${a.id}`;
        return (
          <li key={a.id} className="row wrap" data-testid="target-option">
            <input
              id={inputId}
              type="checkbox"
              checked={checked}
              disabled={readOnly || (blocked && !checked)}
              onChange={() => onToggle(a.id)}
            />
            <label htmlFor={inputId}>
              {a.displayName} <span className="muted">· {a.provider}</span>
            </label>
            {a.testMode ? <Badge tone="amber">{t('testMode')}</Badge> : null}
            {a.status !== 'connected' ? (
              <Badge tone="red">{t(`accountStatus.${a.status}`)}</Badge>
            ) : null}
            {needsSelection ? (
              <span className="error-text" role="note" data-testid="target-selection-required">
                {t('targetSelectionRequired')}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function VariantCard({
  variant,
  readOnly,
  issues,
  onSaveCopy,
}: {
  variant: Variant;
  readOnly: boolean;
  issues: ValidationIssue[];
  onSaveCopy: (copy: string) => Promise<unknown>;
}) {
  const t = useTranslations('studioContent.editor');
  const ti = useTranslations('studioContent.issues');
  const [copy, setCopy] = useState(variant.copy ?? '');
  useEffect(() => setCopy(variant.copy ?? ''), [variant.copy]);
  return (
    <div className="card" data-testid="variant-card">
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <b>{variant.accountName}</b>
        <span className="row">
          <Badge>{variant.provider}</Badge>
          {variant.testMode ? <Badge tone="amber">{t('testMode')}</Badge> : null}
        </span>
      </div>
      <Field label={t('variantCopy')} hint={t('variantCopyHint')}>
        <Textarea
          value={copy}
          rows={3}
          maxLength={10000}
          readOnly={readOnly}
          placeholder={variant.effectiveCopy}
          onChange={(e) => setCopy(e.target.value)}
        />
      </Field>
      {!readOnly ? (
        <Button
          size="sm"
          disabled={copy === (variant.copy ?? '')}
          onClick={() => void onSaveCopy(copy)}
        >
          {t('saveVariant')}
        </Button>
      ) : null}
      {issues.length > 0 ? (
        <ul style={{ listStyle: 'none', padding: 0 }} data-testid="variant-issues">
          {issues.map((i, n) => (
            <li key={`${i.code}${n}`} className={i.severity === 'error' ? 'error-text' : 'muted'}>
              {ti.has(i.code) ? ti(i.code) : i.code}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MediaPicker({
  brandId,
  attached,
  onClose,
  onPick,
}: {
  brandId: string;
  attached: string[];
  onClose: () => void;
  onPick: (assetVersionId: string) => Promise<{ ok: boolean }>;
}) {
  const t = useTranslations('studioContent.editor');
  const tm = useTranslations('studioContent.media');
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void listAssetsAction(brandId).then((r) => {
      if (r.ok) setAssets(r.data);
      else setFailed(true);
    });
  }, [brandId]);
  return (
    <Modal open title={t('attachMedia')} onClose={onClose} width="520px">
      {failed ? (
        <div className="banner danger" role="alert">
          {tm('loadFailed')}
        </div>
      ) : assets === null ? (
        <p className="muted">{tm('loading')}</p>
      ) : assets.length === 0 ? (
        <p className="muted">{t('noAssets')}</p>
      ) : (
        <ul
          className="col"
          style={{ gap: 8, listStyle: 'none', padding: 0 }}
          data-testid="media-picker"
        >
          {assets.map((a) => {
            const v = a.latestVersion;
            const usable = v?.file.usable === true;
            const done = v ? attached.includes(v.id) : false;
            return (
              <li key={a.id} className="row wrap" style={{ justifyContent: 'space-between' }}>
                <span>
                  {a.name} <span className="muted">· {v ? v.file.fileName : tm('noVersions')}</span>{' '}
                  {v ? (
                    <Badge tone={usable ? 'green' : 'amber'}>
                      {tm(`fileState.${v.file.status}`)}
                    </Badge>
                  ) : null}
                </span>
                <Button
                  size="sm"
                  disabled={!usable || done}
                  onClick={async () => {
                    if (!v) return;
                    const r = await onPick(v.id);
                    if (r.ok) onClose();
                  }}
                >
                  {done ? t('attached') : t('attach')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

function ApprovalPanel({
  post,
  approvals,
  request,
  note,
  setNote,
  dirty,
  busy,
  onSubmit,
  onWithdraw,
}: {
  post: PostDetail;
  approvals: PostApproval[];
  request: ApprovalRequest | null;
  note: string;
  setNote: (v: string) => void;
  dirty: boolean;
  busy: boolean;
  onSubmit: () => void;
  onWithdraw: () => void;
}) {
  const t = useTranslations('studioContent.approval');
  const f = useFormat();
  const { can } = usePermissions();
  const write = can('content.create');
  const submitting = canSubmit(post) && write;
  const label = (key: string, fallback: string) => (t.has(key) ? t(key) : fallback);
  return (
    <Card data-testid="approval-panel">
      <h2 className="h3">{t('title')}</h2>
      {submitting ? (
        <div className="col" style={{ gap: 10 }}>
          <Field label={t('note')}>
            <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {dirty ? <p className="muted">{t('saveFirst')}</p> : null}
          <div>
            <Button variant="dark" disabled={dirty || busy} onClick={onSubmit}>
              {isResubmit(post) ? t('resubmit') : t('submit')}
            </Button>
          </div>
        </div>
      ) : null}
      {canWithdraw(post) ? (
        <div style={{ marginTop: 8 }}>
          <Button disabled={busy} onClick={onWithdraw}>
            {post.status === 'approved' ? t('reopen') : t('withdraw')}
          </Button>
        </div>
      ) : null}

      {request ? (
        <div data-testid="approval-request" style={{ marginTop: 12 }}>
          <div className="row wrap">
            <b>{t('request')}</b>
            <Badge tone={requestTone(request.status)}>
              {label(`requestStatus.${request.status}`, request.status)}
            </Badge>
            <span className="muted">
              {t('progress', {
                done: f.num(request.progress.completed),
                total: f.num(request.progress.total),
              })}
            </span>
          </div>
          <ol
            className="col"
            style={{ gap: 8, paddingInlineStart: 18 }}
            data-testid="approval-steps"
          >
            {request.steps.map((s) => (
              <li key={s.id}>
                <b>{s.name}</b> <Badge>{label(`stepStatus.${s.status}`, s.status)}</Badge>
                <ul style={{ listStyle: 'none', padding: 0 }}>
                  {s.approvers.map((a) => (
                    <li key={a.membershipId} className="muted">
                      {a.displayName ?? a.membershipId} · {a.status}
                      {a.decision?.reason ? ` — ${a.decision.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </div>
      ) : post.status === 'in_review' ? (
        <p className="muted">{t('requestHidden')}</p>
      ) : null}

      {approvals.length > 0 ? (
        <>
          <h3 className="h3" style={{ marginTop: 12 }}>
            {t('history')}
          </h3>
          <ul
            className="col"
            style={{ gap: 6, listStyle: 'none', padding: 0 }}
            data-testid="approval-history"
          >
            {approvals.map((a) => (
              <li
                key={a.requestId}
                className="row wrap"
                style={{ justifyContent: 'space-between' }}
              >
                <span>
                  {a.versionNo ? t('forVersion', { no: f.num(a.versionNo) }) : t('request')}{' '}
                  <span className="muted">· {f.dateLong(a.createdAt)}</span>
                </span>
                <Badge tone={requestTone(a.status)}>
                  {label(`requestStatus.${a.status}`, a.status)}
                </Badge>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}

const requestTone = (s: string): 'gray' | 'blue' | 'green' | 'amber' | 'red' =>
  s === 'approved'
    ? 'green'
    : s === 'pending'
      ? 'blue'
      : s === 'changes_requested'
        ? 'amber'
        : s === 'rejected'
          ? 'red'
          : 'gray';
