'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Field, Input, Modal, Select, Textarea, useConfirm } from '@plan/ui';
import {
  getVersionAction,
  submitPostAction,
  updatePostAction,
  validatePostAction,
  withdrawPostAction,
} from '../../app/(shell)/studio/content-actions';
import type { ApprovalRequest } from '../../lib/api/approvals';
import type {
  AccountRef,
  CampaignRef,
  ContentVersion,
  FrozenVersion,
  MemberRef,
  PostApproval,
  PostDetail,
  ProviderLimits,
  PublishJob,
  ValidationIssue,
} from '../../lib/api/content';
import { usePermissions } from '../../lib/session-context';
import { useFormat } from '../../lib/use-format';
import {
  diffSnapshots,
  draftOf,
  isDirty,
  isReadOnly,
  isResubmit,
  issuesFor,
  mediaInputs,
  patchFromDraft,
  reconcileDraft,
  setVariantCopy,
  setVariantMedia,
  targetSelectionAccounts,
  toggleTarget,
  variantHasData,
  variantInputs,
  type Draft,
} from './content-logic';
import { StatusBadge } from './content-list-view';
import {
  ApprovalPanel,
  MediaPicker,
  PublishingPanel,
  TargetPicker,
  VariantCard,
} from './post-editor-parts';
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
  /** Active members for the owner picker (empty when the caller may not list members). */
  members: MemberRef[];
  limits: ProviderLimits[];
  jobs: PublishJob[];
}

type MediaTarget = { kind: 'post' } | { kind: 'variant'; accountId: string };

export function PostEditor({
  post,
  campaigns,
  accounts,
  versions,
  approvals,
  request,
  brandName,
  members,
  limits,
  jobs,
}: PostEditorProps) {
  const t = useTranslations('studioContent.editor');
  const tc = useTranslations('studioContent.common');
  const { exec } = useContentActions();
  const { can } = usePermissions();
  const router = useRouter();
  const confirm = useConfirm();
  const readOnly = isReadOnly(post) || !can('content.create');
  const [draft, setDraft] = useState<Draft>(() => draftOf(post));
  const baseline = useRef<Draft>(draftOf(post));
  const [conflict, setConflict] = useState(false);
  const [note, setNote] = useState('');
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [pickFor, setPickFor] = useState<MediaTarget | null>(null);
  const [viewing, setViewing] = useState<{ version: ContentVersion; compare: boolean } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // set by a successful write: the next write must wait for the refreshed post, or it sends a stale version
  const refreshPending = useRef(false);
  const versionRef = useRef(post.version);
  const versionWaiters = useRef<Array<() => void>>([]);
  versionRef.current = post.version;

  // A newer post arrived (an action, or a conflict): never overwrite what the user is typing.
  useEffect(() => {
    const next = draftOf(post);
    const r = reconcileDraft(baseline.current, draft, next);
    if (r.draft !== draft) setDraft(r.draft);
    if (r.conflict) setConflict(true);
    baseline.current = next;
    setIssues(null);
    // only a new post version is a reason to compare; typing must not re-run this
  }, [post.version]);

  useEffect(() => {
    const waiters = versionWaiters.current;
    versionWaiters.current = [];
    for (const wake of waiters) wake();
  }, [post.version]);

  const dirty = isDirty(post, draft);
  const patch = (body: Parameters<typeof updatePostAction>[2], toast: string) =>
    execWrite(updatePostAction(post.id, post.version, body), toast);
  const variants = variantInputs(post.variants);
  const shownIssues = issues ?? post.issues;

  async function execWrite<T>(...args: Parameters<typeof exec<T>>) {
    const r = await exec(...args);
    if (r.ok) refreshPending.current = true;
    return r;
  }

  /** One write at a time: a second click before the refresh landed would send a stale version. */
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (busyRef.current) return undefined;
    busyRef.current = true;
    setBusy(true);
    const startVersion = versionRef.current;
    try {
      const out = await fn();
      if (refreshPending.current) {
        refreshPending.current = false;
        // stay busy until the refreshed post is rendered (bounded, so a failed refresh cannot lock the editor)
        if (versionRef.current === startVersion) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 8000);
            versionWaiters.current.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
      }
      return out;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function toggle(accountId: string) {
    const existing = post.variants.find((v) => v.socialAccountId === accountId);
    if (existing && variantHasData(existing)) {
      const ok = await confirm({
        title: t('dropChannel.title', { name: existing.accountName }),
        text: t('dropChannel.text'),
        confirmLabel: t('dropChannel.confirm'),
        danger: true,
      });
      if (!ok) return;
    }
    await run(() => patch({ variants: toggleTarget(variants, accountId) }, t('targetsSavedToast')));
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

  const variantMediaIds = (accountId: string): string[] =>
    post.variants
      .find((v) => v.socialAccountId === accountId)
      ?.effectiveMedia.map((m) => m.assetVersionId) ?? [];
  const attachedIds =
    pickFor?.kind === 'variant'
      ? variantMediaIds(pickFor.accountId)
      : post.media.map((m) => m.assetVersionId);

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
      {conflict ? (
        <div className="banner warn mb" role="alert" data-testid="conflict-banner">
          <p>{t('conflict.text')}</p>
          <div className="row wrap">
            <Button size="sm" variant="dark" onClick={() => setConflict(false)}>
              {t('conflict.keep')}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setDraft(draftOf(post));
                setConflict(false);
              }}
            >
              {t('conflict.discard')}
            </Button>
          </div>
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
              {members.length > 0 ? (
                <Field label={t('owner')}>
                  <Select
                    value={draft.ownerMembershipId}
                    disabled={readOnly}
                    onChange={(v) => setDraft({ ...draft, ownerMembershipId: v })}
                    options={[
                      ...(members.some((m) => m.id === draft.ownerMembershipId)
                        ? []
                        : [{ value: draft.ownerMembershipId, label: t('currentOwner') }]),
                      ...members.map((m) => ({ value: m.id, label: m.displayName })),
                    ]}
                  />
                </Field>
              ) : null}
              <Field label={t('dueAt')} hint={t('dueAtHint')}>
                <Input
                  type="datetime-local"
                  value={draft.dueAt}
                  readOnly={readOnly}
                  onChange={(e) => setDraft({ ...draft, dueAt: e.target.value })}
                />
              </Field>
              {!readOnly ? (
                <div>
                  <Button
                    variant="dark"
                    disabled={!dirty || draft.title.trim() === '' || busy}
                    onClick={() =>
                      void run(async () => {
                        const r = await patch(patchFromDraft(draft), t('savedToast'));
                        if (r.ok) setConflict(false);
                      })
                    }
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
                <Button
                  size="sm"
                  icon="plus"
                  disabled={busy}
                  onClick={() => setPickFor({ kind: 'post' })}
                >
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
                      {m.assetName}{' '}
                      <span className="muted">
                        · {t('versionNo', { no: m.versionNo })} · {m.fileName}
                      </span>{' '}
                      <Badge tone={m.usable ? 'green' : 'amber'}>
                        {m.usable ? t('mediaReady') : t('mediaNotReady')}
                      </Badge>
                    </span>
                    {!readOnly ? (
                      <Button
                        size="sm"
                        disabled={busy}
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
              busy={busy}
              flagged={targetSelectionAccounts(accounts, jobs)}
              onToggle={(accountId) => void toggle(accountId)}
            />
            <div className="col" style={{ gap: 12, marginTop: 12 }} data-testid="variants">
              {post.variants.map((v) => (
                <VariantCard
                  key={v.id}
                  variant={v}
                  readOnly={readOnly}
                  busy={busy}
                  issues={issuesFor(shownIssues, v.socialAccountId)}
                  limit={limits.find(
                    (l) => l.provider === v.provider && l.accountType === v.accountType,
                  )}
                  onSaveCopy={(copy) =>
                    run(() =>
                      patch(
                        { variants: setVariantCopy(variants, v.socialAccountId, copy) },
                        t('variantSavedToast'),
                      ),
                    )
                  }
                  onMediaMode={(own) =>
                    void run(() =>
                      patch(
                        {
                          variants: setVariantMedia(
                            variants,
                            v.socialAccountId,
                            own ? mediaInputs(v.effectiveMedia) : null,
                          ),
                        },
                        t('variantSavedToast'),
                      ),
                    )
                  }
                  onRemoveMedia={(assetVersionId) =>
                    void run(() =>
                      patch(
                        {
                          variants: setVariantMedia(
                            variants,
                            v.socialAccountId,
                            mediaInputs(v.effectiveMedia).filter(
                              (m) => m.assetVersionId !== assetVersionId,
                            ),
                          ),
                        },
                        t('mediaRemovedToast'),
                      ),
                    )
                  }
                  onAttach={() => setPickFor({ kind: 'variant', accountId: v.socialAccountId })}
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
                const r = await execWrite(
                  submitPostAction(post.id, post.version, note.trim() || undefined),
                  isResubmit(post) ? t('resubmittedToast') : t('submittedToast'),
                );
                if (r.ok) setNote('');
              })
            }
            onWithdraw={() =>
              void run(() =>
                execWrite(withdrawPostAction(post.id, post.version), t('withdrawnToast')),
              )
            }
          />

          <PublishingPanel jobs={jobs} post={post} />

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
                {versions.map((v, n) => (
                  <VersionRow
                    key={v.id}
                    v={v}
                    hasPrevious={n < versions.length - 1}
                    onView={(compare) => setViewing({ version: v, compare })}
                  />
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {pickFor ? (
        <MediaPicker
          brandId={post.brandId}
          attached={attachedIds}
          onClose={() => setPickFor(null)}
          onPick={(assetVersionId) =>
            pickFor.kind === 'variant'
              ? patch(
                  {
                    variants: setVariantMedia(variants, pickFor.accountId, [
                      ...variantMediaIds(pickFor.accountId).map((id) => ({ assetVersionId: id })),
                      { assetVersionId },
                    ]),
                  },
                  t('mediaAttachedToast'),
                )
              : patch(
                  { media: [...mediaInputs(post.media), { assetVersionId }] },
                  t('mediaAttachedToast'),
                )
          }
        />
      ) : null}
      {viewing ? (
        <VersionDialog
          postId={post.id}
          version={viewing.version}
          previous={
            viewing.compare
              ? (versions[versions.findIndex((x) => x.id === viewing.version.id) + 1] ?? null)
              : null
          }
          onClose={() => setViewing(null)}
        />
      ) : null}
    </>
  );
}

function VersionRow({
  v,
  hasPrevious,
  onView,
}: {
  v: ContentVersion;
  hasPrevious: boolean;
  onView: (compare: boolean) => void;
}) {
  const t = useTranslations('studioContent.editor');
  const f = useFormat();
  return (
    <li className="row wrap" style={{ justifyContent: 'space-between' }} data-testid="version-row">
      <span>
        <b className="num">{t('versionNo', { no: f.num(v.versionNo) })}</b>{' '}
        <span className="muted">
          · {t('revision', { n: v.revision })} · {f.dateLong(v.createdAt)} ·{' '}
          {v.contentHash.slice(0, 8)}
        </span>
      </span>
      <span className="row">
        <Badge tone={v.current ? 'green' : 'gray'}>
          {v.current ? t('current') : t('superseded')}
        </Badge>
        <Button size="sm" onClick={() => onView(false)}>
          {t('viewVersion')}
        </Button>
        {hasPrevious ? (
          <Button size="sm" onClick={() => onView(true)}>
            {t('compareVersion')}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** What was frozen in a version, and (when asked) what changed since the version before it. */
function VersionDialog({
  postId,
  version,
  previous,
  onClose,
}: {
  postId: string;
  version: ContentVersion;
  previous: ContentVersion | null;
  onClose: () => void;
}) {
  const t = useTranslations('studioContent.editor');
  const f = useFormat();
  const [now, setNow] = useState<FrozenVersion | null>(null);
  const [before, setBefore] = useState<FrozenVersion | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    void (async () => {
      const a = await getVersionAction(postId, version.id);
      const b = previous ? await getVersionAction(postId, previous.id) : null;
      if (!a.ok || (b && !b.ok)) return setFailed(true);
      setNow(a.data);
      setBefore(b?.ok ? b.data : null);
    })();
  }, [postId, version.id, previous]);
  const changes =
    previous && now?.snapshot && before?.snapshot
      ? diffSnapshots(before.snapshot, now.snapshot)
      : null;
  const label = (field: string): string =>
    field.startsWith('channel:')
      ? t(`diff.${field.endsWith(':media') ? 'media' : 'copy'}`)
      : t(`diff.${field}`);
  return (
    <Modal
      open
      title={t(previous ? 'compareDialog' : 'versionDialog', { no: f.num(version.versionNo) })}
      onClose={onClose}
      width="640px"
    >
      {failed ? (
        <div className="banner danger" role="alert">
          {t('versionLoadFailed')}
        </div>
      ) : !now?.snapshot ? (
        <p className="muted">{t('loading')}</p>
      ) : (
        <div className="col" style={{ gap: 12 }} data-testid="version-detail">
          <p className="muted">
            {t('frozenAt', { date: f.dateLong(now.createdAt) })} ·{' '}
            {t('revision', { n: now.revision })} ·{' '}
            <span className="num">{now.contentHash.slice(0, 12)}</span>
          </p>
          {changes ? (
            changes.length === 0 ? (
              <p>{t('diff.none')}</p>
            ) : (
              <ul
                className="col"
                style={{ gap: 8, listStyle: 'none', padding: 0 }}
                data-testid="version-diff"
              >
                {changes.map((c) => (
                  <li key={c.field}>
                    <b>
                      {label(c.field)}
                      {c.accountName ? ` · ${c.accountName}` : ''}
                    </b>
                    <div className="muted" dir="auto">
                      − {c.before || t('diff.empty')}
                    </div>
                    <div dir="auto">+ {c.after || t('diff.empty')}</div>
                  </li>
                ))}
              </ul>
            )
          ) : (
            <>
              <h3 className="h3" dir="auto">
                {now.snapshot.title}
              </h3>
              {now.snapshot.brief ? <p dir="auto">{now.snapshot.brief}</p> : null}
              <p dir="auto">{now.snapshot.caption}</p>
              <ul className="col" style={{ gap: 8, listStyle: 'none', padding: 0 }}>
                {now.snapshot.variants.map((v) => (
                  <li key={v.socialAccountId}>
                    <b>{v.accountName}</b> <Badge>{v.provider}</Badge>
                    <div dir="auto">{v.copy}</div>
                    {v.media.length > 0 ? (
                      <div className="muted">
                        {v.media.map((m) => `${m.fileName} (v${m.versionNo})`).join(', ')}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Modal>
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
