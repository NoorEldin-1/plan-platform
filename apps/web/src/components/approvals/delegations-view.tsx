'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Textarea,
  useConfirm,
  useToast,
} from '@plan/ui';
import {
  createDelegationAction,
  revokeDelegationAction,
} from '../../app/(shell)/approvals/actions';
import type { Delegation } from '../../lib/api/approvals';
import { useFormat } from '../../lib/use-format';
import { FormModal } from '../organization/form-modal';
import { NativeSelect } from './controls';
import { shortId } from './labels';
import { useApprovalActions, useErrorMessage } from './use-approval-actions';

export interface MemberOption {
  value: string;
  label: string;
}

function DelegationDialog({
  members,
  canManage,
  onClose,
}: {
  members: MemberOption[];
  canManage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('approvals.delegations');
  const toast = useToast();
  const message = useErrorMessage();
  const { refresh } = useApprovalActions();
  const [delegate, setDelegate] = useState('');
  const [delegator, setDelegator] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [types, setTypes] = useState('');
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);
  const endsMs = endsAt ? new Date(endsAt).getTime() : NaN;
  const errors = {
    delegate: !delegate,
    endsAt: !Number.isFinite(endsMs) || endsMs <= Date.now(),
  };
  const valid = !errors.delegate && !errors.endsAt;

  return (
    <FormModal
      title={t('newTitle')}
      submitLabel={t('create')}
      valid={valid || !touched}
      onClose={onClose}
      onSubmit={async () => {
        setTouched(true);
        if (!valid) return t('fixErrors');
        const resourceTypes = types
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        const result = await createDelegationAction({
          delegateMembershipId: delegate,
          ...(delegator ? { delegatorMembershipId: delegator } : {}),
          endsAt: new Date(endsMs).toISOString(),
          ...(resourceTypes.length ? { resourceTypes } : {}),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        });
        if (!result.ok) return message(result.error);
        toast(t('created'), { tone: 'green', icon: 'check' });
        refresh();
        return null;
      }}
    >
      {canManage ? (
        <Field label={t('delegator')} hint={t('delegatorHint')}>
          <NativeSelect
            testId="delegation-delegator"
            value={delegator}
            onChange={setDelegator}
            options={members}
            placeholder={t('delegatorMe')}
          />
        </Field>
      ) : null}
      <Field
        label={t('delegate')}
        required
        error={touched && errors.delegate ? t('delegateRequired') : undefined}
      >
        <NativeSelect
          testId="delegation-delegate"
          value={delegate}
          onChange={setDelegate}
          options={members}
          placeholder={t('choose')}
        />
      </Field>
      <Field
        label={t('endsAt')}
        required
        hint={t('endsAtHint')}
        error={touched && errors.endsAt ? t('endsAtInvalid') : undefined}
      >
        <Input
          type="datetime-local"
          value={endsAt}
          onChange={(e) => setEndsAt(e.target.value)}
          data-testid="delegation-ends"
        />
      </Field>
      <Field label={t('resourceTypes')} hint={t('resourceTypesHint')}>
        <Input value={types} onChange={(e) => setTypes(e.target.value)} spellCheck={false} />
      </Field>
      <Field label={t('reason')}>
        <Textarea
          rows={2}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}

export function DelegationsView({
  items,
  members,
  canCreate,
  canManage,
  scope,
  activeOnly,
}: {
  items: Delegation[];
  members: MemberOption[];
  canCreate: boolean;
  canManage: boolean;
  scope: 'mine' | 'all';
  activeOnly: boolean;
}) {
  const t = useTranslations('approvals.delegations');
  const f = useFormat();
  const confirm = useConfirm();
  const { exec } = useApprovalActions();
  const [creating, setCreating] = useState(false);
  const name = (id: string) => members.find((m) => m.value === id)?.label ?? shortId(id);
  const href = (next: { scope?: string; active?: boolean }) => {
    const sp = new URLSearchParams();
    const s = next.scope ?? scope;
    const a = next.active ?? activeOnly;
    if (s === 'all') sp.set('scope', 'all');
    if (a) sp.set('active', 'true');
    return sp.size ? `/approvals/delegations?${sp}` : '/approvals/delegations';
  };

  async function revoke(d: Delegation) {
    const ok = await confirm({
      title: t('revokeTitle'),
      text: t('revokeText', { name: name(d.delegateMembershipId) }),
      confirmLabel: t('revoke'),
      danger: true,
    });
    if (ok) await exec(revokeDelegationAction(d.id), t('revoked'));
  }

  return (
    <>
      <div className="ap-filters">
        <Link
          className="chip"
          href={href({ active: !activeOnly })}
          aria-current={activeOnly ? 'true' : undefined}
          data-testid="toggle-active"
        >
          {t('activeOnly')}
        </Link>
        {canManage ? (
          <Link
            className="chip"
            href={href({ scope: scope === 'all' ? 'mine' : 'all' })}
            aria-current={scope === 'all' ? 'true' : undefined}
            data-testid="toggle-scope"
          >
            {t('everyone')}
          </Link>
        ) : null}
        <span className="ap-count muted" role="status">
          {t('count', { count: items.length })}
        </span>
        {canCreate ? (
          <Button
            variant="dark"
            icon="plus"
            onClick={() => setCreating(true)}
            data-testid="new-delegation"
          >
            {t('new')}
          </Button>
        ) : null}
      </div>

      {items.length === 0 ? (
        <Card className="ap-card">
          <EmptyState icon="users" title={t('emptyTitle')} description={t('emptyText')} />
        </Card>
      ) : (
        <Card className="ap-card" style={{ padding: 0, overflowX: 'auto' }}>
          <table className="table ap-table" data-testid="delegations-table">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('colFrom')}</th>
                <th scope="col">{t('colTo')}</th>
                <th scope="col">{t('colWindow')}</th>
                <th scope="col">{t('colTypes')}</th>
                <th scope="col">{t('colStatus')}</th>
                <th scope="col">
                  <span className="sr-only">{t('colActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((d) => (
                <tr key={d.id} data-testid="delegation-row" data-active={d.active}>
                  <td>{name(d.delegatorMembershipId)}</td>
                  <td>{name(d.delegateMembershipId)}</td>
                  <td>
                    {f.date(d.startsAt)} – {f.date(d.endsAt)}
                    {d.reason ? <div className="muted">{d.reason}</div> : null}
                  </td>
                  <td>{d.resourceTypes.length ? d.resourceTypes.join(', ') : t('allTypes')}</td>
                  <td>
                    {d.revokedAt ? (
                      <Badge tone="gray">{t('statusRevoked')}</Badge>
                    ) : d.active ? (
                      <Badge tone="green" dot>
                        {t('statusActive')}
                      </Badge>
                    ) : (
                      <Badge tone="amber">{t('statusInactive')}</Badge>
                    )}
                  </td>
                  <td>
                    {!d.revokedAt ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="ap-danger"
                        onClick={() => revoke(d)}
                        data-testid="revoke-delegation"
                      >
                        {t('revoke')}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {creating ? (
        <DelegationDialog
          members={members}
          canManage={canManage}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
