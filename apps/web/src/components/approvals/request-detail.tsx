'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Avatar, Badge, Button, Card, Icon, Progress, Textarea, Field, useToast } from '@plan/ui';
import { cancelRequestAction } from '../../app/(shell)/approvals/actions';
import type { ApprovalRequest, ApprovalStep } from '../../lib/api/approvals';
import { diffData, display } from '../../lib/approvals/diff';
import { useFormat } from '../../lib/use-format';
import { FormModal } from '../organization/form-modal';
import { DecideForm } from './decide-form';
import { DECISION_ICON, DECISION_TONE, REQUEST_TONE, STEP_TONE, shortId } from './labels';
import { SubmitDialog } from './submit-dialog';
import { useRequestLabel, useResourceTypeLabel } from './resource-type';
import { useErrorMessage } from './use-approval-actions';
import type { ApprovalTemplate } from '../../lib/api/approvals';

export function RequestStatusBadge({
  status,
  testId = 'request-status',
}: {
  status: ApprovalRequest['status'];
  testId?: string | undefined;
}) {
  const t = useTranslations('approvals.status');
  return (
    <Badge tone={REQUEST_TONE[status]} dot data-testid={testId}>
      {t(status)}
    </Badge>
  );
}

function ruleText(t: ReturnType<typeof useTranslations>, step: ApprovalStep): string {
  const total = step.approvers.length;
  if (step.rule.mode === 'quorum')
    return t('rule.quorum', { required: step.rule.required ?? 1, total });
  return t(`rule.${step.rule.mode === 'any' ? 'any' : 'all'}`, { total });
}

export function StepProgress({ request }: { request: ApprovalRequest }) {
  const t = useTranslations('approvals.detail');
  const ts = useTranslations('approvals.stepStatus');
  const td = useTranslations('approvals.decide.kind');
  const f = useFormat();
  return (
    <Card className="ap-card">
      <div className="card-head">
        <div>
          <h2 className="h3">{t('stepsTitle')}</h2>
          <p className="sub muted">
            {t('stepsSub', { done: request.progress.completed, total: request.progress.total })}
          </p>
        </div>
      </div>
      <Progress
        value={
          request.progress.total ? (request.progress.completed / request.progress.total) * 100 : 0
        }
        label={t('progressLabel')}
        brand
      />
      <ol className="ap-steps" style={{ marginTop: 16 }} data-testid="steps">
        {request.steps.map((step) => (
          <li
            key={step.id}
            className={`ap-step s-${step.status === 'changes_requested' ? 'changes' : step.status}`}
            data-testid="step"
            data-status={step.status}
          >
            <span className="ap-step-mark" aria-hidden="true">
              <Icon
                name={
                  step.status === 'approved'
                    ? 'check'
                    : step.status === 'rejected'
                      ? 'x'
                      : step.status === 'changes_requested'
                        ? 'edit'
                        : step.status === 'active'
                          ? 'clock'
                          : 'minus'
                }
                size={14}
              />
            </span>
            <div className="ap-step-body">
              <div className="row wrap" style={{ gap: 8 }}>
                <h3 className="h3">
                  {step.index + 1}. {step.name}
                </h3>
                <Badge tone={STEP_TONE[step.status] ?? 'gray'}>{ts(step.status)}</Badge>
                {step.exceptionRouted ? <Badge tone="violet">{t('exceptionRouted')}</Badge> : null}
                {step.unroutable ? <Badge tone="red">{t('unroutable')}</Badge> : null}
              </div>
              <p className="muted ap-p">{ruleText(t as never, step)}</p>
              {step.status === 'skipped' ? (
                <p className="muted ap-p">{t('skippedByCondition')}</p>
              ) : null}
              {step.dueAt && step.status === 'active' ? (
                <span className="ap-due">
                  <Icon name="clock" size={13} /> {t('dueAt', { when: f.date(step.dueAt) })}
                </span>
              ) : null}
              {step.escalatedAt ? (
                <span className="muted" style={{ fontSize: 'var(--fs-sm)' }}>
                  {t('escalatedAt', { when: f.date(step.escalatedAt) })}
                </span>
              ) : null}
              <ul className="ap-deleg">
                {step.approvers.map((a) => (
                  <li key={a.membershipId} data-testid="step-approver">
                    <div className="row" style={{ gap: 8 }}>
                      <Avatar name={a.displayName ?? shortId(a.membershipId)} decorative />
                      <b>{a.displayName ?? shortId(a.membershipId)}</b>
                      {a.source !== 'resolved' ? (
                        <Badge tone="violet">{t(`source.${a.source}`)}</Badge>
                      ) : null}
                      {a.decision ? (
                        <Badge tone={DECISION_TONE[a.decision.decision] ?? 'gray'}>
                          {td(a.decision.decision as 'approve')}
                        </Badge>
                      ) : (
                        <span className="muted">
                          {a.status === 'pending' ? t('waiting') : t('closedApprover')}
                        </span>
                      )}
                    </div>
                    {a.decision?.actor.membershipId !== undefined &&
                    a.decision.actor.membershipId !== a.membershipId ? (
                      <span className="muted">
                        {t('decidedBy', {
                          name:
                            a.decision.actor.displayName ?? shortId(a.decision.actor.membershipId),
                        })}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function RevisionCard({
  request,
  previous,
}: {
  request: ApprovalRequest;
  previous: ApprovalRequest | null;
}) {
  const t = useTranslations('approvals.detail');
  const f = useFormat();
  const changes = previous ? diffData(previous.data, request.data) : null;
  const visible = changes ? changes.filter((c) => c.kind !== 'same') : null;
  return (
    <Card className="ap-card" data-testid="revision-card">
      <div className="card-head">
        <div>
          <h2 className="h3">{t('revisionTitle')}</h2>
          <p className="sub muted">
            {previous
              ? t('revisionDiffSub', {
                  from: previous.resourceRevision,
                  to: request.resourceRevision,
                })
              : t('revisionFirstSub')}
          </p>
        </div>
      </div>
      {previous && visible ? (
        <>
          <div className="ap-diff-head">
            <div>
              <b>{t('revisionN', { n: previous.resourceRevision })}</b>
              <span className="muted">{f.date(previous.createdAt)}</span>
            </div>
            <div>
              <b>{t('revisionN', { n: request.resourceRevision })}</b>
              <span className="muted">{f.date(request.createdAt)}</span>
            </div>
          </div>
          {visible.length === 0 ? (
            <p className="muted ap-p" data-testid="diff-empty">
              {t('noDataChanges')}
            </p>
          ) : (
            <div data-testid="diff">
              {visible.map((c) => (
                <div key={c.key} className="ap-diff-row" data-testid="diff-row" data-kind={c.kind}>
                  <div className="ap-diff-label">
                    {c.key} · {t(`diff.${c.kind}`)}
                  </div>
                  <div className="ap-diff-pair">
                    <div className="ap-dv old">
                      {c.before === null ? (
                        <span className="muted">—</span>
                      ) : (
                        <span>{c.before}</span>
                      )}
                    </div>
                    <div className="ap-dv new">
                      {c.after === null ? <span className="muted">—</span> : c.after}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <dl className="ap-dl" data-testid="submitted-data">
          {Object.keys(request.data).length === 0 ? (
            <p className="muted ap-p">{t('noData')}</p>
          ) : (
            Object.entries(request.data).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{display(v)}</dd>
              </div>
            ))
          )}
        </dl>
      )}
      {request.revisions.length > 1 ? (
        <>
          <h3 className="h3" style={{ marginTop: 18 }}>
            {t('allRevisions')}
          </h3>
          <ul className="ap-deleg" style={{ marginTop: 8 }} data-testid="revisions">
            {request.revisions.map((r) => (
              <li key={r.id}>
                <div className="row wrap" style={{ gap: 8 }}>
                  {r.id === request.id ? (
                    <b aria-current="page">{t('revisionN', { n: r.resourceRevision })}</b>
                  ) : (
                    <Link className="ap-link" href={`/approvals/requests/${r.id}`}>
                      <span>{t('revisionN', { n: r.resourceRevision })}</span>
                    </Link>
                  )}
                  <RequestStatusBadge
                    status={r.status as ApprovalRequest['status']}
                    testId="revision-status"
                  />
                  <span className="muted">{f.date(r.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </Card>
  );
}

function HistoryCard({ request }: { request: ApprovalRequest }) {
  const t = useTranslations('approvals.detail');
  const td = useTranslations('approvals.decide.kind');
  const f = useFormat();
  return (
    <Card className="ap-card">
      <div className="card-head">
        <h2 className="h3">{t('historyTitle')}</h2>
      </div>
      {request.decisions.length === 0 ? (
        <p className="muted ap-p" data-testid="history-empty">
          {t('historyEmpty')}
        </p>
      ) : (
        <ol className="ap-tl" data-testid="history">
          {request.decisions.map((d) => (
            <li key={d.id} data-testid="history-item" data-decision={d.decision}>
              <span
                className={`ap-tl-dot ap-t-${DECISION_TONE[d.decision] ?? 'gray'}`}
                aria-hidden="true"
              >
                <Icon name={DECISION_ICON[d.decision] ?? 'check'} size={14} />
              </span>
              <div className="ap-tl-body">
                <b>{d.approver.displayName ?? shortId(d.approver.membershipId)}</b>{' '}
                {td(d.decision as 'approve')}
                {d.actor.membershipId !== d.approver.membershipId ? (
                  <span className="muted">
                    {' '}
                    (
                    {t('decidedBy', { name: d.actor.displayName ?? shortId(d.actor.membershipId) })}
                    )
                  </span>
                ) : null}
                <span className="muted">
                  {' · '}
                  {t('stepN', { n: d.stepIndex + 1 })}
                  {' · '}
                  {t('revisionN', { n: d.resourceRevision })}
                </span>
                {d.reason ? <q>{d.reason}</q> : null}
                <div className="ap-tl-meta muted">
                  {f.dateLong(d.createdAt)} {f.time(d.createdAt)}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function DecisionPanel({ request }: { request: ApprovalRequest }) {
  const t = useTranslations('approvals.detail');
  const router = useRouter();
  const toast = useToast();
  const active = request.steps.find((s) => s.status === 'active');
  const my = request.my;
  if (request.status === 'pending' && my.canDecide && active) {
    return (
      <Card className="ap-card ap-decide" data-testid="decision-panel">
        <div className="card-head">
          <h2 className="h3">{t('yourDecision')}</h2>
        </div>
        {my.viaDelegationId ? <p className="muted ap-p">{t('viaDelegation')}</p> : null}
        <DecideForm
          target={{
            requestId: request.id,
            resourceRevision: request.resourceRevision,
            stepId: active.id,
            onBehalfOf: my.viaDelegationId ? my.approverMembershipId : null,
          }}
          onReload={() => router.refresh()}
          onDone={() => {
            toast(t('decisionSaved'), { tone: 'green', icon: 'check' });
            router.refresh();
          }}
        />
      </Card>
    );
  }
  return (
    <Card className="ap-card ap-decide is-off" data-testid="decision-panel-off">
      <div className="card-head">
        <h2 className="h3">{t('yourDecision')}</h2>
      </div>
      <p className="muted ap-p" data-testid="no-decision-reason">
        {request.status !== 'pending' ? t('notPending') : t('notAssigned')}
      </p>
    </Card>
  );
}

export function RequestDetail({
  request,
  previous,
  templates,
  canSubmit,
}: {
  request: ApprovalRequest;
  previous: ApprovalRequest | null;
  templates: ApprovalTemplate[];
  canSubmit: boolean;
}) {
  const t = useTranslations('approvals');
  const f = useFormat();
  const typeLabel = useResourceTypeLabel();
  const message = useErrorMessage();
  const router = useRouter();
  const toast = useToast();
  const [cancelling, setCancelling] = useState(false);
  const [resubmitting, setResubmitting] = useState(false);
  const [reason, setReason] = useState('');
  const resourceLabel = useRequestLabel()(request);
  const closedWithFeedback =
    (request.status === 'changes_requested' || request.status === 'rejected') &&
    request.finalReason;

  return (
    <>
      <div className="ap-dhead">
        <div>
          <nav className="crumbs" aria-label={t('detail.breadcrumb')}>
            <Link href="/approvals/mine">{t('tabs.mine')}</Link>
          </nav>
          <h1 data-testid="request-title" dir="auto">
            {resourceLabel}
          </h1>
          <div className="row wrap ap-dhead-b" style={{ gap: 8 }}>
            <RequestStatusBadge status={request.status} />
            <Badge tone="gray">{t('revisionShort', { n: request.resourceRevision })}</Badge>
            <Badge tone="gray">
              {request.templateKey} v{request.templateVersion}
            </Badge>
          </div>
        </div>
        <div className="row wrap">
          {request.resourceType === 'content_post' ? (
            <Link
              className="btn"
              href={`/approvals/content/${request.id}`}
              data-testid="open-content-preview"
            >
              <Icon name="eye" size={15} />
              <span>{t('content.openPreview')}</span>
            </Link>
          ) : null}
          {request.subject ? (
            <Link className="btn" href={request.subject.link} data-testid="open-subject">
              <span>{t('inbox.openResource')}</span>
            </Link>
          ) : null}
          {request.status === 'changes_requested' &&
          canSubmit &&
          request.resourceType !== 'content_post' ? (
            <Button
              variant="dark"
              icon="send"
              onClick={() => setResubmitting(true)}
              data-testid="resubmit"
            >
              {t('detail.resubmit')}
            </Button>
          ) : null}
          {request.my.canCancel && request.status === 'pending' ? (
            <Button icon="x" onClick={() => setCancelling(true)} data-testid="cancel-request">
              {t('detail.cancel')}
            </Button>
          ) : null}
        </div>
      </div>

      {request.status === 'superseded' ? (
        <div
          className="banner info"
          role="status"
          data-testid="superseded-banner"
          style={{ marginBottom: 16 }}
        >
          {t('detail.supersededBanner')}{' '}
          {request.revisions.length > 0 ? (
            <Link
              className="ap-link"
              href={`/approvals/requests/${request.revisions[request.revisions.length - 1]!.id}`}
            >
              <span>{t('detail.openLatest')}</span>
            </Link>
          ) : null}
        </div>
      ) : null}
      {closedWithFeedback ? (
        <div
          className={`ap-fb ${request.status === 'rejected' ? 'neg' : 'warn'}`}
          style={{ marginBottom: 16 }}
          data-testid="feedback"
        >
          <Icon name={request.status === 'rejected' ? 'x' : 'edit'} size={16} />
          <div>
            <b>
              {request.status === 'rejected' ? t('detail.rejectedWith') : t('detail.changesWith')}
              {request.closedBy?.displayName ? ` · ${request.closedBy.displayName}` : ''}
            </b>
            <q>{request.finalReason}</q>
          </div>
        </div>
      ) : null}

      <Card className="ap-card ap-metacard">
        <dl className="ap-meta">
          <div>
            <dt>{t('detail.submitter')}</dt>
            <dd>{request.submitter.displayName ?? shortId(request.submitter.membershipId)}</dd>
          </div>
          <div>
            <dt>{t('detail.submittedAt')}</dt>
            <dd>
              {f.dateLong(request.createdAt)} {f.time(request.createdAt)}
            </dd>
          </div>
          <div>
            <dt>{t('detail.resource')}</dt>
            <dd>{typeLabel(request.resourceType)}</dd>
          </div>
          <div>
            <dt>{t('detail.resourceId')}</dt>
            <dd style={{ overflowWrap: 'anywhere' }}>{request.resourceId}</dd>
          </div>
          {request.closedAt ? (
            <div>
              <dt>{t('detail.closedAt')}</dt>
              <dd>{f.dateLong(request.closedAt)}</dd>
            </div>
          ) : null}
        </dl>
      </Card>

      <div className="ap-detail">
        <div className="ap-col">
          <StepProgress request={request} />
          <RevisionCard request={request} previous={previous} />
        </div>
        <div className="ap-col ap-side">
          <DecisionPanel request={request} />
          <HistoryCard request={request} />
        </div>
      </div>

      {cancelling ? (
        <FormModal
          title={t('detail.cancelTitle')}
          submitLabel={t('detail.cancelConfirm')}
          onClose={() => setCancelling(false)}
          onSubmit={async () => {
            const result = await cancelRequestAction(request.id, reason.trim() || undefined);
            if (!result.ok) return message(result.error);
            toast(t('detail.cancelled'), { tone: 'green', icon: 'check' });
            router.refresh();
            return null;
          }}
        >
          <p className="ap-p">{t('detail.cancelText')}</p>
          <Field label={t('detail.cancelReason')}>
            <Textarea
              rows={3}
              maxLength={2000}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
        </FormModal>
      ) : null}
      {resubmitting ? (
        <SubmitDialog
          resubmit
          templates={templates}
          initial={{
            templateKey: request.templateKey,
            resourceType: request.resourceType,
            resourceId: request.resourceId,
            revision: request.resourceRevision + 1,
            data: request.data,
          }}
          onClose={() => setResubmitting(false)}
        />
      ) : null}
    </>
  );
}
