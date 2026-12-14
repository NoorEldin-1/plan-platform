'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { TaskSummary } from '../../lib/api/tasks';
import { TasksEmpty } from './tasks-empty';
import { Assignees, DueLabel, PriorityBadge, StatusBadge, taskHref } from './task-bits';
import { GROUPS, groupTasks, toQuery, type Group } from './view-logic';
import type { ViewFilters } from '../../lib/api/saved-views';
import { Select } from '../controls';
import { BulkBar, type BulkMember } from '../tasks/bulk-bar';
import { useSelection } from '../tasks/use-selection';

/** Grouped table of a project's tasks (reference `/projects/:id/list`). The grouping lives in the URL too. */
export function ListView({
  tasks,
  today,
  group,
  filters,
  projectId,
  totalCount,
  canCreate,
  members = [],
  canBulk = false,
}: {
  tasks: TaskSummary[];
  today: string;
  group: Group;
  filters: ViewFilters;
  projectId: string;
  totalCount: number;
  canCreate: boolean;
  /** People a bulk edit can assign. */
  members?: BulkMember[];
  /** The caller may change tasks in bulk and the project is not archived. */
  canBulk?: boolean;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const tp = useTranslations('tasks.priority');
  const router = useRouter();
  const pathname = usePathname();
  const groups = groupTasks(tasks, group);
  const sel = useSelection(tasks.map((x) => x.id));
  const chosen = tasks.filter((x) => sel.selected.has(x.id));
  const tb = useTranslations('taskBulk');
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
          <Select
            className="pj-xs"
            value={group}
            aria-label={t('list.groupBy')}
            testId="list-group"
            options={GROUPS.map((g) => ({ value: g, label: t(`list.group.${g}`) }))}
            onChange={(v) => {
              const query = toQuery(filters, { group: v === 'status' ? '' : v });
              router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
            }}
          />
        </label>
      </div>
      {canBulk && chosen.length > 0 ? (
        <BulkBar
          projectId={projectId}
          targets={chosen.map((x) => ({ id: x.id, version: x.version }))}
          members={members}
          onClear={sel.clear}
        />
      ) : null}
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
                  {canBulk ? (
                    <th scope="col" className="bulk-check">
                      <input
                        type="checkbox"
                        aria-label={tb('selectAll')}
                        data-testid="select-all"
                        checked={chosen.length === tasks.length}
                        ref={(el) => {
                          if (el)
                            el.indeterminate = chosen.length > 0 && chosen.length < tasks.length;
                        }}
                        onChange={(e) =>
                          sel.toggleMany(
                            tasks.map((x) => x.id),
                            e.target.checked,
                          )
                        }
                      />
                    </th>
                  ) : null}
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
                      <th scope="colgroup" colSpan={canBulk ? 7 : 6}>
                        <span className="row gap-sm">
                          {canBulk ? (
                            <input
                              type="checkbox"
                              aria-label={tb('selectGroup', { name: label(g) })}
                              data-testid="select-group"
                              checked={g.tasks.every((x) => sel.selected.has(x.id))}
                              onChange={(e) =>
                                sel.toggleMany(
                                  g.tasks.map((x) => x.id),
                                  e.target.checked,
                                )
                              }
                            />
                          ) : null}
                          <b>{label(g)}</b>
                          <span className="muted num">{g.tasks.length}</span>
                        </span>
                      </th>
                    </tr>
                  ) : null}
                  {g.tasks.map((task) => (
                    <tr key={`${g.key}-${task.id}`} data-testid="list-row" data-code={task.code}>
                      {canBulk ? (
                        <td className="bulk-check">
                          <input
                            type="checkbox"
                            aria-label={tb('selectTask', { code: task.code })}
                            data-testid="select-row"
                            checked={sel.selected.has(task.id)}
                            onChange={(e) => sel.toggle(task.id, e.target.checked)}
                          />
                        </td>
                      ) : null}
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
