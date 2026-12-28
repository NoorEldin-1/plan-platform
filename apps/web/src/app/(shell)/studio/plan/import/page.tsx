import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { ImportWizard } from '../../../../../components/content-plan/import/import-wizard';
import { NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { planPeople, planProjects } from '../load-plan';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('contentPlan.importing');
  return { title: t('title') };
}

export default async function ImportPage() {
  const [t, session, locale] = await Promise.all([
    getTranslations('contentPlan.importing'),
    getSession(),
    getLocale(),
  ]);
  const head = (
    <PageHead
      title={t('title')}
      sub={t('sub')}
      actions={
        <Link href="/studio/plan" className="btn btn-ghost">
          {t('cancel')}
        </Link>
      }
    />
  );
  if (!hasPermission(session.permissions, 'social.create_content')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const [projects, people] = await Promise.all([planProjects(locale), planPeople()]);
  return (
    <>
      {head}
      <ImportWizard
        projects={projects.map(({ id, name }) => ({ id, name }))}
        names={projects.map(({ id, names }) => ({ id, names }))}
        people={people}
      />
    </>
  );
}
