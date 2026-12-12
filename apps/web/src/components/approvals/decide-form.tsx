'use client';

import { useTranslations } from 'next-intl';
import { useId, useState, type FormEvent } from 'react';
import { Button, Field, Icon, Textarea } from '@plan/ui';
import { decideAction } from '../../app/(shell)/approvals/actions';
import type { DecisionKind } from '../../lib/api/approvals';
import { DECISION_ICON, STALE_CODES } from './labels';
import { useErrorMessage } from './use-approval-actions';

export interface DecideTarget {
  requestId: string;
  resourceRevision: number;
  stepId: string;
  /** The delegator's membership when the caller decides under a delegation. */
  onBehalfOf?: string | null;
}

const KINDS: DecisionKind[] = ['approve', 'request_changes', 'reject'];

/**
 * Decision form: approve / request changes / reject, with a reason (required unless approving). The server is the
 * authority: when it refuses (stale revision, request already closed, not assigned...) the exact reason is shown
 * here and the page is offered a reload instead of silently losing the decision.
 */
export function DecideForm({
  target,
  initial = 'approve',
  onDone,
  onReload,
  formId,
  hideSubmit,
  onBusyChange,
}: {
  target: DecideTarget;
  initial?: DecisionKind;
  /** Called after the server accepted the decision. */
  onDone: () => void;
  onReload: () => void;
  formId?: string;
  hideSubmit?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const t = useTranslations('approvals.decide');
  const message = useErrorMessage();
  const group = useId();
  const [kind, setKind] = useState<DecisionKind>(initial);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ code: string; text: string } | null>(null);
  const needsReason = kind !== 'approve';
  const missingReason = needsReason && reason.trim() === '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || missingReason) return;
    setBusy(true);
    onBusyChange?.(true);
    setFailure(null);
    const result = await decideAction(target.requestId, {
      decision: kind,
      resourceRevision: target.resourceRevision,
      stepId: target.stepId,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(target.onBehalfOf ? { onBehalfOf: target.onBehalfOf } : {}),
    });
    setBusy(false);
    onBusyChange?.(false);
    if (result.ok) onDone();
    else setFailure({ code: result.error.code, text: message(result.error) });
  }

  return (
    <form
      id={formId}
      className="col"
      style={{ gap: 14 }}
      onSubmit={submit}
      noValidate
      data-testid="decide-form"
    >
      <fieldset className="ap-opts" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only">{t('legend')}</legend>
        {KINDS.map((k) => (
          <label
            key={k}
            className={`ap-opt o-${k === 'request_changes' ? 'changes' : k}${kind === k ? ' on' : ''}`}
          >
            <input
              type="radio"
              name={group}
              value={k}
              checked={kind === k}
              onChange={() => setKind(k)}
              data-testid={`decision-${k}`}
            />
            <Icon name={DECISION_ICON[k]!} size={18} />
            <span>{t(`kind.${k}`)}</span>
          </label>
        ))}
      </fieldset>
      <Field
        label={needsReason ? t('reasonRequired') : t('reasonOptional')}
        hint={needsReason ? t('reasonHint') : undefined}
        required={needsReason}
      >
        <Textarea
          rows={3}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          data-testid="decision-reason"
        />
      </Field>
      {failure ? (
        <div
          className="banner danger"
          role="alert"
          data-testid="decide-error"
          data-code={failure.code}
        >
          <div className="col" style={{ gap: 6 }}>
            <span>{failure.text}</span>
            {STALE_CODES.has(failure.code) ? (
              <div>
                <Button size="sm" type="button" icon="refresh" onClick={onReload}>
                  {t('reload')}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {hideSubmit ? null : (
        <div className="row ap-decide-act">
          <Button
            type="submit"
            variant="dark"
            loading={busy}
            disabled={missingReason}
            data-testid="decision-submit"
          >
            {t('submit')}
          </Button>
        </div>
      )}
    </form>
  );
}
