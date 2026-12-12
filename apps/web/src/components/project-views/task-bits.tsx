'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Avatar, Badge, Icon } from '@plan/ui';
import type { TaskPerson, TaskSummary } from '../../lib/api/tasks';
import { useFormat } from '../../lib/use-format';
import { PRIORITY_TONE, STATUS_TONE } from '../tasks/labels';
import { isOverdue } from './view-logic';

export function StatusBadge({ status }: { status: TaskSummary['status'] }) {
  const t = useTranslations('tasks.status');
  return (
    <Badge tone={STATUS_TONE[status]} dot>
      {t(status)}
    </Badge>
  );
}

export function PriorityBadge({ priority }: { priority: TaskSummary['priority'] }) {
  const t = useTranslations('tasks.priority');
  return <Badge tone={PRIORITY_TONE[priority]}>{t(priority)}</Badge>;
}

export function Assignees({ people, max = 3 }: { people: TaskPerson[]; max?: number }) {
  const t = useTranslations('projectViews');
  if (people.length === 0) {
    return (
      <span className="pj-unassigned" title={t('unassigned')}>
        <Icon name="user" size={14} />
        <span className="sr-only">{t('unassigned')}</span>
      </span>
    );
  }
  const shown = people.slice(0, max);
  return (
    <span className="pv-avatars">
      {shown.map((p) => (
        <Avatar key={p.membershipId} name={p.displayName} size="sm" />
      ))}
      {people.length > max ? <span className="pv-more-n num">+{people.length - max}</span> : null}
    </span>
  );
}

export function DueLabel({ task, today }: { task: TaskSummary; today: string }) {
  const f = useFormat();
  const t = useTranslations('projectViews');
  if (!task.dueDate) return <span className="muted pv-due">{t('noDue')}</span>;
  const late = isOverdue(task, today);
  return (
    <span className={`pj-due${late ? ' is-late' : ''}`}>
      <Icon name="calendar" size={13} />
      <span>{f.date(task.dueDate)}</span>
      {late ? <span className="sr-only"> ({t('overdue')})</span> : null}
    </span>
  );
}

export const taskHref = (id: string): string => `/tasks/${encodeURIComponent(id)}`;

export function TaskLink({ task, className }: { task: TaskSummary; className?: string }) {
  return (
    <Link href={taskHref(task.id)} className={className}>
      {task.title}
    </Link>
  );
}
