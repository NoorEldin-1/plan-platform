'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, Icon, Modal, type BadgeTone } from '@plan/ui';
import { applyProposalAction, rejectProposalAction } from '../../app/(shell)/ai/actions';
import { PROPOSAL_PERMISSION, type AiProposal, type ProposalStatus } from '../../lib/api/ai';
import { hasPermission } from '../../lib/permissions';
import { useFormat } from '../../lib/use-format';

export const KNOWN_ERRORS = [
  'FORBIDDEN',
  'NOT_FOUND',
  'VALIDATION_FAILED',
  'AI_OUTPUT_INVALID',
  'AI_PROPOSAL_TAMPERED',
  'AI_PROPOSAL_INVALID',
  'AI_PROPOSAL_STALE',
  'AI_PROPOSAL_EXPIRED',
  'AI_PROPOSAL_NOT_PENDING',
  'AI_PROPOSAL_PARTIALLY_APPLIED',
  'FEATURE_DISABLED',
];

interface ItemView {
  title: string;
  detail: string;
}

/** The exact items a proposal would create, as stored (what the person reviews is what is applied). */
export function proposalItems(p: AiProposal): ItemView[] {
  const payload = p.payload as Record<string, unknown>;
  if (p.action === 'tasks.create') {
    return ((payload.tasks as { title: string; description: string }[]) ?? []).map((x) => ({
      title: x.title,
      detail: x.description,
    }));
  }
  if (p.action === 'risks.create') {
    return (
      (payload.risks as {
        title: string;
        description: string;
        probability: number;
        impact: number;
      }[]) ?? []
    ).map((x) => ({
      title: `${x.title} (P${x.probability} × I${x.impact})`,
      detail: x.description,
    }));
  }
  return [
    {
      title: String(payload.title ?? ''),
      detail: [payload.brief, payload.caption].filter(Boolean).join('\n\n'),
    },
  ];
}

const ACTION_LABEL = {
  'tasks.create': 'tasks',
  'risks.create': 'risks',
  'content.create_draft': 'content',
} as const;
const TONE: Record<ProposalStatus, BadgeTone> = {
  pending: 'amber',
  applying: 'amber',
  applied: 'green',
  rejected: 'gray',
  failed: 'red',
  expired: 'gray',
};

/** The records an interrupted apply had created, from the error details (`{ created: [{ type, id }] }`). */
function createdFrom(details: unknown): { type: string; id: string }[] {
  const list = (details as { created?: unknown } | null | undefined)?.created;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (x): x is { type: string; id: string } =>
      typeof x === 'object' &&
      x !== null &&
      typeof (x as { id?: unknown }).id === 'string' &&
      typeof (x as { type?: unknown }).type === 'string',
  );
}

/** Where the created records can be opened. */
function createdHref(p: AiProposal): string {
  const payload = p.payload as Record<string, unknown>;
  if (p.action === 'tasks.create') return `/projects/${String(payload.projectId)}/list`;
  if (p.action === 'risks.create') return `/projects/${String(payload.projectId)}/risks`;
  return '/studio/content';
}

/**
 * One proposal (reference `.op-prop`): the exact action, its target and items, and the human decision. "Review &
 * apply" opens the exact-action dialog; nothing is created before that confirmation, and the API re-checks the
 * payload hash, expiry, resource versions and the person's own permissions.
 */
export function ProposalCard({
  initial,
  targetLabel,
  correlationId,
  permissions,
  userName,
}: {
  initial: AiProposal;
  targetLabel: string;
  correlationId: string | null;
  permissions: readonly string[];
  userName: string;
}) {
  const t = useTranslations('ai');
  const f = useFormat();
  const [proposal, setProposal] = useState(initial);
  const [busy, setBusy] = useState<'apply' | 'reject' | null>(null);
  const [review, setReview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const items = proposalItems(proposal);
  const required = PROPOSAL_PERMISSION[proposal.action];
  const lacks = !hasPermission(permissions, required);
  const pending = proposal.status === 'pending';
  const count = proposal.result?.created.length ?? 0;
  const payload = proposal.payload as { parentId?: string | null };

  const effects: string[] =
    proposal.action === 'tasks.create'
      ? [
          payload.parentId
            ? t('effects.subtasks', { count: items.length, target: targetLabel })
            : t('effects.tasks', { count: items.length, target: targetLabel }),
          t('effects.taskState'),
        ]
      : proposal.action === 'risks.create'
        ? [t('effects.risks', { count: items.length }), t('effects.riskScores')]
        : [t('effects.draft'), t('effects.draftApproval')];

  async function decide(kind: 'apply' | 'reject') {
    setBusy(kind);
    setError(null);
    const res =
      kind === 'apply'
        ? await applyProposalAction({
            id: proposal.id,
            payload: proposal.payload,
            payloadHash: proposal.payloadHash,
          })
        : await rejectProposalAction(proposal.id);
    setBusy(null);
    setReview(false);
    if (res.ok) {
      setProposal(res.data);
      return;
    }
    if (res.error.code === 'AI_PROPOSAL_EXPIRED') setProposal({ ...proposal, status: 'expired' });
    if (res.error.code === 'AI_PROPOSAL_PARTIALLY_APPLIED')
      setProposal({
        ...proposal,
        status: 'failed',
        result: { created: createdFrom(res.error.details) },
      });
    setError(res.error.code);
  }

  const eyebrow =
    proposal.status === 'applied'
      ? t('proposal.appliedByHuman')
      : proposal.status === 'rejected'
        ? t('proposal.dismissed')
        : t('proposal.proposed');

  return (
    <div
      className="ai-prop"
      data-state={proposal.status}
      data-testid="ai-proposal"
      role="group"
      aria-label={t('proposal.region')}
    >
      <div className="ai-prop-head">
        <span className="ai-prop-ico">
          <Icon name="bolt" size={16} />
        </span>
        <div className="ai-prop-title">
          <div className="eyebrow">{eyebrow}</div>
          <div className="ai-prop-act">
            {t(`proposal.actions.${ACTION_LABEL[proposal.action]}`)}
          </div>
        </div>
        <Badge tone={TONE[proposal.status]} dot={pending || proposal.status === 'applied'}>
          {t(`status.${proposal.status}`)}
        </Badge>
      </div>
      <div className="ai-prop-row">
        <span className="muted">{t('proposal.target')}</span>
        <b>{targetLabel}</b>
      </div>
      <ul className="ai-prop-items" aria-label={t('changes')}>
        {items.map((item, i) => (
          <li key={i}>
            <Icon name="plus" size={13} />
            <span>
              <span className="sr-only">{t('added')}: </span>
              {item.title}
              {item.detail ? <span className="ai-prop-detail muted">{item.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {proposal.status === 'applied' ? (
        <div className="banner success ai-prop-banner" role="status" data-testid="ai-applied">
          <Icon name="check" size={16} />
          <div>
            {t('proposal.appliedBy')} <b>{userName}</b>
            {proposal.decidedAt
              ? ` · ${f.dateLong(proposal.decidedAt)} ${f.time(proposal.decidedAt)}`
              : ''}
            {' · '}
            {t('applied', { count })} <Link href={createdHref(proposal)}>{t('proposal.open')}</Link>
          </div>
        </div>
      ) : null}
      {proposal.status === 'rejected' ? <p className="hint">{t('rejected')}</p> : null}
      {proposal.status === 'expired' ? <p className="hint">{t('proposal.expiredHint')}</p> : null}
      {proposal.status === 'failed' ? (
        <div className="banner warn ai-prop-banner" role="alert" data-testid="ai-partial">
          <Icon name="alert" size={16} />
          <div>
            {t('errors.AI_PROPOSAL_PARTIALLY_APPLIED')}{' '}
            {count > 0 ? (
              <>
                {t('partial.created', { count })}{' '}
                <Link href={createdHref(proposal)}>{t('proposal.open')}</Link>
                <ul className="ai-bullets">
                  {(proposal.result?.created ?? []).map((c) => (
                    <li key={c.id}>
                      <span className="muted">{c.type}</span> <span className="mono">{c.id}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              t('partial.none')
            )}
          </div>
        </div>
      ) : null}
      {pending ? (
        <>
          <div className="row wrap ai-prop-actions">
            <Button
              variant="dark"
              icon="eye"
              disabled={lacks || busy !== null}
              onClick={() => setReview(true)}
            >
              {t('proposal.review')}
            </Button>
            <Button
              variant="ghost"
              loading={busy === 'reject'}
              disabled={busy !== null}
              onClick={() => void decide('reject')}
            >
              {t('proposal.dismiss')}
            </Button>
          </div>
          <div className="hint">
            {lacks ? t('proposal.lacks', { permission: required }) : t('proposal.nothingChanges')}
          </div>
        </>
      ) : null}
      {error ? (
        <p className="ai-error" role="alert">
          {KNOWN_ERRORS.includes(error) ? t(`errors.${error}`) : t('errors.generic')}
        </p>
      ) : null}

      <Modal
        open={review}
        onClose={() => (busy === null ? setReview(false) : undefined)}
        title={t('proposal.review')}
        width="600px"
        footer={
          <>
            <Button onClick={() => setReview(false)} disabled={busy === 'apply'}>
              {t('proposal.cancel')}
            </Button>
            <Button
              variant="dark"
              icon="check"
              loading={busy === 'apply'}
              onClick={() => void decide('apply')}
            >
              {t('proposal.applyExactly')}
            </Button>
          </>
        }
      >
        <div className="col">
          <div className="banner warn">
            <Icon name="alert" size={16} />
            <div>{t('proposal.confirmWarning')}</div>
          </div>
          <dl className="ai-meta">
            <dt>{t('proposal.id')}</dt>
            <dd className="mono">{proposal.id}</dd>
            <dt>{t('proposal.action')}</dt>
            <dd className="mono">{proposal.action}</dd>
            <dt>{t('proposal.target')}</dt>
            <dd>
              <b>{targetLabel}</b>
            </dd>
            <dt>{t('proposal.permission')}</dt>
            <dd className="mono">{required}</dd>
            <dt>{t('proposal.appliedAs')}</dt>
            <dd>
              {userName} <span className="muted">({t('proposal.humanActor')})</span>
            </dd>
          </dl>
          <div>
            <div className="eyebrow">{t('proposal.exactChanges')}</div>
            <ul className="ai-prop-items">
              {items.map((item, i) => (
                <li key={i}>
                  <Icon name="plus" size={13} />
                  <span>
                    {item.title}
                    {item.detail ? (
                      <span className="ai-prop-detail muted">{item.detail}</span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <div className="eyebrow">{t('proposal.effects')}</div>
            <ul className="ai-bullets">
              {effects.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
          <div className="hint mono ai-audit-line">
            <Icon name="shield" size={12} /> {t('audit.correlation')} {correlationId ?? '-'} ·{' '}
            {t('proposal.boundTo')} {proposal.payloadHash.slice(0, 12)}
          </div>
        </div>
      </Modal>
    </div>
  );
}
