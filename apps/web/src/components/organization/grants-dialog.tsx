'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Badge, Button, Field, LoadingState, Modal, useConfirm, useToast } from '@plan/ui';
import {
  createGrantAction,
  listGrantsAction,
  listProjectTargetsAction,
  revokeGrantAction,
} from '../../app/(shell)/organization/actions';
import type { Grant, Member, Role } from '../../lib/api/org';
import { roleLabel } from './labels';
import { useErrorMessage, useOrgActions } from './use-org-actions';
import { Select } from '../controls';

type ScopeType = Grant['scopeType'];

/** Roles of one member: list, grant within scope, revoke. The API enforces delegation; errors are shown inline. */
export function GrantsDialog({
  member,
  roles,
  departments,
  onClose,
}: {
  member: Member;
  roles: Role[];
  departments: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useTranslations('org.members.grants');
  const tr = useTranslations('org.roles');
  const tcom = useTranslations('org.common');
  const toast = useToast();
  const confirm = useConfirm();
  const message = useErrorMessage();
  const { refresh } = useOrgActions();
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const [roleId, setRoleId] = useState('');
  const [scopeType, setScopeType] = useState<ScopeType>('organization');
  const [scopeId, setScopeId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    if (scopeType !== 'project' || projects !== null) return;
    void listProjectTargetsAction().then((r) => setProjects(r.ok ? r.data : []));
  }, [scopeType, projects]);

  const load = useCallback(async () => {
    const r = await listGrantsAction(member.id);
    if (r.ok) setGrants(r.data);
    else setError(message(r.error));
  }, [member.id, message]);
  useEffect(() => {
    void load();
  }, [member.id]);

  const roleById = (id: string) => roles.find((r) => r.id === id);
  // Owner moves only through ownership transfer, and client access is given from a project's Client access page.
  const grantable = roles.filter((r) => r.key !== 'client' && r.key !== 'owner');

  async function add() {
    setError(null);
    setBusy(true);
    const r = await createGrantAction(member.id, {
      roleId,
      scopeType,
      scopeId: scopeType === 'organization' ? null : scopeId,
    });
    setBusy(false);
    if (!r.ok) return setError(message(r.error));
    toast(t('granted'), { tone: 'green', icon: 'check' });
    setRoleId('');
    await load();
    refresh();
  }

  async function revoke(g: Grant) {
    const role = roleById(g.roleId);
    const ok = await confirm({
      title: t('revokeTitle', { role: role ? roleLabel(tr, role) : g.roleName }),
      text: t('revokeText'),
      confirmLabel: t('revoke'),
      danger: true,
    });
    if (!ok) return;
    setError(null);
    const r = await revokeGrantAction(member.id, g.id);
    if (!r.ok) return setError(message(r.error));
    toast(t('revoked'), { tone: 'green', icon: 'check' });
    await load();
    refresh();
  }

  const scopeLabel = (g: Grant) =>
    g.scopeType === 'organization'
      ? tcom('wholeOrg')
      : (departments.find((d) => d.id === g.scopeId)?.name ??
        projects?.find((p) => p.id === g.scopeId)?.name ??
        t(
          g.scopeType === 'workspace'
            ? 'scopeWorkspace'
            : g.scopeType === 'project'
              ? 'scopeProject'
              : 'scopeDepartment',
        ));
  const canAdd = roleId && (scopeType === 'organization' || scopeId);

  return (
    <Modal
      open
      title={t('title', { name: member.displayName })}
      onClose={onClose}
      width="560px"
      footer={
        <Button variant="dark" onClick={onClose}>
          {t('close')}
        </Button>
      }
    >
      <div className="col" style={{ gap: 16 }}>
        <p className="muted" style={{ margin: 0 }}>
          {t('sub')}
        </p>
        {error ? (
          <div className="banner danger" role="alert">
            {error}
          </div>
        ) : null}
        {grants === null ? (
          <LoadingState rows={2} />
        ) : grants.length === 0 ? (
          <p className="muted">{t('empty')}</p>
        ) : (
          <ul className="list" aria-label={t('title', { name: member.displayName })}>
            {grants.map((g) => {
              const role = roleById(g.roleId);
              return (
                <li className="list-item" key={g.id} data-testid="grant-row">
                  <div style={{ flex: 1 }}>
                    <Badge tone={g.roleKey === 'owner' ? 'violet' : 'blue'}>
                      {role ? roleLabel(tr, role) : g.roleName}
                    </Badge>{' '}
                    <span className="og-scope">{scopeLabel(g)}</span>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => void revoke(g)}>
                    {t('revoke')}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="og-scoperow">
          <Field label={t('role')}>
            <Select
              value={roleId}
              onChange={setRoleId}
              placeholder={t('chooseRole')}
              options={grantable.map((r) => ({ value: r.id, label: roleLabel(tr, r) }))}
            />
          </Field>
          <Field label={t('scope')}>
            <Select
              value={scopeType}
              onChange={(v) => {
                setScopeType(v as ScopeType);
                setScopeId('');
              }}
              options={[
                { value: 'organization', label: t('scopeOrganization') },
                { value: 'department', label: t('scopeDepartment') },
                { value: 'project', label: t('scopeProject') },
              ]}
            />
          </Field>
        </div>
        {scopeType === 'project' ? (
          <Field label={t('target')} hint={t('projectHint')}>
            <Select
              value={scopeId}
              onChange={setScopeId}
              placeholder={t('chooseProject')}
              options={(projects ?? []).map((p) => ({ value: p.id, label: p.name }))}
            />
          </Field>
        ) : null}
        {scopeType === 'department' ? (
          <Field label={t('target')}>
            <Select
              value={scopeId}
              onChange={setScopeId}
              placeholder={t('chooseTarget')}
              options={departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          </Field>
        ) : null}
        <div>
          <Button
            variant="dark"
            icon="plus"
            disabled={!canAdd}
            loading={busy}
            onClick={() => void add()}
          >
            {t('add')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
