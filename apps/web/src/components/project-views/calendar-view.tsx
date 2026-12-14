'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Icon } from '@plan/ui';
import type { ViewFilters } from '../../lib/api/saved-views';
import type { TaskSummary } from '../../lib/api/tasks';
import { useFormat } from '../../lib/use-format';
import { STATUS_TONE } from '../tasks/labels';
import { taskHref } from './task-bits';
import {
  isOverdue,
  monthGrid,
  monthKey,
  monthOfDay,
  scheduleTasks,
  shiftMonth,
  toQuery,
  type Month,
} from './view-logic';

const SHOWN_PER_DAY = 3;

/**
 * Month calendar of a project's tasks by due date (reference `/projects/:id/calendar`). Tasks without a due date
 * wait in a side list. The month lives in the URL (`?month=2026-12`) next to the filters.
 */
export function CalendarView({
  tasks,
  today,
  month,
  filters,
}: {
  tasks: TaskSummary[];
  today: string;
  month: Month;
  filters: ViewFilters;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const pathname = usePathname();
  const [open, setOpen] = useState<string | null>(null);
  const weekStart = ar ? 6 : 0;
  const grid = monthGrid(month, weekStart);
  const { byDay, unscheduled } = scheduleTasks(tasks);
  const monthStart = `${monthKey(month)}-01`;
  const href = (m: Month) => {
    const q = toQuery(filters, { month: monthKey(m) });
    return `${pathname}?${q}`;
  };
  const here = monthOfDay(today);
  const dow = grid[0]!.map((d) => f.date(d.date, { weekday: 'short' }));
  const inMonth = tasks.filter(
    (x) => x.dueDate && monthKey(monthOfDay(x.dueDate)) === monthKey(month),
  );

  return (
    <div className="pj-calwrap" data-testid="calendar-view">
      <section className="card" aria-label={t('calendar.label')}>
        <div className="row between pv-calbar">
          <div className="row gap-sm">
            <Link
              href={href(shiftMonth(month, -1))}
              className="btn btn-icon btn-sm"
              aria-label={t('calendar.prev')}
              data-testid="cal-prev"
            >
              <Icon name="chevLeft" size={16} flip />
            </Link>
            <h2 className="h3 pj-month" data-testid="cal-month" aria-live="polite">
              {f.date(monthStart, { month: 'long', year: 'numeric' })}
            </h2>
            <Link
              href={href(shiftMonth(month, 1))}
              className="btn btn-icon btn-sm"
              aria-label={t('calendar.next')}
              data-testid="cal-next"
            >
              <Icon name="chevRight" size={16} flip />
            </Link>
          </div>
          <Link href={href(here)} className="btn btn-sm" data-testid="cal-today">
            {t('calendar.today')}
          </Link>
        </div>
        <p className="muted pj-sub" data-testid="cal-summary">
          {t('calendar.summary', { count: inMonth.length })}
        </p>
        {/* Scrolls sideways on narrow screens: focusable so keyboard users can scroll it (WCAG 2.1.1). */}
        <div className="pv-calscroll" tabIndex={0} role="region" aria-label={t('calendar.label')}>
          <div className="cal pj-cal" role="group" aria-label={t('calendar.label')}>
            {dow.map((d, i) => (
              <div key={i} className="dow" aria-hidden="true">
                {d}
              </div>
            ))}
            {grid.flat().map((day) => {
              const list = byDay.get(day.date) ?? [];
              const expanded = open === day.date;
              const shown = expanded ? list : list.slice(0, SHOWN_PER_DAY);
              const dayNo = Number(day.date.slice(8));
              return (
                <div
                  key={day.date}
                  role="group"
                  className={`day pj-day${day.inMonth ? '' : ' out'}${day.date === today ? ' today' : ''}`}
                  aria-label={t('calendar.dayLabel', {
                    date: f.date(day.date, { dateStyle: 'full' }),
                    count: list.length,
                  })}
                  data-testid="cal-day"
                  data-date={day.date}
                >
                  <span className="pj-dn num" aria-hidden="true">
                    {f.num(dayNo)}
                  </span>
                  {shown.map((task) => (
                    <Link
                      key={task.id}
                      href={taskHref(task.id)}
                      className={`pj-pill pv-pill tone-${STATUS_TONE[task.status]}${isOverdue(task, today) ? ' is-late' : ''}`}
                      title={`${task.code} ${task.title} · ${ts(task.status)}`}
                      data-testid="cal-task"
                      data-code={task.code}
                    >
                      <b>{task.code}</b> {task.title}
                    </Link>
                  ))}
                  {list.length > SHOWN_PER_DAY ? (
                    <button
                      type="button"
                      className="pj-more"
                      aria-expanded={expanded}
                      data-testid="cal-more"
                      onClick={() => setOpen(expanded ? null : day.date)}
                    >
                      {expanded
                        ? t('calendar.less')
                        : t('calendar.more', { count: list.length - SHOWN_PER_DAY })}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </section>
      <aside className="card" aria-label={t('calendar.unscheduled')} data-testid="cal-unscheduled">
        <h2 className="h3">{t('calendar.unscheduled')}</h2>
        <p className="muted pj-sub">{t('calendar.unscheduledHint')}</p>
        {unscheduled.length === 0 ? (
          <p className="muted">{t('calendar.noneUnscheduled')}</p>
        ) : (
          <ul className="pv-unsch">
            {unscheduled.map((task) => (
              <li key={task.id} className="pj-unsch" data-testid="cal-unscheduled-task">
                <Link href={taskHref(task.id)} className="pj-key mono">
                  {task.code}
                </Link>
                <Link href={taskHref(task.id)}>{task.title}</Link>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}
