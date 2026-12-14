'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { TaskSummary } from '../../lib/api/tasks';
import { TasksEmpty } from './tasks-empty';
import { Assignees, DueLabel, PriorityBadge, StatusBadge, taskHref } from './task-bits';
import { GROUPS, groupTasks, toQuery, type Group } from './view-logic';
import type { ViewFilters } from '../../lib/api/saved-views';

/** Grouped table of a project's tasks (reference `/projects/:id/list`). The grouping lives in the URL too. */
export function ListView({
  tasks,
  today,
  group,
  filters,
  projectId,
  totalCount,
  canCreate,
}: {
  tasks: TaskSummary[];
  today: string;
  group: Group;
  filters: ViewFilters;
  projectId: string;
  totalCount: number;
  canCreate: boolean;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const tp = useTranslations('tasks.priority');
  const router = useRouter();
  const pathname = usePathname();
  const groups = groupTasks(tasks, group);
  const label = (g: { key: string; value: string }): string =>
    group === 'status'
      ? ts(g.value as TaskSummary['status'])
      : group === 'priority'
        ? tp(g.value as TaskSummary['priority'])
        : g.key === 'none'
          ? t('unassigned')
          : g.value;

  return (
    <div data-testid="list-view">
      <div className="pv-listbar">
        <label className="row gap-sm pj-sub">
          <span className="muted">{t('list.groupBy')}</span>
          <select
            className="select pj-select"
            value={group}
            aria-label={t('list.groupBy')}
            data-testid="list-group"
            onChange={(e) => {
              const query = toQuery(filters, {
                group: e.target.value === 'status' ? '' : e.target.value,
              });
              router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
            }}
          >
            {GROUPS.map((g) => (
              <option key={g} value={g}>
                {t(`list.group.${g}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      {tasks.length === 0 ? (
        <TasksEmpty
          projectId={projectId}
          totalCount={totalCount}
          canCreate={canCreate}
          icon="list"
          testId="list-empty"
        />
      ) : (
        <div className="card pj-tablecard">
          <div className="table-wrap" tabIndex={0} role="region" aria-label={t('list.tableLabel')}>
            <table className="table pj-ltable" data-testid="list-table">
              <thead>
                <tr>
                  <th scope="col">{t('list.cols.task')}</th>
                  <th scope="col">{t('list.cols.status')}</th>
                  <th scope="col">{t('list.cols.priority')}</th>
                  <th scope="col">{t('list.cols.assignees')}</th>
                  <th scope="col">{t('list.cols.due')}</th>
                  <th scope="col">{t('list.cols.labels')}</th>
                </tr>
              </thead>
              {groups.map((g) => (
                <tbody key={g.key} className="pj-group" data-testid="list-group-body">
                  {group !== 'none' ? (
                    <tr className="pj-ghead">
                      <th scope="colgroup" colSpan={6}>
                        <span className="row gap-sm">
                          <b>{label(g)}</b>
                          <span className="muted num">{g.tasks.length}</span>
                        </span>
                      </th>
                    </tr>
                  ) : null}
                  {g.tasks.map((task) => (
                    <tr key={`${g.key}-${task.id}`} data-testid="list-row" data-code={task.code}>
                      <td className="pj-titlecell">
                        <Link href={taskHref(task.id)} className="pj-key mono">
                          {task.code}
                        </Link>{' '}
                        <Link href={taskHref(task.id)} className="pj-ttl">
                          {task.title}
                        </Link>
                      </td>
                      <td>
                        <StatusBadge status={task.status} />
                      </td>
                      <td>
                        <PriorityBadge priority={task.priority} />
                      </td>
                      <td>
                        <Assignees people={task.assignees} />
                      </td>
                      <td>
                        <DueLabel task={task} today={today} />
                      </td>
                      <td>
                        <span className="row wrap gap-sm">
                          {task.tags.map((x) => (
                            <span key={x} className="tag">
                              {x}
                            </span>
                          ))}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
