'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Avatar, Badge, Button, Card, EmptyState, Menu } from '@plan/ui';
import type { Member, Department } from '../../lib/api/org';
import type { Project } from '../../lib/api/projects';
import { useFormat } from '../../lib/use-format';
import { StatusBadge } from './status-badge';
import { useProjectTransition } from './use-project-transition';

export interface ProjectFilters {
  q: string;
  status: string;
  ownerMembershipId: string;
  departmentId: string;
  cursor: string;
}

export function ProjectsView({
  projects,
  nextCursor,
  filters,
  owners,
  departments,
}: {
  projects: Project[];
  nextCursor: string | null;
  filters: ProjectFilters;
  owners: Member[];
  departments: Pick<Department, 'id' | 'name'>[];
}) {
  const t = useTranslations('projects');
  const router = useRouter();
  const pathname = usePathname();
  const f = useFormat();
  const { entries } = useProjectTransition();
  const [q, setQ] = useState(filters.q);
  // The URL is the source of truth: clearing the filters (or going back) must clear the box too.
  const [seenQ, setSeenQ] = useState(filters.q);
  if (seenQ !== filters.q) {
    setSeenQ(filters.q);
    setQ(filters.q);
  }

  const go = (next: Partial<ProjectFilters>) => {
    const merged = { ...filters, cursor: '', ...next };
    const sp = new URLSearchParams(
      Object.entries(merged).filter(([, v]) => v) as [string, string][],
    );
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const filtered = Boolean(
    filters.q || filters.status || filters.ownerMembershipId || filters.departmentId,
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    go({ q: q.trim() });
  };

  return (
    <>
      <div className="pj-filters">
        <form className="pj-search" role="search" onSubmit={submit}>
          <input
            className="pj-q"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('searchPlaceholder')}
          />
        </form>
        <select
          className="select pj-select"
          aria-label={t('filters.status')}
          value={filters.status}
          onChange={(e) => go({ status: e.target.value })}
        >
          <option value="">{t('filters.statusOpen')}</option>
          <option value="all">{t('filters.statusAll')}</option>
          {(['draft', 'active', 'on_hold', 'delivered', 'archived'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`status.${s}`)}
            </option>
          ))}
        </select>
        <select
          className="select pj-select"
          aria-label={t('filters.owner')}
          value={filters.ownerMembershipId}
          onChange={(e) => go({ ownerMembershipId: e.target.value })}
        >
          <option value="">{t('filters.ownerAny')}</option>
          {owners.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </select>
        <select
          className="select pj-select"
          aria-label={t('filters.department')}
          value={filters.departmentId}
          onChange={(e) => go({ departmentId: e.target.value })}
        >
          <option value="">{t('filters.departmentAny')}</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
        {filtered ? (
          <Button size="sm" variant="ghost" onClick={() => router.replace(pathname)}>
            {t('filters.clear')}
          </Button>
        ) : null}
      </div>

      {projects.length === 0 ? (
        filtered ? (
          <EmptyState
            icon="search"
            title={t('emptyFilteredTitle')}
            description={t('emptyFilteredText')}
          />
        ) : (
          <EmptyState icon="folder" title={t('emptyTitle')} description={t('emptyText')} />
        )
      ) : (
        <Card className="pj-tablecard">
          <div className="table-wrap">
            <table className="table pj-table" aria-label={t('listLabel')}>
              <thead>
                <tr>
                  <th>{t('cols.project')}</th>
                  <th>{t('cols.status')}</th>
                  <th>{t('cols.owner')}</th>
                  <th>{t('cols.members')}</th>
                  <th>{t('cols.target')}</th>
                  <th>
                    <span className="sr-only">{t('cols.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => {
                  const items = entries(p);
                  return (
                    <tr
                      key={p.id}
                      data-testid="project-row"
                      className={p.readOnly ? 'pj-arch' : undefined}
                    >
                      <td>
                        <Link className="pj-pname" href={`/projects/${p.id}/overview`}>
                          <b>{p.title}</b>
                          <span className="muted">
                            <span className="pj-code">{p.code}</span>
                          </span>
                        </Link>
                      </td>
                      <td>
                        <div className="row gap-sm">
                          <StatusBadge status={p.status} />
                          {p.readOnly ? <Badge>{t('readOnlyBadge')}</Badge> : null}
                        </div>
                      </td>
                      <td>
                        <div className="row gap-sm">
                          <Avatar name={p.owner.displayName} size="sm" decorative />
                          {p.owner.displayName}
                        </div>
                      </td>
                      <td className="num">{f.num(p.memberCount)}</td>
                      <td>
                        <span className="pj-due">{f.dateLong(p.targetDate)}</span>
                      </td>
                      <td className="pj-act">
                        {items.length ? (
                          <Menu
                            label={p.title}
                            items={items}
                            trigger={
                              <Button
                                iconOnly
                                size="sm"
                                variant="ghost"
                                icon="more"
                                aria-label={`${t('rowActions')}: ${p.title}`}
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
        </Card>
      )}

      {filters.cursor || nextCursor ? (
        <div className="row mt" style={{ justifyContent: 'center' }}>
          {filters.cursor ? (
            <Button size="sm" onClick={() => go({ cursor: '' })}>
              {t('first')}
            </Button>
          ) : null}
          {nextCursor ? (
            <Button size="sm" onClick={() => go({ cursor: nextCursor })}>
              {t('next')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
