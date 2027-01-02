'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Drawer, Field, Textarea } from '@plan/ui';
import { decideGateAction } from '../../app/(shell)/projects/[id]/procedure/actions';
import type { ActionResult } from '../../lib/api/org';
import type { ProcedureStage, ProjectProcedure } from '../../lib/api/procedures';
import { useFormat } from '../../lib/use-format';
import { Note, SectionHead } from './panel-parts';
import { STAGE_TONE } from './stage-drawer';

/**
 * A gate of the project: the stages it checks, who may approve it and, for them, the decision itself. The project's
 * owner and managers decide here without going through the Approvals page.
 */
export function GateDrawer({
  gate: g,
  stages,
  projectId,
  approver,
  people,
  locale,
  busy,
  stageHref,
  run,
  onClose,
}: {
  gate: ProcedureStage;
  /** The stages of the gate's phase. */
  stages: ProcedureStage[];
  projectId: string;
  /** The person holding the gate's role, or the role when nobody holds it. */
  approver: string;
  people: Record<string, string>;
  locale: 'en' | 'ar';
  busy: boolean;
  stageHref: (code: string) => string;
  run: (fn: () => Promise<ActionResult<ProjectProcedure>>) => Promise<boolean>;
  onClose: () => void;
}) {
  const t = useTranslations('procedures.tab');
  const f = useFormat();
  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState('');
  const name = (s: ProcedureStage) => (locale === 'ar' ? s.nameAr || s.name : s.name);
  const work = stages.filter((s) => s.kind === 'stage' && s.status !== 'merged');
  const done = work.filter((s) => s.status === 'done').length;
  const by = g.completedByMembershipId ? people[g.completedByMembershipId] : undefined;

  const sendBack = async () => {
    const ok = await run(() =>
      decideGateAction(projectId, g.code, { decision: 'send_back', reason: reason.trim() }),
    );
    if (!ok) return;
    setReturning(false);
    setReason('');
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${g.code} ${name(g)}`}
      closeLabel={t('close')}
      subtitle={
        <Badge tone={STAGE_TONE[g.status] ?? 'gray'}>
          {t(`status.${g.status}` as 'status.locked')}
        </Badge>
      }
      footer={
        g.canDecide ? (
          returning ? (
            <>
              <Button variant="ghost" onClick={() => setReturning(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={busy || reason.trim().length < 3}
                onClick={() => void sendBack()}
                data-testid="gate-return-confirm"
              >
                {t('gate.sendBack')}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={() => setReturning(true)} data-testid="gate-return">
                {t('gate.sendBack')}
              </Button>
              <Button
                variant="primary"
                icon="check"
                loading={busy}
                onClick={() =>
                  void run(() => decideGateAction(projectId, g.code, { decision: 'approve' }))
                }
                data-testid="gate-approve"
              >
                {t('gate.approve')}
              </Button>
            </>
          )
        ) : undefined
      }
    >
      <div className="rq" data-testid="gate-drawer" data-code={g.code} data-status={g.status}>
        {g.status === 'approved' ? (
          <Note icon="check">
            {by && g.completedAt
              ? t('gate.approvedBy', { name: by, date: f.date(g.completedAt) })
              : t('gate.approved')}
          </Note>
        ) : g.status === 'rejected' ? (
          <Note icon="alert" tone="warn">
            {g.rejectionReason
              ? t('gate.returned', { reason: g.rejectionReason })
              : t('gate.returnedPlain')}
          </Note>
        ) : g.status === 'pending' ? (
          <>
            <Note icon={g.canDecide ? 'approve' : 'clock'}>
              {t(
                g.canDecide
                  ? 'gate.yourTurn'
                  : g.waitingForOther
                    ? 'gate.someoneElse'
                    : 'gate.waiting',
              )}
            </Note>
            {g.noApprover && !g.canDecide ? (
              <Note icon="alert" tone="warn" testId="gate-no-approver">
                {t('gate.noApprover')}
              </Note>
            ) : null}
          </>
        ) : (
          <Note icon="lock">{t('gate.locked')}</Note>
        )}

        <section>
          <SectionHead title={t('gate.stages')} done={done} total={work.length} />
          <ul className="rq-list">
            {work.map((s) => (
              <li key={s.code}>
                <Link
                  href={stageHref(s.code)}
                  scroll={false}
                  className="rq-row rq-stage"
                  onClick={onClose}
                >
                  <span className="wk-dot" data-status={s.status} aria-hidden="true" />
                  <span className="rq-main">
                    <span className="rq-name">
                      {s.code} {name(s)}
                    </span>
                  </span>
                  <span className="rq-sub">{t(`status.${s.status}` as 'status.locked')}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>

        {g.status === 'approved' ? null : (
          <section>
            <div className="rq-head">
              <h3>{t('gate.who')}</h3>
            </div>
            <ul className="rq-who">
              <li>
                <bdi>{approver}</bdi>
              </li>
              <li>{t('gate.leads')}</li>
            </ul>
          </section>
        )}

        {returning && g.canDecide ? (
          <Field label={t('gate.reason')} hint={t('gate.reasonHint')}>
            <Textarea
              value={reason}
              rows={3}
              maxLength={1000}
              autoFocus
              onChange={(e) => setReason(e.target.value)}
              data-testid="gate-reason"
            />
          </Field>
        ) : null}

        {g.canOpenApproval && g.approvalRequestId ? (
          <Link
            className="rq-target"
            href={`/approvals/requests/${encodeURIComponent(g.approvalRequestId)}`}
            data-testid={`gate-link-${g.code}`}
          >
            {t('openApproval')}
          </Link>
        ) : null}
      </div>
    </Drawer>
  );
}
