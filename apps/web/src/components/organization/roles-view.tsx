'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Icon,
  Input,
  useConfirm,
} from '@plan/ui';
import {
  createRoleAction,
  deleteRoleAction,
  updateRoleAction,
} from '../../app/(shell)/organization/actions';
import type { PermissionInfo, Role } from '../../lib/api/org';
import { usePermissions } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';
import { FormModal } from './form-modal';
import { permissionGroup, roleLabel } from './labels';
import { useOrgActions } from './use-org-actions';

export function RolesView({
  roles,
  catalog,
  selectedId,
}: {
  roles: Role[];
  catalog: PermissionInfo[];
  selectedId: string;
}) {
  const t = useTranslations('org.roles');
  const tr = useTranslations('org.roles');
  const router = useRouter();
  const { can } = usePermissions();
  const [creating, setCreating] = useState(false);
  const { exec } = useOrgActions();
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0];
  const manage = can('role.manage');

  return (
    <>
      <div className="og-roles">
        <Card
          className="og-rolelist"
          title={t('listLabel')}
          actions={
            manage ? (
              <Button size="sm" variant="dark" icon="plus" onClick={() => setCreating(true)}>
                {t('new')}
              </Button>
            ) : undefined
          }
        >
          <nav className="col" style={{ gap: 4 }} aria-label={t('listLabel')}>
            {roles.map((r) => (
              <TransitionLink
                key={r.id}
                className="og-roleitem"
                href={`/organization/roles?role=${r.id}`}
                aria-current={selected?.id === r.id ? 'true' : undefined}
                data-testid="role-item"
              >
                <span className="row" style={{ justifyContent: 'space-between' }}>
                  <b>{roleLabel(tr, r)}</b>
                  <span className="tag">{r.isSystem ? t('system') : t('custom')}</span>
                </span>
                <span className="muted og-sm">
                  {t('permissionsCount', { count: r.permissions.length })} ·{' '}
                  {t('holders', { count: r.memberCount })}
                </span>
              </TransitionLink>
            ))}
          </nav>
        </Card>

        {selected ? (
          <RoleDetail
            key={`${selected.id}:${selected.updatedAt}`}
            role={selected}
            catalog={catalog}
            canManage={manage}
            onDeleted={() => router.replace('/organization/roles')}
          />
        ) : (
          <EmptyState icon="shield" title={t('selectRole')} />
        )}
      </div>

      {creating ? (
        <NewRoleDialog
          onClose={() => setCreating(false)}
          onCreate={async (name) => {
            const r = await exec(createRoleAction({ name, permissions: [] }), t('createdToast'), {
              refresh: false,
            });
            if (r.ok) router.replace(`/organization/roles?role=${r.data.id}`);
            return r.ok ? null : (r.message ?? '');
          }}
        />
      ) : null}
    </>
  );
}

function NewRoleDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string) => Promise<string | null>;
}) {
  const t = useTranslations('org.roles');
  const tc = useTranslations('org.common');
  const [name, setName] = useState('');
  return (
    <FormModal
      title={t('newTitle')}
      submitLabel={tc('create')}
      valid={name.trim().length > 0}
      onClose={onClose}
      onSubmit={() => onCreate(name.trim())}
    >
      <Field label={t('nameLabel')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
      </Field>
    </FormModal>
  );
}

function RoleDetail({
  role,
  catalog,
  canManage,
  onDeleted,
}: {
  role: Role;
  catalog: PermissionInfo[];
  canManage: boolean;
  onDeleted: () => void;
}) {
  const t = useTranslations('org.roles');
  const locale = useLocale();
  const confirm = useConfirm();
  const { exec } = useOrgActions();
  const { permissions: mine } = usePermissions();
  const [name, setName] = useState(role.name);
  const [selected, setSelected] = useState(() => new Set(role.permissions));
  const [busy, setBusy] = useState(false);

  const editable = canManage && !role.isSystem;
  const holds = (p: string) => mine.includes('*') || mine.includes(p);
  const groups = useMemo(() => {
    const map = new Map<string, PermissionInfo[]>();
    for (const p of catalog) {
      const g = permissionGroup(p.key);
      map.set(g, [...(map.get(g) ?? []), p]);
    }
    return [...map.entries()];
  }, [catalog]);

  const dirty =
    name.trim() !== role.name ||
    selected.size !== role.permissions.length ||
    role.permissions.some((p) => !selected.has(p));

  const toggle = (key: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  async function save() {
    setBusy(true);
    await exec(
      updateRoleAction(role.id, {
        name: name.trim(),
        permissions: [...selected],
        expectedUpdatedAt: role.updatedAt,
      }),
      t('savedToast'),
    );
    setBusy(false);
  }

  async function remove() {
    const ok = await confirm({
      title: t('deleteTitle', { name: role.name }),
      text: t('deleteText'),
      confirmLabel: t('delete'),
      danger: true,
    });
    if (!ok) return;
    const r = await exec(deleteRoleAction(role.id), t('deletedToast'), { refresh: false });
    if (r.ok) onDeleted();
  }

  return (
    <Card
      title={editable ? undefined : role.isSystem ? roleLabel(t, role) : role.name}
      sub={role.isSystem ? t('systemNote') : t('holders', { count: role.memberCount })}
      actions={
        editable ? (
          <Button
            size="sm"
            variant="danger"
            icon="trash"
            disabled={role.memberCount > 0}
            onClick={() => void remove()}
          >
            {t('delete')}
          </Button>
        ) : (
          <Badge tone={role.isSystem ? 'dark' : 'blue'}>
            {role.isSystem ? t('system') : t('custom')}
          </Badge>
        )
      }
    >
      <div className="og-matrix">
        {editable ? (
          <Field label={t('nameLabel')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
        ) : null}
        <div className="muted og-sm" aria-live="polite">
          {t('permissionsTitle')} ·{' '}
          {t('selectedOf', { selected: selected.size, total: catalog.length })}
        </div>
        {groups.map(([group, perms]) => (
          <fieldset className="og-pg" key={group}>
            <legend>
              <b>{t.has(`groups.${group}`) ? t(`groups.${group}`) : group}</b>
            </legend>
            <div className="og-perms">
              {perms.map((p) => {
                const locked = !editable || !holds(p.key);
                return (
                  <div className={locked ? 'og-perm is-locked' : 'og-perm'} key={p.key}>
                    <Checkbox
                      checked={selected.has(p.key)}
                      disabled={locked}
                      onChange={(e) => toggle(p.key, e.target.checked)}
                      label={
                        <span>
                          <span className="mono">{p.key}</span>
                          {locale === 'en' ? (
                            <span className="muted og-sm"> — {p.description}</span>
                          ) : null}
                        </span>
                      }
                    />
                    {editable && !holds(p.key) ? (
                      <span
                        className="og-lock"
                        tabIndex={0}
                        role="img"
                        aria-label={t('cannotHold')}
                        data-tip={t('cannotHold')}
                      >
                        <Icon name="lock" size={12} />
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
        {editable && dirty ? (
          <div className="og-dirty">
            <Button
              variant="dark"
              disabled={!name.trim()}
              loading={busy}
              onClick={() => void save()}
            >
              {t('save')}
            </Button>{' '}
            <Button
              variant="ghost"
              onClick={() => {
                setName(role.name);
                setSelected(new Set(role.permissions));
              }}
            >
              {t('discard')}
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
