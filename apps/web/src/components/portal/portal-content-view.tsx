'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, Field, Textarea } from '@plan/ui';
import { decideContentAction, downloadContentFileAction } from '../../app/(portal)/portal/actions';
import type { PortalContentDetail, PortalContentItem } from '../../lib/api/portal';
import { useFormat } from '../../lib/use-format';
import { FormModal } from '../organization/form-modal';
import { usePortalActions } from './use-portal-actions';

const tone = (status: string): 'amber' | 'green' | 'gray' =>
  status === 'pending' ? 'amber' : status === 'approved' ? 'green' : 'gray';

/** The content waiting for (or decided by) this client, linked to the frozen-version review page. */
export function PortalContentList({ items }: { items: PortalContentItem[] }) {
  const t = useTranslations('portal.content');
  const tp = useTranslations('portal.project');
  const td = useTranslations('portal.decision');
  const f = useFormat();
  const group = (list: PortalContentItem[], heading: string, id: string) =>
    list.length > 0 ? (
      <section className="pt-section" aria-labelledby={id}>
        <h2 id={id}>{heading}</h2>
        <ul className="pt-list">
          {list.map((c) => (
            <li key={c.requestId}>
              <Card className="pt-item" data-testid="portal-content-approval">
                <div className="row between wrap">
                  <h3>{c.title}</h3>
                  <Badge tone={tone(c.status)}>{tp(`approvalStatus.${c.status}`)}</Badge>
                </div>
                <p className="muted" style={{ margin: 0 }}>
                  {c.brandName}
                  {' · '}
                  {t('version', { n: c.versionNo })}
                  {' · '}
                  {f.dateLong(c.requestedAt)}
                </p>
                {c.reviewable ? (
                  <div>
                    <Link href={`/portal/approvals/content/${c.requestId}`}>
                      {t('review')}
                      <span className="sr-only">: {c.title}</span>
                    </Link>
                  </div>
                ) : c.myDecision ? (
                  <p className="muted" style={{ margin: 0 }} data-testid="content-record">
                    {td('decided', { decision: td(`kind.${c.myDecision.decision}`) })}
                    {' · '}
                    {f.dateLong(c.myDecision.decidedAt)}
                    {c.myDecision.reason ? ` — ${c.myDecision.reason}` : ''}
                  </p>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      </section>
    ) : null;
  return (
    <>
      {group(
        items.filter((c) => c.canDecide),
        t('waiting'),
        'pt-content-waiting',
      )}
      {group(
        items.filter((c) => !c.canDecide),
        t('history'),
        'pt-content-history',
      )}
    </>
  );
}

/** The exact frozen version (copy per channel, media) with the client's decision controls. */
export function PortalContentDetailView({ data }: { data: PortalContentDetail }) {
  const t = useTranslations('portal.content');
  const td = useTranslations('portal.decision');
  const tp = useTranslations('portal.project');
  const { exec } = usePortalActions();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');

  // once decided the version closes for the client: go back to the list, which keeps the read-only record
  const send = async (decision: 'approve' | 'request_changes', text?: string) => {
    const r = await exec(
      decideContentAction(data.requestId, {
        decision,
        ...(text ? { reason: text } : {}),
        resourceRevision: data.revision,
      }),
      td('sent'),
    );
    if (r.ok) router.push('/portal/approvals');
    return r;
  };

  async function open(fileId: string) {
    const r = await exec(downloadContentFileAction(data.requestId, fileId), null);
    if (r.ok) window.location.assign(r.data.url);
  }

  return (
    <div data-testid="portal-content-detail">
      <div className="mb">
        <Link href="/portal/approvals">{t('back')}</Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{data.title}</h1>
          <p className="muted row gap-sm">
            <Badge tone={tone(data.status)}>{tp(`approvalStatus.${data.status}`)}</Badge>
            <span>
              {data.brandName}
              {' · '}
              {t('version', { n: data.versionNo })}
            </span>
          </p>
          <p className="muted">{t('frozen')}</p>
        </div>
      </div>

      {data.brief ? (
        <section className="pt-section" aria-labelledby="pc-brief">
          <h2 id="pc-brief">{t('brief')}</h2>
          <p>{data.brief}</p>
        </section>
      ) : null}
      {data.caption ? (
        <section className="pt-section" aria-labelledby="pc-caption">
          <h2 id="pc-caption">{t('caption')}</h2>
          <p>{data.caption}</p>
        </section>
      ) : null}

      <section className="pt-section" aria-labelledby="pc-channels">
        <h2 id="pc-channels">{t('channels')}</h2>
        <ul className="pt-list">
          {data.variants.map((v) => (
            <li key={`${v.provider}:${v.accountName}`}>
              <Card className="pt-item" data-testid="portal-content-variant">
                <h3>
                  {v.accountName} <span className="muted">({v.provider})</span>
                </h3>
                <p style={{ margin: 0 }}>{v.copy}</p>
                {v.media.length === 0 ? (
                  <p className="muted" style={{ margin: 0 }}>
                    {t('noMedia')}
                  </p>
                ) : (
                  <ul className="pt-list" aria-label={t('media')}>
                    {v.media.map((m) => (
                      <li key={m.fileId} className="row between wrap">
                        <span>{m.fileName}</span>
                        <Button
                          icon="download"
                          onClick={() => open(m.fileId)}
                          data-testid="content-media-open"
                          aria-label={t('open', { name: m.fileName })}
                        >
                          {t('open', { name: m.fileName })}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </li>
          ))}
        </ul>
      </section>

      {data.canDecide ? (
        <>
          <div className="row wrap" role="group" aria-label={td('group', { name: data.title })}>
            <Button
              variant="dark"
              icon="check"
              loading={busy}
              onClick={async () => {
                setBusy(true);
                await send('approve');
                setBusy(false);
              }}
              data-testid="decision-approve"
            >
              {td('approve')}
            </Button>
            <Button
              onClick={() => {
                setReason('');
                setAsking(true);
              }}
              data-testid="decision-changes"
            >
              {td('requestChanges')}
            </Button>
          </div>
          {asking ? (
            <FormModal
              title={t('changesAsk')}
              submitLabel={td('submit')}
              valid={reason.trim().length > 0}
              onClose={() => setAsking(false)}
              onSubmit={async () => {
                const r = await send('request_changes', reason.trim());
                return r.ok ? null : r.message;
              }}
            >
              <Field label={td('reason')} required>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={4}
                  maxLength={2000}
                  autoFocus
                />
              </Field>
            </FormModal>
          ) : null}
        </>
      ) : data.myDecision ? (
        <p className="muted" data-testid="my-decision">
          {td('decided', { decision: td(`kind.${data.myDecision.decision}`) })}
          {data.myDecision.reason ? ` — ${data.myDecision.reason}` : ''}
        </p>
      ) : null}
    </div>
  );
}

export function PortalContentNotFound() {
  const t = useTranslations('portal.content');
  return (
    <>
      <h1 className="sr-only">{t('notFoundTitle')}</h1>
      <div data-testid="portal-content-not-found">
        <p>{t('notFoundTitle')}</p>
        <p className="muted">{t('notFoundText')}</p>
        <Link href="/portal/approvals">{t('back')}</Link>
      </div>
    </>
  );
}
