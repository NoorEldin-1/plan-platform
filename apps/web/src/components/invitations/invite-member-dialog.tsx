'use client';

import { useTranslations } from 'next-intl';
import { useId, useMemo, useState, type FormEvent } from 'react';
import { Button, Field, Icon, Input, Modal, useToast } from '@plan/ui';
import { createInvitationAction } from '../../app/(bare)/invites/actions';
import type {
  CreateInviteInput,
  InviteActionResult,
  IssuedInvite,
} from '../../app/(bare)/invites/_lib/api';
import {
  invitableRoles,
  inviteScopesFor,
  isGuestRole,
  type InviteRole,
  type InviteScopeKind,
} from './invite-scopes';
import { Select } from '../controls';

export type { InviteRole, InviteScopeKind } from './invite-scopes';
export { invitableRoles, inviteScopesFor } from './invite-scopes';

export interface InviteTarget {
  id: string;
  name: string;
}

export interface InviteMemberDialogProps {
  open: boolean;
  onClose: () => void;
  /** Roles of the organization (any list: owner and roles that cannot be invited are filtered out). */
  roles: readonly InviteRole[];
  departments?: readonly InviteTarget[];
  workspaces?: readonly InviteTarget[];
  /** Called after the invitation was created (for example to refresh the pending list). */
  onInvited?: (invitation: IssuedInvite) => void;
  /** Override the transport (tests, stories). Defaults to the server action. */
  onInvite?: (input: CreateInviteInput) => Promise<InviteActionResult<IssuedInvite>>;
  /** False when an administrator turned guest and client invitations off: those roles are not offered. */
  allowGuests?: boolean;
  /** False when the person inviting is no organization owner: only Employee (and client) can be offered then. */
  byOwner?: boolean;
  /** Language of the invitation e-mail. Defaults to the organization's default on the server. */
  emailLocale?: 'en' | 'ar';
}

const EMAIL = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/;
const DAYS = ['1', '3', '7', '14'] as const;

/**
 * "Invite a member" dialog (reference `ACT.invite`): e-mail, role (only roles that can be offered), scope, expiry,
 * then the one-time invitation link. Meant for the members page (task 1.9): pass the organization's roles,
 * departments and workspaces. The API re-checks everything (`member.invite`, delegation) and its error codes
 * are shown inline.
 */
export function InviteMemberDialog({
  open,
  onClose,
  roles,
  departments = [],
  workspaces = [],
  onInvited,
  onInvite = createInvitationAction,
  allowGuests = true,
  byOwner = true,
  emailLocale,
}: InviteMemberDialogProps) {
  const t = useTranslations('invites.dialog');
  const tr = useTranslations('invites.roles');
  const toast = useToast();
  const formId = `inv${useId().replace(/:/g, '')}`;
  const options = useMemo(
    () => invitableRoles(roles, { byOwner }).filter((r) => allowGuests || !isGuestRole(r)),
    [roles, allowGuests, byOwner],
  );
  const guestsHidden = !allowGuests && invitableRoles(roles, { byOwner }).some(isGuestRole);

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);
  const [roleId, setRoleId] = useState('');
  const [scope, setScope] = useState<InviteScopeKind>('organization');
  const [targetId, setTargetId] = useState('');
  const [days, setDays] = useState<string>('7');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<IssuedInvite | null>(null);

  const role = options.find((r) => r.id === roleId);
  // Scopes the role allows AND that have something to pick (no departments = no "One department").
  const usableScopes = (r: InviteRole) =>
    inviteScopesFor(r).filter((s) =>
      s === 'department'
        ? departments.length > 0
        : s === 'workspace'
          ? workspaces.length > 0
          : true,
    );
  const allowed = role ? usableScopes(role) : [];
  const roleLabel = (r: InviteRole) => (tr.has(r.key) && r.isSystem !== false ? tr(r.key) : r.name);
  const targets = scope === 'department' ? departments : scope === 'workspace' ? workspaces : [];
  const scopeLabel = (s: InviteScopeKind) =>
    t(
      s === 'organization'
        ? 'scopeOrganization'
        : s === 'department'
          ? 'scopeDepartment'
          : 'scopeWorkspace',
    );
  const valid =
    Boolean(role) && allowed.includes(scope) && (scope === 'organization' || targetId !== '');

  function pickRole(id: string) {
    setRoleId(id);
    const next = options.find((r) => r.id === id);
    if (!next) return;
    const scopes = usableScopes(next);
    // Keep the chosen scope when the new role allows it, otherwise jump to the first usable one.
    if (!scopes.includes(scope)) {
      setScope(scopes[0] ?? 'organization');
      setTargetId('');
    }
  }

  const close = () => {
    onClose();
    // Reset after the exit animation has had its moment; the next open starts clean.
    setTimeout(() => {
      setEmail('');
      setEmailError(false);
      setRoleId('');
      setScope('organization');
      setTargetId('');
      setDays('7');
      setError(null);
      setIssued(null);
    }, 250);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const value = email.trim().toLowerCase();
    const ok = EMAIL.test(value);
    setEmailError(!ok);
    if (!ok || !valid) return;
    setBusy(true);
    setError(null);
    const input: CreateInviteInput = {
      email: value,
      roleId,
      scope: scope === 'organization' ? { type: 'organization' } : { type: scope, id: targetId },
      expiresInDays: Number(days),
      ...(emailLocale ? { locale: emailLocale } : {}),
    };
    const result = await onInvite(input);
    setBusy(false);
    if (!result.ok) {
      setError(
        t.has(`errors.${result.error.code}`)
          ? t(`errors.${result.error.code}`)
          : t('errors.generic'),
      );
      return;
    }
    setIssued(result.data);
    toast(t('sent', { email: result.data.email }), { tone: 'green', icon: 'send' });
    onInvited?.(result.data);
  }

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.inviteLink);
      toast(t('copied'), { tone: 'green', icon: 'copy' });
    } catch {
      // Clipboard access can be denied; the link stays selectable in the field.
    }
  }

  const footer = issued ? (
    <Button variant="dark" onClick={close} id="invite-done">
      {t('done')}
    </Button>
  ) : (
    <>
      <Button onClick={close}>{t('cancel')}</Button>
      <Button
        type="submit"
        form={formId}
        variant="dark"
        icon="send"
        loading={busy}
        disabled={!valid}
      >
        {busy ? t('sending') : t('send')}
      </Button>
    </>
  );

  return (
    <Modal
      open={open}
      title={t('title')}
      onClose={close}
      width="520px"
      footer={footer}
      closeLabel={t('close')}
    >
      {issued ? (
        <div className="col" style={{ gap: 14 }}>
          <div className="banner success" role="status">
            <Icon name="check" size={16} />
            <b>{t('createdTitle', { email: issued.email })}</b>
          </div>
          <Field label={t('linkLabel')} hint={t('linkHint')}>
            <div className="input-group">
              <Input
                className="mono"
                dir="ltr"
                readOnly
                value={issued.inviteLink}
                onFocus={(e) => e.currentTarget.select()}
                data-testid="invite-link"
              />
              <Button size="sm" icon="copy" onClick={() => void copy()}>
                {t('copy')}
              </Button>
            </div>
          </Field>
        </div>
      ) : (
        <form
          id={formId}
          className="col"
          style={{ gap: 14 }}
          onSubmit={(e) => void submit(e)}
          noValidate
        >
          {error ? (
            <div className="banner danger" role="alert">
              <Icon name="alert" size={16} />
              <div>{error}</div>
            </div>
          ) : null}
          <Field label={t('email')} error={emailError ? t('emailError') : undefined} required>
            <Input
              type="email"
              inputMode="email"
              autoComplete="off"
              placeholder="name@company.com"
              dir="ltr"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (emailError) setEmailError(false);
              }}
            />
          </Field>
          <Field
            label={t('role')}
            hint={
              options.length === 0
                ? t('noRoles')
                : guestsHidden
                  ? t('guestsOff')
                  : byOwner
                    ? t('roleHint')
                    : t('roleHintMember')
            }
            required
          >
            <Select
              value={roleId}
              onChange={pickRole}
              placeholder={t('rolePlaceholder')}
              options={options.map((r) => ({ value: r.id, label: roleLabel(r) }))}
            />
          </Field>
          {role ? (
            <>
              <Field
                label={t('scope')}
                hint={t('scopeRoleHint', {
                  scopes: inviteScopesFor(role).map(scopeLabel).join(' / '),
                })}
              >
                <Select
                  value={scope}
                  onChange={(v) => {
                    setScope(v as InviteScopeKind);
                    setTargetId('');
                  }}
                  options={allowed.map((s) => ({ value: s, label: scopeLabel(s) }))}
                />
              </Field>
              {scope !== 'organization' ? (
                <Field
                  label={scope === 'department' ? t('pickDepartment') : t('pickWorkspace')}
                  required
                >
                  <Select
                    value={targetId}
                    onChange={setTargetId}
                    placeholder={scope === 'department' ? t('pickDepartment') : t('pickWorkspace')}
                    options={targets.map((x) => ({ value: x.id, label: x.name }))}
                  />
                </Field>
              ) : null}
            </>
          ) : null}
          <Field label={t('expires')}>
            <Select
              value={days}
              onChange={setDays}
              options={DAYS.map((d) => ({ value: d, label: t(`days${d}`) }))}
            />
          </Field>
          <div className="banner info">
            <Icon name="link" size={16} />
            <div>
              <b>{t('infoTitle')}</b>
              <div style={{ fontSize: 'var(--fs-sm)' }}>{t('infoText')}</div>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
