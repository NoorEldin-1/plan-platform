import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';

export async function ProjectNotFound() {
  const t = await getTranslations('planning');
  return (
    <EmptyState
      icon="folder"
      title={t('notFoundTitle')}
      description={t('notFoundText')}
      action={
        <Link href="/projects" className="btn">
          {t('backToProjects')}
        </Link>
      }
    />
  );
}
