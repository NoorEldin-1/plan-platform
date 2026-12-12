'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, Textarea } from '@plan/ui';
import { decideAction } from '../../app/(portal)/portal/actions';
import type { ClientDecision, PortalApprovalState } from '../../lib/api/portal';
import { FormModal } from '../organization/form-modal';
import { usePortalActions } from './use-portal-actions';

/**
 * Approve / request changes / reject for ONE shared revision. The revision the client sees is sent with the
 * decision: if staff shared another one meanwhile, the API refuses and the page reloads with what is current.
 */
export function DecisionControls({
  approval,
  subject,
}: {
  approval: PortalApprovalState;
  /** Name of the deliverable, for screen readers. */
  subject: string;
}) {
  const t = useTranslations('portal.decision');
  const { exec } = usePortalActions();
  const [asking, setAsking] = useState<Exclude<ClientDecision, 'approve'> | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState('');

  if (!approval.canDecide) {
    return approval.myDecision ? (
      <p className="muted" data-testid="my-decision">
        {t('decided', { decision: t(`kind.${approval.myDecision.decision}`) })}
        {approval.myDecision.reason ? ` — ${approval.myDecision.reason}` : ''}
      </p>
    ) : null;
  }

  const send = (decision: ClientDecision, text?: string) =>
    exec(
      decideAction(approval.requestId, {
        decision,
        ...(text ? { reason: text } : {}),
        resourceRevision: approval.revision,
      }),
      t('sent'),
    );

  return (
    <>
      <div className="row wrap" role="group" aria-label={t('group', { name: subject })}>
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
          {t('approve')}
        </Button>
        <Button
          onClick={() => {
            setReason('');
            setAsking('request_changes');
          }}
          data-testid="decision-changes"
        >
          {t('requestChanges')}
        </Button>
        <Button
          onClick={() => {
            setReason('');
            setAsking('reject');
          }}
          data-testid="decision-reject"
        >
          {t('reject')}
        </Button>
      </div>
      {asking ? (
        <FormModal
          title={t(`ask.${asking}`)}
          submitLabel={t('submit')}
          valid={reason.trim().length > 0}
          onClose={() => setAsking(null)}
          onSubmit={async () => {
            const r = await send(asking, reason.trim());
            return r.ok ? null : r.message;
          }}
        >
          <Field label={t('reason')} required>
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
  );
}
