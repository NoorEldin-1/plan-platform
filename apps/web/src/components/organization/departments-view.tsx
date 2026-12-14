'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Icon,
  Input,
  Menu,
  useConfirm,
  type MenuEntry,
} from '@plan/ui';
import {
  createDepartmentAction,
  deleteDepartmentAction,
  updateDepartmentAction,
} from '../../app/(shell)/organization/actions';
import type { Department, Member } from '../../lib/api/org';
import { usePermissions } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';
import { FormModal } from './form-modal';
import { useOrgActions } from './use-org-actions';
import { Select } from '../controls';

type Editing = { mode: 'create' } | { mode: 'edit'; department: Department } | null;

export function DepartmentsView({
  departments,
  allDepartments,
  nextCursor,
  cursor,
  q,
  managers,
}: {
  departments: Department[];
  /** Every department (for the parent picker and the parent label). */
  allDepartments: Department[];
  nextCursor: string | null;
  cursor: string;
  q: string;
  managers: Member[];
}) {
  const t = useTranslations('org.departments');
  const tc = useTranslations('org.common');
  const router = useRouter();
  const pathname = usePathname();
  const confirm = useConfirm();
  const { exec } = useOrgActions();
  const { can } = usePermissions();
  const [editing, setEditing] = useState<Editing>(null);
  const [search, setSearch] = useState(q);
  const manage = can('department.manage');
  const byId = new Map(allDepartments.map((d) => [d.id, d]));

  const go = (params: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };

  async function remove(d: Department) {
    const ok = await confirm({
      title: t('deleteTitle', { name: d.name }),
      text: t('deleteText'),
      confirmLabel: tc('delete'),
      danger: true,
    });
    if (ok) await exec(deleteDepartmentAction(d.id), t('deletedToast'));
  }

  const menu = (d: Department): MenuEntry[] => [
    {
      id: 'edit',
      label: tc('edit'),
      icon: 'edit',
      onSelect: () => setEditing({ mode: 'edit', department: d }),
    },
    {
      id: 'delete',
      label: tc('delete'),
      icon: 'trash',
      danger: true,
      onSelect: () => void remove(d),
    },
  ];

  const search_ = (e: FormEvent) => {
    e.preventDefault();
    go({ q: search.trim() });
  };

  return (
    <>
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <form className="search og-search" role="search" onSubmit={search_}>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
          />
        </form>
        {manage ? (
          <Button variant="dark" icon="plus" onClick={() => setEditing({ mode: 'create' })}>
            {t('new')}
          </Button>
        ) : null}
      </div>

      {departments.length === 0 ? (
        <EmptyState icon="building" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" role="list" aria-label={t('listLabel')}>
          {departments.map((d) => {
            const manager = managers.find((m) => m.id === d.managerMembershipId);
            const parent = d.parentId ? byId.get(d.parentId) : undefined;
            return (
              <Card key={d.id} role="listitem" data-testid="department-card" className="og-dept">
                <div
                  className="row"
                  style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
                >
                  <div style={{ minWidth: 0 }}>
                    <h3 className="h3" style={{ margin: 0 }}>
                      {d.name}
                    </h3>
                    {parent ? <div className="muted og-sm">{parent.name}</div> : null}
                  </div>
                  {manage ? (
                    <Menu
                      label={d.name}
                      items={menu(d)}
                      trigger={
                        <Button
                          iconOnly
                          size="sm"
                          variant="ghost"
                          icon="more"
                          aria-label={`${tc('actions')}: ${d.name}`}
                          aria-haspopup="menu"
                        />
                      }
                    />
                  ) : null}
                </div>
                <div className="og-line">
                  <Icon name="user" size={14} />
                  {manager ? manager.displayName : <span className="muted">{t('noManager')}</span>}
                </div>
                <div className="row wrap">
                  <Badge>{t('members', { count: d.memberCount })}</Badge>
                  <Badge>{t('teams', { count: d.teamCount })}</Badge>
                </div>
                <TransitionLink
                  className="btn btn-sm btn-ghost"
                  href={`/organization/members?department=${d.id}`}
                >
                  {t('members', { count: d.memberCount })}
                </TransitionLink>
              </Card>
            );
          })}
        </div>
      )}

      {cursor || nextCursor ? (
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
          {cursor ? (
            <Button size="sm" onClick={() => go({ q })}>
              {tc('first')}
            </Button>
          ) : (
            <span />
          )}
          {nextCursor ? (
            <Button size="sm" onClick={() => go({ q, cursor: nextCursor })}>
              {tc('next')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {editing ? (
        <DepartmentDialog
          editing={editing}
          departments={allDepartments}
          managers={managers}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function DepartmentDialog({
  editing,
  departments,
  managers,
  onClose,
}: {
  editing: NonNullable<Editing>;
  departments: Department[];
  managers: Member[];
  onClose: () => void;
}) {
  const t = useTranslations('org.departments');
  const tc = useTranslations('org.common');
  const { exec } = useOrgActions();
  const current = editing.mode === 'edit' ? editing.department : null;
  const [name, setName] = useState(current?.name ?? '');
  const [parentId, setParentId] = useState(current?.parentId ?? '');
  const [managerId, setManagerId] = useState(current?.managerMembershipId ?? '');

  const parents = departments.filter((d) => d.id !== current?.id);
  return (
    <FormModal
      title={current ? t('editTitle') : t('newTitle')}
      submitLabel={current ? tc('save') : tc('create')}
      valid={name.trim().length > 0}
      onClose={onClose}
      onSubmit={async () => {
        const body = {
          name: name.trim(),
          parentId: parentId || null,
          managerMembershipId: managerId || null,
        };
        const r = await exec(
          current
            ? updateDepartmentAction(current.id, { ...body, expectedUpdatedAt: current.updatedAt })
            : createDepartmentAction(body),
          current ? t('savedToast') : t('createdToast'),
        );
        return r.ok ? null : (r.message ?? '');
      }}
    >
      <Field label={tc('name')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
      </Field>
      <Field label={t('parent')}>
        <Select
          value={parentId}
          onChange={setParentId}
          options={[
            { value: '', label: t('topLevel') },
            ...parents.map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
      </Field>
      <Field label={t('manager')}>
        <Select
          value={managerId}
          onChange={setManagerId}
          options={[
            { value: '', label: t('noManager') },
            ...managers.map((m) => ({ value: m.id, label: m.displayName })),
          ]}
        />
      </Field>
    </FormModal>
  );
}
