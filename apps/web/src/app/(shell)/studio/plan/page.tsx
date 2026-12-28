import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { PlanTabs } from '../../../../components/content-plan/plan-tabs';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import {
  PAGE_SIZE,
  parsePlanView,
  parsePostId,
  planQuery,
} from '../../../../components/content-plan/plan-logic';
import { PlanView } from '../../../../components/content-plan/plan-view';
import type { ContentPlanApi, PlanPostPage } from '../../../../lib/api/content-plan';
import { getContentPlanApi } from '../../../../lib/api/content-plan.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';
import { planClock, planPeople, planProjects } from './load-plan';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('contentPlan.tabs');
  return { title: t('plan') };
}

/** A calendar shows the whole month, whatever the size of a page. */
async function wholeMonth(
  api: ContentPlanApi,
  query: Parameters<ContentPlanApi['listPosts']>[0],
): Promise<PlanPostPage> {
  const first = await api.listPosts({ ...query, sort: 'date', page: 1, pageSize: 200 });
  const pages = Math.min(Math.ceil(first.total / 200), 25);
  const rest = await Promise.all(
    Array.from({ length: Math.max(pages - 1, 0) }, (_, i) =>
      api.listPosts({ ...query, sort: 'date', page: i + 2, pageSize: 200 }),
    ),
  );
  const items = new Map([first, ...rest].flatMap((p) => p.items).map((p) => [p.id, p]));
  return { ...first, items: [...items.values()] };
}

export default async function ContentPlanPage({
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
  const { today, timeZone } = await planClock(session);
  const view = parsePlanView(sp, today);
  const postId = parsePostId(sp);
  const result = await load(async () => {
    const api = await getContentPlanApi();
    const query = planQuery(view);
    const [page, late, linked, oneOs, projects, people] = await Promise.all([
      view.view === 'calendar'
        ? wholeMonth(api, query)
        : api.listPosts({ ...query, page: view.page, pageSize: PAGE_SIZE }),
      api.listPosts({ scope: view.scope, late: 'true', pageSize: 1 }),
      postId ? load(() => api.getPost(postId)) : null,
      // The plan works without the link: when it cannot be read, its buttons are simply not there.
      load(() => api.oneOs()),
      planProjects(locale),
      planPeople(),
    ]);
    return {
      page,
      late: late.total,
      linked,
      oneOs: oneOs.kind === 'ok' ? oneOs.data : null,
      projects,
      people,
    };
  });
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'error' ? <LoadFailed /> : <NoAccess />}
      </>
    );
  }
  const { page, late, linked, oneOs, projects, people } = result.data;
  return (
    <>
      {head}
      <PlanView
        view={view}
        page={page}
        lateCount={late}
        linked={linked === null ? null : linked.kind === 'ok' ? linked.data : 'missing'}
        oneOs={oneOs?.connected ? { canSend: oneOs.canSend } : null}
        projects={projects.map(({ id, name }) => ({ id, name }))}
        people={people}
        today={today}
        timeZone={timeZone}
      />
    </>
  );
}
