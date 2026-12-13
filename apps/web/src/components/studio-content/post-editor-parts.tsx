'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Field, Input, Modal, Textarea } from '@plan/ui';
import { getAssetAction, listAssetsAction } from '../../app/(shell)/studio/content-actions';
import type { ApprovalRequest } from '../../lib/api/approvals';
import type {
  AccountRef,
  Asset,
  AssetDetail,
  PostApproval,
  PostDetail,
  ProviderLimits,
  PublishJob,
  ValidationIssue,
  Variant,
} from '../../lib/api/content';
import { usePermissions } from '../../lib/session-context';
import { useFormat } from '../../lib/use-format';
import { canSubmit, canWithdraw, isResubmit } from './content-logic';
import { FileStateBadge } from './media-view';

/** Choose the accounts this post goes to. Accounts that cannot be targeted say why instead of failing later. */
export function TargetPicker({
  accounts,
  selected,
  readOnly,
  busy,
  flagged,
  published = new Set<string>(),
  onToggle,
}: {
  accounts: AccountRef[];
  /** Accounts this post is already live on (an earlier revision published there). */
  published?: ReadonlySet<string>;
  selected: string[];
  /** Accounts whose publishing needs a target selection. */
  flagged: ReadonlySet<string>;
  readOnly: boolean;
  busy: boolean;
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
        const needsSelection = flagged.has(a.id);
        const blocked = a.status !== 'connected';
        const inputId = `target-${a.id}`;
        return (
          <li key={a.id} className="row wrap" data-testid="target-option">
            <input
              id={inputId}
              type="checkbox"
              checked={checked}
              disabled={readOnly || busy || (blocked && !checked)}
              onChange={() => onToggle(a.id)}
            />
            <label htmlFor={inputId}>
              {a.displayName} <span className="muted">· {a.provider}</span>
            </label>
            {a.testMode ? <Badge tone="amber">{t('testMode')}</Badge> : null}
            {blocked ? <Badge tone="red">{t(`accountStatus.${a.status}`)}</Badge> : null}
            {published.has(a.id) ? (
              <Badge tone="green" data-testid="target-published">
                {t('alreadyPublished')}
              </Badge>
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

export function VariantCard({
  variant,
  readOnly,
  busy,
  issues,
  limit,
  onSaveCopy,
  onMediaMode,
  onRemoveMedia,
  onAttach,
}: {
  variant: Variant;
  readOnly: boolean;
  busy: boolean;
  issues: ValidationIssue[];
  limit: ProviderLimits | undefined;
  onSaveCopy: (copy: string) => Promise<unknown>;
  onMediaMode: (own: boolean) => void;
  onRemoveMedia: (assetVersionId: string) => void;
  onAttach: () => void;
}) {
  const t = useTranslations('studioContent.editor');
  const ti = useTranslations('studioContent.issues');
  const f = useFormat();
  const saved = variant.copy ?? '';
  const [copy, setCopy] = useState(saved);
  const lastSaved = useRef(saved);
  // a newer saved copy replaces the field only when the user has no unsaved typing in it
  useEffect(() => {
    if (copy === lastSaved.current) setCopy(saved);
    lastSaved.current = saved;
  }, [saved]);
  const own = variant.mediaMode === 'custom';
  const shown = copy.trim() === '' ? variant.effectiveCopy : copy;
  const length = [...shown].length;
  const over = limit?.maxTextLength != null && length > limit.maxTextLength;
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
        <Button size="sm" disabled={busy || copy === saved} onClick={() => void onSaveCopy(copy)}>
          {t('saveVariant')}
        </Button>
      ) : null}

      <div style={{ marginTop: 8 }}>
        <div className="row wrap">
          <b>{t('variantMedia')}</b>
          <Badge>{own ? t('mediaOwn') : t('mediaSame')}</Badge>
          {!readOnly ? (
            own ? (
              <>
                <Button size="sm" disabled={busy} onClick={onAttach}>
                  {t('attachMedia')}
                </Button>
                <Button size="sm" disabled={busy} onClick={() => onMediaMode(false)}>
                  {t('usePostMedia')}
                </Button>
              </>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => onMediaMode(true)}>
                {t('useOwnMedia')}
              </Button>
            )
          ) : null}
        </div>
        {variant.effectiveMedia.length === 0 ? (
          <p className="muted">{t('noMedia')}</p>
        ) : (
          <ul style={{ listStyle: 'none', padding: 0 }} data-testid="variant-media">
            {variant.effectiveMedia.map((m) => (
              <li
                key={m.assetVersionId}
                className="row wrap"
                style={{ justifyContent: 'space-between' }}
              >
                <span>
                  {m.assetName}{' '}
                  <span className="muted">· {t('versionNo', { no: f.num(m.versionNo) })}</span>
                </span>
                {own && !readOnly ? (
                  <Button size="sm" disabled={busy} onClick={() => onRemoveMedia(m.assetVersionId)}>
                    {t('removeMedia')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card" style={{ marginTop: 8 }} data-testid="channel-preview">
        <b>{t('preview.title')}</b>
        <p dir="auto" style={{ whiteSpace: 'pre-wrap' }}>
          {shown || t('preview.empty')}
        </p>
        <span className={over ? 'error-text' : 'muted'} data-testid="preview-count">
          {limit?.maxTextLength != null
            ? t('preview.count', { count: f.num(length), max: f.num(limit.maxTextLength) })
            : t('preview.countNoLimit', { count: f.num(length) })}
        </span>
        {variant.effectiveMedia.length > 0 ? (
          <span className="muted">
            {' '}
            · {t('preview.media', { count: f.num(variant.effectiveMedia.length) })}
          </span>
        ) : null}
      </div>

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

/** Attach media: the latest clean version of an asset, or any specific clean version (versions are pinned). */
export function MediaPicker({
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
  const f = useFormat();
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void listAssetsAction(brandId).then((r) => {
      if (r.ok) setAssets(r.data.items);
      else setFailed(true);
    });
  }, [brandId]);
  async function toggleVersions(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    setDetail(null);
    const r = await getAssetAction(id);
    if (r.ok) setDetail(r.data);
    else setFailed(true);
  }
  async function pick(versionId: string) {
    setBusy(true);
    const r = await onPick(versionId);
    setBusy(false);
    if (r.ok) onClose();
  }
  return (
    <Modal open title={t('attachMedia')} onClose={onClose} width="560px">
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
          style={{ gap: 10, listStyle: 'none', padding: 0 }}
          data-testid="media-picker"
        >
          {assets.map((a) => {
            const v = a.latestVersion;
            const usable = v?.file.usable === true;
            return (
              <li key={a.id} data-testid="picker-asset">
                <div className="row wrap" style={{ justifyContent: 'space-between' }}>
                  <span>
                    {a.name}{' '}
                    <span className="muted">· {v ? v.file.fileName : tm('noVersions')}</span>{' '}
                    {v ? <FileStateBadge file={v.file} /> : null}
                  </span>
                  <span className="row">
                    <Button size="sm" onClick={() => void toggleVersions(a.id)}>
                      {open === a.id ? t('hideVersions') : t('chooseVersion')}
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy || !usable || !v || attached.includes(v.id)}
                      onClick={() => v && void pick(v.id)}
                    >
                      {v && attached.includes(v.id) ? t('attached') : t('attach')}
                    </Button>
                  </span>
                </div>
                {open === a.id ? (
                  <ul
                    style={{ listStyle: 'none', paddingInlineStart: 16 }}
                    data-testid="picker-versions"
                  >
                    {detail?.id === a.id ? (
                      detail.versions.map((ver) => (
                        <li
                          key={ver.id}
                          className="row wrap"
                          style={{ justifyContent: 'space-between' }}
                        >
                          <span>
                            {t('versionNo', { no: f.num(ver.versionNo) })} · {ver.file.fileName}{' '}
                            <FileStateBadge file={ver.file} />
                          </span>
                          <Button
                            size="sm"
                            disabled={busy || !ver.file.usable || attached.includes(ver.id)}
                            onClick={() => void pick(ver.id)}
                          >
                            {attached.includes(ver.id)
                              ? t('attached')
                              : t('attachVersion', { no: f.num(ver.versionNo) })}
                          </Button>
                        </li>
                      ))
                    ) : (
                      <li className="muted">{tm('loading')}</li>
                    )}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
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

export function ApprovalPanel({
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
                      {a.displayName ?? t('unknownMember')} ·{' '}
                      {label(`approverStatus.${a.status}`, a.status)}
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

/** What the publishing jobs of this post did per channel, with the reason when one failed. */
export function PublishingPanel({ jobs, post }: { jobs: PublishJob[]; post: PostDetail }) {
  const t = useTranslations('studioContent.publishing');
  const f = useFormat();
  const name = (accountId: string) =>
    post.variants.find((v) => v.socialAccountId === accountId)?.accountName ?? t('unknownAccount');
  const label = (key: string, fallback: string) => (t.has(key) ? t(key) : fallback);
  return (
    <Card data-testid="publishing-panel">
      <h2 className="h3">{t('title')}</h2>
      {jobs.length === 0 ? (
        <p className="muted">{t('none')}</p>
      ) : (
        <ul
          className="col"
          style={{ gap: 8, listStyle: 'none', padding: 0 }}
          data-testid="publish-jobs"
        >
          {jobs.map((j) => (
            <li key={j.id}>
              <div className="row wrap" style={{ justifyContent: 'space-between' }}>
                <b>{name(j.socialAccountId)}</b>
                <Badge tone={j.status === 'published' ? 'green' : j.lastErrorCode ? 'red' : 'blue'}>
                  {label(`status.${j.status}`, j.status)}
                </Badge>
              </div>
              {j.lastErrorCode ? (
                <p className="error-text" data-testid="publish-error">
                  {label(`errors.${j.lastErrorCode}`, j.lastErrorCode)}
                </p>
              ) : null}
              <span className="muted">{f.dateLong(j.updatedAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
