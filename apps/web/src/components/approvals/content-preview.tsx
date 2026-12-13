'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, Icon, useToast } from '@plan/ui';
import { downloadLinkAction } from '../files/actions';
import type { ApprovalRequest } from '../../lib/api/approvals';
import type { ContentApprovalPreview, FrozenMedia } from '../../lib/api/content-approvals';
import { useFormat } from '../../lib/use-format';
import { shortId } from './labels';
import { DecisionPanel, RequestStatusBadge, StepProgress } from './request-detail';

const KIND_ICON = { image: 'image', video: 'video', document: 'file' } as const;

function MediaRow({ media }: { media: FrozenMedia }) {
  const t = useTranslations('approvals.content');
  const f = useFormat();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function open() {
    setBusy(true);
    const res = await downloadLinkAction(media.fileId);
    setBusy(false);
    if (!res.ok) return toast(t('openFailed'), { tone: 'red', icon: 'alert' });
    window.open(res.data.url, '_blank', 'noopener,noreferrer');
  }
  return (
    <li className="ap-cp-media" data-testid="frozen-media">
      <Icon name={KIND_ICON[media.kind]} size={18} />
      <div className="ap-cp-media-body">
        <b dir="auto" className="ap-cp-name">
          {media.fileName}
        </b>
        <span className="muted">
          {t(`kind.${media.kind}`)} · {t('assetVersion', { n: media.versionNo })} ·{' '}
          {t('size', { kb: f.num(Math.max(1, Math.round(media.sizeBytes / 1024))) })}
        </span>
        <code className="ap-cp-hash" title={media.sha256} dir="ltr">
          {t('checksum')} {media.sha256.slice(0, 12)}
        </code>
      </div>
      <Button
        size="sm"
        icon="download"
        loading={busy}
        onClick={open}
        aria-label={t('openFile', { name: media.fileName })}
      >
        {t('open')}
      </Button>
    </li>
  );
}

/**
 * What an approver reviews: the FROZEN version a request is bound to, rendered from the stored snapshot (never from
 * the live post), per channel with its copy and the exact media asset versions, next to the decision.
 */
export function ContentApprovalPreviewView({ preview }: { preview: ContentApprovalPreview }) {
  const t = useTranslations('approvals.content');
  const ta = useTranslations('approvals');
  const f = useFormat();
  const { post, version, snapshot, request } = preview;
  const who = version.frozenBy.displayName ?? shortId(version.frozenBy.membershipId);
  return (
    <>
      <div className="ap-dhead">
        <div>
          <nav className="crumbs" aria-label={ta('detail.breadcrumb')}>
            <Link href="/approvals/inbox">{ta('tabs.inbox')}</Link>
          </nav>
          <h1 data-testid="content-title" dir="auto">
            {snapshot.title}
          </h1>
          <div className="row wrap ap-dhead-b" style={{ gap: 8 }}>
            {request ? (
              <RequestStatusBadge status={request.status} />
            ) : (
              <Badge tone="gray">{preview.requestStatus}</Badge>
            )}
            <Badge tone="dark" data-testid="content-version">
              {t('version', { n: version.versionNo })}
            </Badge>
            <Badge tone="gray">{ta('revisionShort', { n: version.revision })}</Badge>
            <Badge tone="gray" dir="auto">
              {post.brandName}
            </Badge>
          </div>
        </div>
        {request ? (
          <Link className="btn" href={`/approvals/requests/${request.id}`}>
            <Icon name="history" size={15} />
            <span>{t('openRecord')}</span>
          </Link>
        ) : null}
      </div>

      {post.stale ? (
        <div
          className="banner warn"
          role="status"
          data-testid="stale-banner"
          style={{ marginBottom: 16 }}
        >
          {t('stale')}
        </div>
      ) : null}
      {version.verified ? null : (
        <div
          className="banner danger"
          role="alert"
          data-testid="unverified-banner"
          style={{ marginBottom: 16 }}
        >
          {t('unverified')}
        </div>
      )}

      <Card className="ap-card ap-metacard">
        <dl className="ap-meta">
          <div>
            <dt>{t('frozenBy')}</dt>
            <dd>{who}</dd>
          </div>
          <div>
            <dt>{t('frozenAt')}</dt>
            <dd>
              {f.dateLong(version.frozenAt)} {f.time(version.frozenAt)}
            </dd>
          </div>
          <div>
            <dt>{t('hash')}</dt>
            <dd>
              <code dir="ltr" title={version.contentHash} data-testid="content-hash">
                {version.contentHash.slice(0, 16)}
              </code>{' '}
              {version.verified ? (
                <Badge tone="green" data-testid="verified-badge">
                  {t('verified')}
                </Badge>
              ) : null}
            </dd>
          </div>
        </dl>
      </Card>

      <div className="ap-detail">
        <div className="ap-col">
          <Card className="ap-card">
            <div className="card-head">
              <div>
                <h2 className="h3">{t('postTitle')}</h2>
                {snapshot.brief ? (
                  <p className="sub muted" dir="auto">
                    {snapshot.brief}
                  </p>
                ) : null}
              </div>
            </div>
            <h3 className="h3">{t('baseCaption')}</h3>
            <pre className="ap-cp-copy" dir="auto" data-testid="base-caption">
              {snapshot.caption || t('noCopy')}
            </pre>
          </Card>

          <section aria-labelledby="cp-channels">
            <h2 className="h3" id="cp-channels" style={{ margin: '4px 0 12px' }}>
              {t('channels', { count: snapshot.variants.length })}
            </h2>
            <div className="ap-cp-variants">
              {snapshot.variants.map((v) => (
                <Card key={v.socialAccountId} className="ap-card" data-testid="frozen-variant">
                  <div className="card-head">
                    <div>
                      <h3 className="h3" dir="auto">
                        {v.accountName}
                      </h3>
                      <p className="sub muted">
                        {v.provider} · {v.accountType}
                      </p>
                    </div>
                  </div>
                  <pre className="ap-cp-copy" dir="auto" data-testid="variant-copy">
                    {v.copy || t('noCopy')}
                  </pre>
                  {v.media.length === 0 ? (
                    <p className="muted ap-p">{t('noMedia')}</p>
                  ) : (
                    <ul className="ap-cp-medias" aria-label={t('mediaOf', { name: v.accountName })}>
                      {v.media.map((m) => (
                        <MediaRow key={m.assetVersionId} media={m} />
                      ))}
                    </ul>
                  )}
                </Card>
              ))}
            </div>
          </section>
        </div>
        <div className="ap-col ap-side">
          {request ? (
            <>
              <DecisionPanel request={request as ApprovalRequest} />
              <StepProgress request={request as ApprovalRequest} />
            </>
          ) : (
            <Card className="ap-card ap-decide is-off">
              <p className="muted ap-p">{t('viewOnly')}</p>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
