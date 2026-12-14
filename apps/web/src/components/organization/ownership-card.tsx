'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { OWNERSHIP_CONFIRM_WORD } from '@plan/validation';
import { Avatar, Button, Card, Field, Icon, Input, Modal } from '@plan/ui';
import { transferOwnershipAction } from '../../app/(shell)/organization/actions';
import type { Member, Role } from '../../lib/api/org';
import { useSession, usePermissions } from '../../lib/session-context';
import { roleLabel } from './labels';
import { useOrgActions } from './use-org-actions';
import { Select } from '../controls';

export function OwnershipCard({
  candidates,
  roles,
  currentUserId,
}: {
  candidates: Member[];
  roles: Role[];
  currentUserId: string;
}) {
  const t = useTranslations('org.members.ownership');
  const tr = useTranslations('org.roles');
  const tcom = useTranslations('common');
  const { can } = usePermissions();
  const session = useSession();
  const { exec } = useOrgActions();
  const [open, setOpen] = useState(false);
  const [successor, setSuccessor] = useState('');
  const [keep, setKeep] = useState('');
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState('');

  const owners = candidates.filter((m) =>
    m.roles.some((r) => r.key === 'owner' && r.scopeType === 'organization'),
  );
  const successors = candidates.filter((m) => m.userId !== currentUserId);
  const keepable = roles.filter(
    (r) => r.key !== 'owner' && !r.permissions.includes('org.transfer_ownership'),
  );
  const allowed = can('org.transfer_ownership');
  const target = successors.find((m) => m.id === successor);

  async function submit() {
    if (!target) return;
    setBusy(true);
    const r = await exec(
      transferOwnershipAction(session.organization.id, {
        successorMembershipId: target.id,
        confirm: OWNERSHIP_CONFIRM_WORD,
        ...(keep ? { demoteToRoleId: keep } : {}),
      }),
      t('toast', { name: target.displayName }),
    );
    setBusy(false);
    if (r.ok) setOpen(false);
  }

  return (
    <Card title={t('title')}>
      <div className="col">
        <div className="og-own">
          {owners.map((o) => (
            <div className="row" key={o.id}>
              <Avatar name={o.displayName} size="lg" decorative />
              <div>
                <b>{o.displayName}</b>
                <div className="muted og-sm">{o.email}</div>
              </div>
            </div>
          ))}
        </div>
        <ul className="og-rules">
          {(['rule1', 'rule2', 'rule3'] as const).map((k) => (
            <li key={k}>
              <Icon name="check" size={14} />
              {t(k)}
            </li>
          ))}
        </ul>
        <div className="row wrap">
          <Button
            variant="dark"
            icon="users"
            disabled={!allowed}
            onClick={() => setOpen(true)}
            title={allowed ? undefined : t('onlyOwner')}
          >
            {t('transfer')}
          </Button>
          {allowed ? null : <span className="muted og-sm">{t('onlyOwner')}</span>}
        </div>
      </div>

      {open ? (
        <Modal
          open
          title={t('dialogTitle')}
          onClose={() => setOpen(false)}
          width="480px"
          footer={
            <>
              <Button onClick={() => setOpen(false)}>{tcom('cancel')}</Button>
              <Button
                variant="danger"
                disabled={!target || typed.trim() !== OWNERSHIP_CONFIRM_WORD}
                loading={busy}
                onClick={() => void submit()}
              >
                {t('confirmLabel')}
              </Button>
            </>
          }
        >
          <div className="col" style={{ gap: 14 }}>
            <p className="muted" style={{ margin: 0 }}>
              {t('dialogText')}
            </p>
            <Field label={t('successor')} required>
              <Select
                value={successor}
                onChange={setSuccessor}
                placeholder={t('successorPlaceholder')}
                options={successors.map((m) => ({
                  value: m.id,
                  label: `${m.displayName} · ${m.email}`,
                }))}
              />
            </Field>
            <Field label={t('keepRole')}>
              <Select
                value={keep}
                onChange={setKeep}
                options={[
                  { value: '', label: t('keepRoleNone') },
                  ...keepable.map((r) => ({ value: r.id, label: roleLabel(tr, r) })),
                ]}
              />
            </Field>
            <Field label={tcom('typeToConfirm', { word: OWNERSHIP_CONFIRM_WORD })}>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </Field>
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}
