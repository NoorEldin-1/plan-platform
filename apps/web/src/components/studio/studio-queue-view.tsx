'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Badge, Button, EmptyState, Field, Input, Modal, Textarea, useConfirm } from '@plan/ui';
import {
  cancelJobAction,
  getJobAction,
  lookupJobAction,
  resolveJobAction,
  retryJobAction,
} from '../../app/(shell)/studio/publishing-actions';
import {
  JOB_EVENT_KINDS,
  JOB_STATUSES,
  type PublishingJob,
  type PublishingJobDetail,
} from '../../lib/api/publishing';
import { JOB_TONE } from '../../lib/studio-calendar';
import { FormModal } from '../organization/form-modal';
import { usePublishingActions } from './use-publishing-actions';
import { Select } from '../controls';

export type QueueFilter = 'all' | 'attention' | (typeof JOB_STATUSES)[number];

const statusName = (ts: (k: never) => string, status: string): string =>
  (JOB_STATUSES as readonly string[]).includes(status) ? ts(status as never) : status;

function HistoryDialog({ jobId, onClose }: { jobId: string; onClose: () => void }) {
  const t = useTranslations('studioPublishing.queue');
  const tc = useTranslations('studioPublishing.common');
  const te = useTranslations('studioPublishing.events');
  const ts = useTranslations('studioPublishing.status');
  const format = useFormatter();
  const [detail, setDetail] = useState<PublishingJobDetail | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void getJobAction(jobId).then((r) => {
      if (live) setDetail(r.ok ? r.data : 'failed');
    });
    return () => {
      live = false;
    };
  }, [jobId]);
  return (
    <Modal
      open
      title={t('historyTitle')}
      onClose={onClose}
      width="560px"
      footer={<Button onClick={onClose}>{tc('close')}</Button>}
    >
      {detail === null ? (
        <p className="muted">{t('historyLoading')}</p>
      ) : detail === 'failed' || detail.events.length === 0 ? (
        <p className="muted">{t('historyEmpty')}</p>
      ) : (
        <ol className="sp-events" data-testid="job-events">
          {detail.events.map((e) => (
            <li key={e.id}>
              <strong>
                {(JOB_EVENT_KINDS as readonly string[]).includes(e.kind) ? te(e.kind) : e.kind}
              </strong>{' '}
              {e.toStatus ? (
                <span>
                  ({e.fromStatus ? statusName(ts, e.fromStatus) : '-'} {'->'}{' '}
                  {statusName(ts, e.toStatus)})
                </span>
              ) : null}{' '}
              <span className="muted">
                {format.dateTime(new Date(e.at), { dateStyle: 'short', timeStyle: 'short' })}
              </span>
              {e.code || e.message ? (
                <div className="muted sp-cell">
                  {[e.code, e.message].filter(Boolean).join(': ')}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}

function ResolveDialog({ job, onClose }: { job: PublishingJob; onClose: () => void }) {
  const t = useTranslations('studioPublishing.queue');
  const { exec } = usePublishingActions();
  const [outcome, setOutcome] = useState<'published' | 'not_published'>('not_published');
  const [providerPostId, setProviderPostId] = useState('');
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const urlOk = url.trim() === '' || /^https?:\/\/\S+$/i.test(url.trim());
  const valid = outcome === 'not_published' || (providerPostId.trim().length > 0 && urlOk);
  return (
    <FormModal
      title={t('resolveTitle')}
      submitLabel={t('submitResolve')}
      valid={valid}
      width="520px"
      onClose={onClose}
      onSubmit={async () => {
        const r = await exec(
          resolveJobAction(
            job.id,
            job.version,
            outcome === 'published'
              ? {
                  outcome,
                  providerPostId: providerPostId.trim(),
                  ...(url.trim() ? { url: url.trim() } : {}),
                  ...(note.trim() ? { note: note.trim() } : {}),
                }
              : { outcome, ...(note.trim() ? { note: note.trim() } : {}) },
          ),
          t('resolveToast'),
        );
        return r.ok ? null : r.message;
      }}
    >
      <p className="muted" style={{ margin: 0 }}>
        {t('resolveHint')}
      </p>
      <fieldset className="col" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
        <legend>{t('outcome')}</legend>
        <label className="sp-choice">
          <input
            type="radio"
            name="outcome"
            checked={outcome === 'not_published'}
            onChange={() => setOutcome('not_published')}
          />
          <span>{t('outcomeNotPublished')}</span>
        </label>
        <label className="sp-choice">
          <input
            type="radio"
            name="outcome"
            checked={outcome === 'published'}
            onChange={() => setOutcome('published')}
          />
          <span>{t('outcomePublished')}</span>
        </label>
      </fieldset>
      {outcome === 'published' ? (
        <>
          <Field label={t('providerPostId')} required>
            <Input
              value={providerPostId}
              onChange={(e) => setProviderPostId(e.target.value)}
              maxLength={200}
            />
          </Field>
          <Field label={t('postUrl')} error={urlOk ? undefined : t('urlInvalid')}>
            <Input
              type="url"
              dir="ltr"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              maxLength={2000}
            />
          </Field>
        </>
      ) : null}
      <Field label={t('note')}>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
      </Field>
    </FormModal>
  );
}

export function StudioQueueView({
  jobs,
  total,
  offset,
  limit,
  filter,
  focus = null,
  posts,
  accounts,
}: {
  jobs: PublishingJob[];
  total: number;
  offset: number;
  limit: number;
  filter: QueueFilter;
  /** The job a failure alert links to (`?job=`): shown first and highlighted even when it is not on this page. */
  focus?: PublishingJob | null;
  posts: Record<string, string>;
  accounts: Record<string, string>;
}) {
  const t = useTranslations('studioPublishing.queue');
  const tc = useTranslations('studioPublishing.common');
  const ts = useTranslations('studioPublishing.status');
  const format = useFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const { exec } = usePublishingActions();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [hinted, setHinted] = useState<Record<string, { title: string; text: string }>>({});
  const [resolving, setResolving] = useState<string | null>(null);
  const [history, setHistory] = useState<string | null>(null);

  const go = (params: { status?: string; offset?: number }) => {
    const sp = new URLSearchParams();
    const status = params.status ?? filter;
    if (status !== 'all') sp.set('status', status);
    if (params.offset) sp.set('offset', String(params.offset));
    // paging or filtering leaves the alert's job behind on purpose
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const when = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' }) : '';

  async function act(
    job: PublishingJob,
    run: () => ReturnType<typeof retryJobAction>,
    toast: string,
  ) {
    setBusy(job.id);
    setHinted(({ [job.id]: _cleared, ...rest }) => rest);
    const r = await exec(run(), toast, ['PUBLISHING_RECONCILE_FIRST']);
    setBusy(null);
    if (!r.ok && r.code === 'PUBLISHING_RECONCILE_FIRST') {
      setHinted((h) => ({
        ...h,
        [job.id]: { title: posts[job.postId] ?? tc('unknownPost'), text: r.message },
      }));
    }
  }

  async function cancelJob(job: PublishingJob) {
    const ok = await confirm({
      title: t('cancelConfirmTitle', { post: posts[job.postId] ?? tc('unknownPost') }),
      text: t('cancelConfirmText'),
      confirmLabel: t('cancelConfirmAction'),
      cancelLabel: t('cancelKeep'),
      danger: true,
    });
    if (ok) await act(job, () => cancelJobAction(job.id, job.version), t('cancelToast'));
  }

  const rows = focus ? [focus, ...jobs.filter((j) => j.id !== focus.id)] : jobs;
  useEffect(() => {
    if (focus) document.getElementById(`job-${focus.id}`)?.scrollIntoView?.({ block: 'center' });
  }, [focus]);
  const resolveJob = rows.find((j) => j.id === resolving && j.actions.canResolve);
  const needReconcile = rows.filter((j) => j.status === 'reconciliation_required').length;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(total, offset + jobs.length);

  return (
    <>
      {rows.some((j) => j.testMode) ? (
        <div className="sp-banner" role="note" data-testid="test-mode-banner">
          <Badge tone="amber">{tc('testMode')}</Badge> {tc('testModeBanner')}
        </div>
      ) : null}
      {needReconcile > 0 ? (
        <div className="sp-banner sp-warn" role="note">
          {t('reconcileWarning', { count: needReconcile })}
        </div>
      ) : null}
      {Object.entries(hinted).map(([jobId, hint]) => (
        <div key={jobId} role="alert" className="sp-banner sp-warn" data-testid="reconcile-first">
          <strong>{hint.title}</strong>
          {': '}
          {hint.text}
        </div>
      ))}
      <div className="row wrap mb">
        <Select
          aria-label={t('filterLabel')}
          value={filter}
          onChange={(v) => go({ status: v })}
          options={[
            { value: 'all', label: t('all') },
            { value: 'attention', label: t('attention') },
            ...JOB_STATUSES.map((s) => ({ value: s, label: ts(s) })),
          ]}
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState icon="clock" title={t('empty')} description={t('emptyText')} />
      ) : (
        <div className="table-wrap" role="region" aria-label={t('listLabel')} tabIndex={0}>
          <table className="table" aria-label={t('listLabel')} data-testid="queue-table">
            <thead>
              <tr>
                <th scope="col">{t('post')}</th>
                <th scope="col">{t('account')}</th>
                <th scope="col">{t('state')}</th>
                <th scope="col">{t('when')}</th>
                <th scope="col">{t('reason')}</th>
                <th scope="col">{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((j) => {
                const a = j.actions;
                const reason = [j.lastErrorCode, j.lastErrorMessage].filter(Boolean).join(': ');
                return (
                  <tr
                    key={j.id}
                    id={`job-${j.id}`}
                    data-testid="queue-row"
                    data-status={j.status}
                    data-focused={focus?.id === j.id ? 'true' : undefined}
                    aria-current={focus?.id === j.id ? 'true' : undefined}
                    className={focus?.id === j.id ? 'sp-focus' : undefined}
                  >
                    <td className="sp-cell">{posts[j.postId] ?? tc('unknownPost')}</td>
                    <td className="sp-cell">
                      {accounts[j.socialAccountId] ?? tc('unknownAccount')}{' '}
                      {j.testMode ? <Badge tone="amber">{tc('testMode')}</Badge> : null}
                    </td>
                    <td>
                      <Badge tone={JOB_TONE[j.status]}>{ts(j.status)}</Badge>
                      <div className="muted">{t('attempts', { count: j.attemptCount })}</div>
                    </td>
                    <td>
                      {j.publishedAt
                        ? t('publishedAt', { time: when(j.publishedAt) })
                        : j.runAt
                          ? t('runAt', { time: when(j.runAt) })
                          : ''}
                    </td>
                    <td className="sp-cell">
                      {reason ||
                        (j.status === 'failed' || j.status === 'reconciliation_required'
                          ? t('noReason')
                          : '')}
                    </td>
                    <td>
                      <div className="row wrap">
                        {a.canRetry ? (
                          <Button
                            size="sm"
                            loading={busy === j.id}
                            disabled={busy !== null}
                            onClick={() =>
                              act(j, () => retryJobAction(j.id, j.version), t('retryToast'))
                            }
                          >
                            {t('retry')}
                          </Button>
                        ) : null}
                        {a.canLookup ? (
                          <Button
                            size="sm"
                            loading={busy === j.id}
                            disabled={busy !== null}
                            onClick={() =>
                              act(j, () => lookupJobAction(j.id, j.version), t('lookupToast'))
                            }
                          >
                            {t('lookup')}
                          </Button>
                        ) : null}
                        {a.canResolve ? (
                          <Button
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => setResolving(j.id)}
                          >
                            {t('resolve')}
                          </Button>
                        ) : null}
                        {a.canCancel ? (
                          <Button
                            size="sm"
                            variant="danger"
                            loading={busy === j.id}
                            disabled={busy !== null}
                            onClick={() => void cancelJob(j)}
                          >
                            {t('cancel')}
                          </Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={() => setHistory(j.id)}>
                          {t('history')}
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 ? (
        <div className="row wrap mt" style={{ justifyContent: 'space-between' }}>
          <span className="muted">{t('shown', { from, to, total })}</span>
          <div className="row">
            <Button
              disabled={offset === 0}
              onClick={() => go({ offset: Math.max(0, offset - limit) })}
            >
              {t('prevPage')}
            </Button>
            <Button
              disabled={offset + limit >= total}
              onClick={() => go({ offset: offset + limit })}
            >
              {t('nextPage')}
            </Button>
          </div>
        </div>
      ) : null}

      {resolveJob ? <ResolveDialog job={resolveJob} onClose={() => setResolving(null)} /> : null}
      {history ? <HistoryDialog jobId={history} onClose={() => setHistory(null)} /> : null}
    </>
  );
}
