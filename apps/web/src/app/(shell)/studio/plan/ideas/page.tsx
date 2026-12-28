import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { IdeasBoard } from '../../../../../components/content-plan/ideas-board';
import { PlanTabs } from '../../../../../components/content-plan/plan-tabs';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getContentPlanApi } from '../../../../../lib/api/content-plan.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../projects/load';
import { planClock, planProjects } from '../load-plan';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('contentPlan.tabs');
  return { title: t('ideas') };
}

export default async function IdeasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, session, sp, locale] = await Promise.all([
    getTranslations('contentPlan'),
    getSession(),
    searchParams,
    getLocale(),
  ]);
  const head = (
    <>
      <PageHead title={t('title')} sub={t('sub')} />
      <PlanTabs />
    </>
  );
  if (!hasPermission(session.permissions, 'social.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const wanted = Number(sp.page);
  const page = Number.isInteger(wanted) && wanted >= 1 && wanted <= 10_000 ? wanted : 1;
  const [result, projects, { today }] = await Promise.all([
    load(async () => (await getContentPlanApi()).listIdeas({ page, pageSize: 60 })),
    planProjects(locale),
    planClock(session),
  ]);
  return (
    <>
      {head}
      {result.kind === 'ok' ? (
        <IdeasBoard
          page={result.data}
          projects={projects.map(({ id, name }) => ({ id, name }))}
          today={today}
        />
      ) : result.kind === 'error' ? (
        <LoadFailed />
      ) : (
        <NoAccess />
      )}
    </>
  );
}
