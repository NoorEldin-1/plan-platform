'use client';

import { useTranslations } from 'next-intl';
import { Icon, type IconName } from '@plan/ui';
import { NewTaskButton } from '../tasks/new-task-modal';

/**
 * Empty state of a task view. A project with no tasks at all invites the first one (with the create button when
 * the caller may create); a filter that hides every task says so instead.
 */
export function TasksEmpty({
  projectId,
  totalCount,
  canCreate,
  icon,
  testId,
}: {
  projectId: string;
  totalCount: number;
  canCreate: boolean;
  icon: IconName;
  testId: string;
}) {
  const t = useTranslations('projectViews');
  if (totalCount > 0) {
    return (
      <div className="card pv-empty" data-testid={testId}>
        <Icon name={icon} size={22} />
        <p>{t('empty.text')}</p>
      </div>
    );
  }
  return (
    <div className="card pv-empty" data-testid={testId} data-empty="no-tasks">
      <Icon name={icon} size={22} />
      <b>{t('empty.noTasksTitle')}</b>
      <p>{t('empty.noTasksText')}</p>
      {canCreate ? <NewTaskButton projectId={projectId} /> : null}
    </div>
  );
}
