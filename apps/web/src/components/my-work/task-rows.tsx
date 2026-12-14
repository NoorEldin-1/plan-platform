import Link from 'next/link';
import { Badge, Icon } from '@plan/ui';
import type { MyTask } from '../../lib/api/my-work';
import { PRIORITY_TONE, STATUS_TONE, projectTitle } from './labels';

export interface TaskRowsText {
  status: (s: string) => string;
  priority: (p: string) => string;
  overdue: string;
  noDue: string;
  date: (iso: string) => string;
}

/** One list of tasks (shared by "My tasks" and the home page). Links go to the task page, which re-checks access. */
export function TaskRows({
  items,
  locale,
  text,
  label,
  compact = false,
  notes,
}: {
  items: MyTask[];
  locale: string;
  text: TaskRowsText;
  label: string;
  compact?: boolean;
  /** A line of context under a task (the reason a blocked task is blocked), by task id. */
  notes?: Readonly<Record<string, string>>;
}) {
  return (
    <ul className="mw-list" aria-label={label} data-testid="my-task-list">
      {items.map((task) => (
        <li key={task.id} className="mw-row" data-testid="my-task" data-task-id={task.id}>
          <div className="mw-main">
            <Link href={`/tasks/${task.id}`}>
              <span className="muted">{task.code}</span> {task.title}
            </Link>
            <span className="mw-sub muted">{projectTitle(task.project, locale)}</span>
            {notes?.[task.id] ? (
              <span className="mw-note" dir="auto" data-testid="task-note">
                {notes[task.id]}
              </span>
            ) : null}
          </div>
          {compact ? null : (
            <Badge tone={STATUS_TONE[task.status] ?? 'gray'} dot>
              {text.status(task.status)}
            </Badge>
          )}
          {compact ? null : (
            <Badge tone={PRIORITY_TONE[task.priority] ?? 'gray'}>
              {text.priority(task.priority)}
            </Badge>
          )}
          <span className={task.overdue ? 'mw-due late' : 'mw-due muted'}>
            <Icon name="calendar" size={13} /> {task.dueDate ? text.date(task.dueDate) : text.noDue}
            {task.overdue ? ` · ${text.overdue}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}
