'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Icon, Input, Modal, Textarea } from '@plan/ui';
import {
  createChangeRequestAction,
  submitChangeRequestAction,
  updateChangeRequestAction,
  withdrawChangeRequestAction,
} from '../../app/(shell)/projects/[id]/planning-actions';
import type { ActionResult } from '../../lib/api/org';
import type { ChangeRequest, ChangeRequestList, ChangeRequestStatus } from '../../lib/api/planning';
import { useFormat } from '../../lib/use-format';
import { formatMoneyExact, isAmount } from './planning-logic';
import { usePlanningRun } from './use-planning-run';

const STATUS_TONE: Record<ChangeRequestStatus, 'gray' | 'amber' | 'green' | 'red' | 'violet'> = {
  draft: 'gray',
  pending: 'amber',
  approved: 'green',
  rejected: 'red',
  changes_requested: 'violet',
  cancelled: 'gray',
};

const NOT_CONFIGURED = 'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED';

interface Draft {
  title: string;
  description: string;
  timeImpactDays: string;
  costImpact: string;
  deliverables: string;
}

/** Change requests (reference risks page): impact on time, cost and deliverables, decided in the approval engine. */
export function ChangeRequests({
  projectId,
  list,
  currency,
}: {
  projectId: string;
  list: ChangeRequestList;
  currency: string | null;
}) {
  const { busy, run, t } = usePlanningRun();
  const f = useFormat();
  const [editing, setEditing] = useState<ChangeRequest | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);

  const canManage = list.canManage && !list.readOnly;

  function open(cr: ChangeRequest | 'new') {
    setError(null);
    setNotConfigured(false);
    setEditing(cr);
    setDraft(
      cr === 'new'
        ? { title: '', description: '', timeImpactDays: '0', costImpact: '0.00', deliverables: '' }
        : {
            title: cr.title,
            description: cr.description ?? '',
            timeImpactDays: String(cr.timeImpactDays),
            costImpact: cr.costImpact,
            deliverables: cr.deliverables.join('\n'),
          },
    );
  }
  const set = <K extends keyof Draft>(k: K, v: string) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  function validate(): { body: Parameters<typeof createChangeRequestAction>[1] } | null {
    if (!draft) return null;
    if (!draft.title.trim()) return (setError(t('changes.errors.titleRequired')), null);
    const days = Number(draft.timeImpactDays);
    if (!Number.isInteger(days) || Math.abs(days) > 3650) {
      return (setError(t('changes.errors.days')), null);
    }
    if (!isAmount(draft.costImpact)) return (setError(t('changes.errors.cost')), null);
    return {
      body: {
        title: draft.title.trim(),
        description: draft.description.trim() || null,
        timeImpactDays: days,
        costImpact: draft.costImpact.trim(),
        deliverables: draft.deliverables
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean),
      },
    };
  }

  async function finish(res: ActionResult<ChangeRequest> & { text?: string }, ok: string) {
    if (res.ok) {
      setEditing(null);
      return;
    }
    if (res.error.code === NOT_CONFIGURED) setNotConfigured(true);
    setError(res.text ?? ok);
  }

  async function save(e: FormEvent, submit: boolean) {
    e.preventDefault();
    const v = validate();
    if (!v || !editing) return;
    setError(null);
    setNotConfigured(false);
    if (editing === 'new') {
      const res = await run(
        createChangeRequestAction(projectId, { ...v.body, submit }),
        submit ? t('changes.submitted') : t('changes.saved'),
      );
      return finish(res, t('errors.generic'));
    }
    const upd = await run(
      updateChangeRequestAction(editing.id, editing.version, v.body),
      submit ? undefined : t('changes.saved'),
    );
    if (!upd.ok || !submit) return finish(upd, t('errors.generic'));
    const res = await run(
      submitChangeRequestAction(editing.id, upd.data.version),
      t('changes.submitted'),
    );
    return finish(res, t('errors.generic'));
  }

  const [banner, setBanner] = useState(false);
  async function submitRow(cr: ChangeRequest) {
    setBanner(false);
    const res = await run(submitChangeRequestAction(cr.id, cr.version), t('changes.submitted'));
    if (!res.ok && res.error.code === NOT_CONFIGURED) setBanner(true);
  }
  const withdraw = (cr: ChangeRequest) =>
    run(withdrawChangeRequestAction(cr.id, cr.version), t('changes.withdrawn'));

  const money = (v: string) => formatMoneyExact(v, currency, f.intlLocale);
  const NotConfigured = () => (
    <div className="pj-override" role="alert" data-testid="cr-not-configured">
      <Icon name="alert" size={16} />
      <span>
        <b>{t('changes.notConfiguredTitle')}</b> {t('changes.notConfiguredText')}{' '}
        <Link href="/approvals/templates" className="pj-linkbtn" data-testid="cr-templates-link">
          {t('changes.notConfiguredLink')}
        </Link>
      </span>
    </div>
  );

  return (
    <Card data-testid="change-requests">
      <div className="card-head">
        <div>
          <h2 className="h3">{t('changes.title')}</h2>
          <div className="sub">{t('changes.sub')}</div>
        </div>
        {canManage ? (
          <Button
            variant="dark"
            size="sm"
            icon="plus"
            onClick={() => open('new')}
            data-testid="new-change-request"
          >
            {t('changes.new')}
          </Button>
        ) : null}
      </div>
      {banner ? <NotConfigured /> : null}
      {list.items.length === 0 ? (
        <EmptyState
          icon="git"
          title={t('changes.emptyTitle')}
          description={t('changes.emptyText')}
        />
      ) : (
        list.items.map((cr) => (
          <article
            key={cr.id}
            className="pj-cr"
            data-testid="cr-card"
            data-code={cr.code}
            data-status={cr.status}
          >
            <div className="row between wrap">
              <div>
                <span className="mono">{cr.code}</span> <b>{cr.title}</b>
                {cr.kind === 'procedure_tailoring' ? (
                  <Badge tone="violet" data-testid="cr-kind-tailoring">
                    {t('changes.kindTailoring')}
                  </Badge>
                ) : null}
                <div className="muted pj-sub">
                  {t('changes.requestedBy', { name: cr.requestedBy.displayName })} ·{' '}
                  {t('changes.revision', { n: f.num(cr.revision) })}
                </div>
              </div>
              <Badge tone={STATUS_TONE[cr.status]} dot data-testid="cr-status">
                {t(`changes.status.${cr.status}`)}
              </Badge>
            </div>
            {cr.description ? <p>{cr.description}</p> : null}
            <div className="pj-impacts">
              <div>
                <span className="muted">
                  <Icon name="clock" size={13} />
                  {t('changes.time')}
                </span>
                <b>{t('changes.days', { count: f.num(cr.timeImpactDays) })}</b>
              </div>
              <div>
                <span className="muted">
                  <Icon name="dollar" size={13} />
                  {t('changes.cost')}
                </span>
                <b className="pl-num" data-testid="cr-cost">
                  {money(cr.costImpact)}
                </b>
              </div>
              <div>
                <span className="muted">
                  <Icon name="file" size={13} />
                  {t('changes.deliverables')}
                </span>
                <b>{cr.deliverables.length ? cr.deliverables.join(' · ') : '—'}</b>
              </div>
            </div>
            <div className="pj-decision">
              {cr.approvalRequestId ? (
                <Link
                  href={`/approvals/requests/${encodeURIComponent(cr.approvalRequestId)}`}
                  data-testid="cr-decision-link"
                >
                  <Icon name="approve" size={14} /> {t('changes.viewDecision')}
                </Link>
              ) : null}
              {cr.decisionNote ? <span>{t('changes.note', { note: cr.decisionNote })}</span> : null}
              {cr.appliedBudgetLineId ? (
                <Badge tone="green">{t('changes.addedToBudget')}</Badge>
              ) : null}
              {canManage ? (
                <span className="pl-actions" style={{ marginInlineStart: 'auto' }}>
                  {cr.capabilities.edit ? (
                    <Button size="sm" onClick={() => open(cr)} data-testid="edit-cr">
                      {t('common.edit')}
                    </Button>
                  ) : null}
                  {cr.capabilities.submit ? (
                    <Button
                      size="sm"
                      variant="dark"
                      disabled={busy}
                      onClick={() => submitRow(cr)}
                      data-testid="submit-cr"
                    >
                      {t('changes.submit')}
                    </Button>
                  ) : null}
                  {cr.capabilities.withdraw ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => withdraw(cr)}
                      data-testid="withdraw-cr"
                    >
                      {t('changes.withdraw')}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
          </article>
        ))
      )}

      <Modal
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? t('changes.new') : t('changes.edit')}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setEditing(null)}>{t('common.cancel')}</Button>
            <Button type="submit" form="cr-form" disabled={busy} data-testid="save-cr-draft">
              {t('changes.saveDraft')}
            </Button>
            <Button
              variant="dark"
              disabled={busy}
              data-testid="save-cr-submit"
              onClick={(e) => save(e, true)}
            >
              {t('changes.submit')}
            </Button>
          </>
        }
      >
        {draft ? (
          <form id="cr-form" className="stack" onSubmit={(e) => save(e, false)} noValidate>
            <Field label={t('changes.fields.title')} required>
              <Input
                value={draft.title}
                maxLength={300}
                onChange={(e) => set('title', e.target.value)}
              />
            </Field>
            <Field label={t('changes.fields.description')}>
              <Textarea
                rows={2}
                value={draft.description}
                onChange={(e) => set('description', e.target.value)}
              />
            </Field>
            <div className="form-grid">
              <Field label={t('changes.fields.days')} hint={t('changes.fields.daysHint')}>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={draft.timeImpactDays}
                  onChange={(e) => set('timeImpactDays', e.target.value)}
                />
              </Field>
              <Field
                label={t('changes.fields.cost', { currency: currency ?? '' })}
                hint={t('changes.fields.costHint')}
              >
                <Input
                  inputMode="decimal"
                  value={draft.costImpact}
                  onChange={(e) => set('costImpact', e.target.value)}
                />
              </Field>
            </div>
            <Field
              label={t('changes.fields.deliverables')}
              hint={t('changes.fields.deliverablesHint')}
            >
              <Textarea
                rows={3}
                value={draft.deliverables}
                onChange={(e) => set('deliverables', e.target.value)}
              />
            </Field>
            {notConfigured ? (
              <NotConfigured />
            ) : error ? (
              <div role="alert" className="pj-red">
                {error}
              </div>
            ) : null}
          </form>
        ) : null}
      </Modal>
    </Card>
  );
}
