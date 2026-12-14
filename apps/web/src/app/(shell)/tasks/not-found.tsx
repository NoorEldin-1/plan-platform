import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';

/** What an unknown task looks like: the same state the task page renders inside a client navigation. */
export default async function TaskNotFound() {
  const t = await getTranslations('tasks');
  return (
    <EmptyState icon="checkSquare" title={t('notFoundTitle')} description={t('notFoundText')} />
  );
}
