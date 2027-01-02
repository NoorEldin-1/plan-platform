'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { REMOVE_CONFIRM_WORD } from '@plan/validation';
import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Menu,
  Modal,
  Segmented,
  useConfirm,
  type MenuEntry,
} from '@plan/ui';
import {
  reactivateMemberAction,
  removeMemberAction,
  suspendMemberAction,
  updateMemberDepartmentAction,
} from '../../app/(shell)/organization/actions';
import type { Member, Role } from '../../lib/api/org';
import { isFeatureOn } from '../../lib/feature-flags';
import { usePermissions, useSession } from '../../lib/session-context';
import { TransitionLink } from '../../lib/view-transitions';
import { AiAccessDialog } from './ai-access-dialog';
import { GrantsDialog } from './grants-dialog';
import { roleLabel } from './labels';
import { OwnershipCard } from './ownership-card';
import { useOrgActions } from './use-org-actions';
import { Select } from '../controls';

const SCOPE_KEY = { workspace: 'Workspace', department: 'Department', project: 'Project' } as const;

export interface MembersViewProps {
  members: Member[];
  nextCursor: string | null;
  filters: { q: string; status: string; departmentId: string; cursor: string };
  departments: { id: string; name: string }[];
  roles: Role[];
  /** Active members (for the ownership transfer picker and the owners list). */
  candidates: Member[];
  activeCount: number;
  suspendedCount: number;
  currentUserId: string;
}

export function MembersView({
  members,
  nextCursor,
  filters,
  departments,
  roles,
  candidates,
  activeCount,
  suspendedCount,
  currentUserId,
}: MembersViewProps) {
  const t = useTranslations('org.members');
  const tc = useTranslations('org.common');
  const tr = useTranslations('org.roles');
  const router = useRouter();
  const pathname = usePathname();
  const confirm = useConfirm();
  const { exec } = useOrgActions();
  const { can } = usePermissions();
  const [grantsFor, setGrantsFor] = useState<Member | null>(null);
  const [aiFor, setAiFor] = useState<Member | null>(null);
  const mcpOn = isFeatureOn(useSession().featureFlags, 'mcp.server');
  const [deptFor, setDeptFor] = useState<Member | null>(null);
  const [deptValue, setDeptValue] = useState('');
  const [deptBusy, setDeptBusy] = useState(false);
  const canManage = can('member.manage');
  const [search, setSearch] = useState(filters.q);

  const canSuspend = can('member.suspend');
  // Roles are given and taken away by organization owners only (the API enforces it).
  const canGrant = can('org.transfer_ownership');
  const filtered = Boolean(filters.q || filters.status || filters.departmentId);

  function navigate(next: Partial<typeof filters>) {
    const merged = { ...filters, cursor: '', ...next };
    const params = new URLSearchParams();
    if (merged.q) params.set('q', merged.q);
    if (merged.status) params.set('status', merged.status);
    if (merged.departmentId) params.set('department', merged.departmentId);
    if (merged.cursor) params.set('cursor', merged.cursor);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  }

  const submitSearch = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const typed = e.currentTarget.querySelector('input')?.value ?? search;
    navigate({ q: typed.trim() });
  };

  async function suspend(m: Member) {
    const ok = await confirm({
      title: t('suspendTitle', { name: m.displayName }),
      text: t('suspendText'),
      confirmLabel: t('suspend'),
      danger: true,
    });
    if (ok) await exec(suspendMemberAction(m.id), t('suspendedToast', { name: m.displayName }));
  }
  async function reactivate(m: Member) {
    const ok = await confirm({
      title: t('reactivateTitle', { name: m.displayName }),
      text: t('reactivateText'),
      confirmLabel: t('reactivate'),
    });
    if (ok)
      await exec(reactivateMemberAction(m.id), t('reactivatedToast', { name: m.displayName }));
  }
  async function remove(m: Member) {
    const ok = await confirm({
      title: t('removeTitle', { name: m.displayName }),
      text: `${t('removeText')} ${t(canGrant ? 'removeProjectsToYou' : 'removeProjectsToOwner')}`,
      confirmLabel: t('remove'),
      danger: true,
      typedWord: REMOVE_CONFIRM_WORD,
    });
    if (ok) await exec(removeMemberAction(m.id), t('removedToast', { name: m.displayName }));
  }

  function menuFor(m: Member): MenuEntry[] {
    const self = m.userId === currentUserId;
    const items: MenuEntry[] = [];
    if (canGrant)
      items.push({
        id: 'roles',
        label: t('manageRoles'),
        icon: 'shield',
        onSelect: () => setGrantsFor(m),
      });
    if (canManage)
      items.push({
        id: 'department',
        label: t('changeDepartment'),
        icon: 'folder',
        onSelect: () => {
          setDeptValue(m.departmentId ?? '');
          setDeptFor(m);
        },
      });
    if (canSuspend && !self) {
      if (mcpOn)
        items.push({
          id: 'ai-access',
          label: t('aiAccess.menu'),
          icon: 'link',
          onSelect: () => setAiFor(m),
        });
      if (items.length) items.push({ type: 'separator', id: 'sep' });
      items.push(
        m.status === 'active'
          ? { id: 'suspend', label: t('suspend'), icon: 'lock', onSelect: () => void suspend(m) }
          : {
              id: 'reactivate',
              label: t('reactivate'),
              icon: 'refresh',
              onSelect: () => void reactivate(m),
            },
        {
          id: 'remove',
          label: t('remove'),
          icon: 'trash',
          danger: true,
          onSelect: () => void remove(m),
        },
      );
    }
    return items;
  }

  const scopeText = (g: Member['roles'][number]) =>
    g.scopeType === 'organization'
      ? tc('wholeOrg')
      : (departments.find((d) => d.id === g.scopeId)?.name ??
        t(`grants.scope${SCOPE_KEY[g.scopeType]}`));

  /** The same role on several projects is one line with a count, not one line per project. */
  const roleLines = (m: Member) => {
    const lines = new Map<
      string,
      { grant: Member['roles'][number]; scope: string; count: number }
    >();
    for (const g of m.roles) {
      const scope = scopeText(g);
      const key = `${g.roleId}|${scope}`;
      const line = lines.get(key);
      if (line) line.count += 1;
      else lines.set(key, { grant: g, scope, count: 1 });
    }
    return [...lines.values()];
  };

  return (
    <>
      <div className="grid g4 mb mt">
        <div className="kpi">
          <div className="label">{t('kpiActive')}</div>
          <div className="value num">{activeCount}</div>
        </div>
        <div className="kpi">
          <div className="label">{t('kpiSuspended')}</div>
          <div className="value num">{suspendedCount}</div>
        </div>
      </div>

      <Card>
        <div className="og-filters">
          <form className="search og-search" role="search" onSubmit={submitSearch}>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('searchPlaceholder')}
              aria-label={t('searchLabel')}
            />
          </form>
          <Segmented
            aria-label={t('statusLabel')}
            value={filters.status || 'all'}
            onChange={(v) => navigate({ status: v === 'all' ? '' : v })}
            items={[
              { value: 'all', label: t('all') },
              { value: 'active', label: t('active') },
              { value: 'suspended', label: t('suspended') },
            ]}
          />
          <Select
            aria-label={tc('department')}
            value={filters.departmentId}
            onChange={(v) => navigate({ departmentId: v })}
            options={[
              { value: '', label: tc('allDepartments') },
              ...departments.map((d) => ({ value: d.id, label: d.name })),
            ]}
          />
        </div>

        {members.length === 0 ? (
          <EmptyState
            icon="search"
            title={t('emptyTitle')}
            description={t('emptyText')}
            action={
              filtered ? (
                <Button size="sm" onClick={() => router.replace(pathname)}>
                  {t('clear')}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="table-wrap" role="region" aria-label={t('tableLabel')} tabIndex={0}>
            <table className="table og-table">
              <thead>
                <tr>
                  <th scope="col">{t('colMember')}</th>
                  <th scope="col">{t('colRoles')}</th>
                  <th scope="col">{tc('department')}</th>
                  <th scope="col">{t('colStatus')}</th>
                  <th scope="col">
                    <span className="sr-only">{tc('actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const entries = menuFor(m);
                  return (
                    <tr key={m.id} data-testid="member-row">
                      <td>
                        <div className="row">
                          <Avatar name={m.displayName} decorative />
                          <div>
                            <b>{m.displayName}</b>
                            {m.userId === currentUserId ? (
                              <span className="tag">{t('you')}</span>
                            ) : null}
                            <div className="muted og-sm">{m.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        {m.roles.length === 0 ? (
                          <span className="muted">{t('noGrants')}</span>
                        ) : (
                          <div className="og-grants">
                            {roleLines(m).map(({ grant: g, scope, count }) => (
                              <span className="og-grant" key={g.grantId}>
                                <Badge tone={g.key === 'owner' ? 'violet' : 'blue'}>
                                  {roleLabel(tr, {
                                    key: g.key,
                                    name: g.name,
                                    isSystem: !g.key.startsWith('custom_'),
                                  })}
                                </Badge>
                                <span className="og-scope">
                                  {count > 1 ? `${scope} × ${count}` : scope}
                                </span>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>{m.departmentName ?? <span className="muted">—</span>}</td>
                      <td>
                        <Badge tone={m.status === 'active' ? 'green' : 'red'} dot>
                          {t(m.status)}
                        </Badge>
                      </td>
                      <td>
                        {entries.length ? (
                          <Menu
                            label={t('actionsFor', { name: m.displayName })}
                            items={entries}
                            trigger={
                              <Button
                                iconOnly
                                size="sm"
                                variant="ghost"
                                icon="more"
                                aria-label={t('actionsFor', { name: m.displayName })}
                                aria-haspopup="menu"
                              />
                            }
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {filters.cursor || nextCursor ? (
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 12 }}>
            {filters.cursor ? (
              <TransitionLink className="btn btn-sm" href={pathname + queryWithout(filters)}>
                {tc('first')}
              </TransitionLink>
            ) : (
              <span />
            )}
            {nextCursor ? (
              <Button size="sm" onClick={() => navigate({ cursor: nextCursor })}>
                {tc('next')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </Card>

      <div className="mt">
        <OwnershipCard candidates={candidates} roles={roles} currentUserId={currentUserId} />
      </div>

      {deptFor ? (
        <Modal
          open
          title={t('changeDepartmentTitle', { name: deptFor.displayName })}
          onClose={() => setDeptFor(null)}
          footer={
            <>
              <Button onClick={() => setDeptFor(null)}>{t('cancel')}</Button>
              <Button
                variant="dark"
                disabled={deptBusy}
                data-testid="member-department-save"
                onClick={async () => {
                  setDeptBusy(true);
                  const res = await exec(
                    updateMemberDepartmentAction(deptFor.id, deptValue || null, deptFor.updatedAt),
                    t('departmentChanged', { name: deptFor.displayName }),
                  );
                  setDeptBusy(false);
                  if (res.ok) setDeptFor(null);
                }}
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <Field label={t('department')} hint={t('changeDepartmentHint')}>
            <Select
              value={deptValue}
              onChange={setDeptValue}
              testId="member-department-select"
              options={[
                { value: '', label: t('noDepartment') },
                ...departments.map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          </Field>
        </Modal>
      ) : null}

      {aiFor ? <AiAccessDialog member={aiFor} onClose={() => setAiFor(null)} /> : null}

      {grantsFor ? (
        <GrantsDialog
          member={grantsFor}
          roles={roles}
          departments={departments}
          onClose={() => setGrantsFor(null)}
        />
      ) : null}
    </>
  );
}

function queryWithout(filters: { q: string; status: string; departmentId: string }): string {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.status) params.set('status', filters.status);
  if (filters.departmentId) params.set('department', filters.departmentId);
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}
