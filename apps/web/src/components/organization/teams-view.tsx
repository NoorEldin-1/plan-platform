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
  Input,
  Menu,
  useConfirm,
  type MenuEntry,
} from '@plan/ui';
import {
  createTeamAction,
  deleteTeamAction,
  updateTeamAction,
} from '../../app/(shell)/organization/actions';
import type { Team } from '../../lib/api/org';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from './form-modal';
import { useOrgActions } from './use-org-actions';
import { Select } from '../controls';

type Editing = { mode: 'create' } | { mode: 'edit'; team: Team } | null;

export function TeamsView({
  teams,
  nextCursor,
  cursor,
  q,
  departments,
}: {
  teams: Team[];
  nextCursor: string | null;
  cursor: string;
  q: string;
  departments: { id: string; name: string }[];
}) {
  const t = useTranslations('org.teams');
  const tc = useTranslations('org.common');
  const router = useRouter();
  const pathname = usePathname();
  const confirm = useConfirm();
  const { exec } = useOrgActions();
  const { can } = usePermissions();
  const [editing, setEditing] = useState<Editing>(null);
  const [search, setSearch] = useState(q);
  const manage = can('team.manage');

  const go = (params: Record<string, string>) => {
    const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const deptName = (id: string | null) => departments.find((d) => d.id === id)?.name;

  async function remove(team: Team) {
    const ok = await confirm({
      title: t('deleteTitle', { name: team.name }),
      text: t('deleteText'),
      confirmLabel: tc('delete'),
      danger: true,
    });
    if (ok) await exec(deleteTeamAction(team.id), t('deletedToast'));
  }
  const menu = (team: Team): MenuEntry[] => [
    {
      id: 'edit',
      label: tc('edit'),
      icon: 'edit',
      onSelect: () => setEditing({ mode: 'edit', team }),
    },
    {
      id: 'delete',
      label: tc('delete'),
      icon: 'trash',
      danger: true,
      onSelect: () => void remove(team),
    },
  ];
  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    go({ q: search.trim() });
  };

  return (
    <>
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <form className="search og-search" role="search" onSubmit={submitSearch}>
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

      {teams.length === 0 ? (
        <EmptyState icon="users" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g3" role="list" aria-label={t('listLabel')}>
          {teams.map((team) => (
            <Card key={team.id} role="listitem" data-testid="team-card" className="og-team">
              <div
                className="row"
                style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
              >
                <h3 className="h3" style={{ margin: 0 }}>
                  {team.name}
                </h3>
                {manage ? (
                  <Menu
                    label={team.name}
                    items={menu(team)}
                    trigger={
                      <Button
                        iconOnly
                        size="sm"
                        variant="ghost"
                        icon="more"
                        aria-label={`${tc('actions')}: ${team.name}`}
                        aria-haspopup="menu"
                      />
                    }
                  />
                ) : null}
              </div>
              <div>
                {deptName(team.departmentId) ? (
                  <Badge tone="blue">{deptName(team.departmentId)}</Badge>
                ) : (
                  <span className="muted">{tc('noDepartment')}</span>
                )}
              </div>
            </Card>
          ))}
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
        <TeamDialog editing={editing} departments={departments} onClose={() => setEditing(null)} />
      ) : null}
    </>
  );
}

function TeamDialog({
  editing,
  departments,
  onClose,
}: {
  editing: NonNullable<Editing>;
  departments: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useTranslations('org.teams');
  const tc = useTranslations('org.common');
  const { exec } = useOrgActions();
  const current = editing.mode === 'edit' ? editing.team : null;
  const [name, setName] = useState(current?.name ?? '');
  const [departmentId, setDepartmentId] = useState(current?.departmentId ?? '');
  return (
    <FormModal
      title={current ? t('editTitle') : t('newTitle')}
      submitLabel={current ? tc('save') : tc('create')}
      valid={name.trim().length > 0}
      onClose={onClose}
      onSubmit={async () => {
        const body = { name: name.trim(), departmentId: departmentId || null };
        const r = await exec(
          current
            ? updateTeamAction(current.id, { ...body, expectedUpdatedAt: current.updatedAt })
            : createTeamAction(body),
          current ? t('savedToast') : t('createdToast'),
        );
        return r.ok ? null : (r.message ?? '');
      }}
    >
      <Field label={tc('name')} required>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
      </Field>
      <Field label={tc('department')}>
        <Select
          value={departmentId}
          onChange={setDepartmentId}
          options={[
            { value: '', label: tc('noDepartment') },
            ...departments.map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
      </Field>
    </FormModal>
  );
}
