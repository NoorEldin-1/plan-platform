import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { StudioQueueView, type QueueFilter } from '../../../../components/studio/studio-queue-view';
import { OrgApiError } from '../../../../lib/api/org';
import { JOB_STATUSES, type JobStatus } from '../../../../lib/api/publishing';
import { postTitles } from '../../../../lib/api/publishing';
import { getPublishingApi } from '../../../../lib/api/publishing.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { isUuid } from '../../../../lib/auth/api';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioPublishing.queue');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const LIMIT = 25;

export default async function QueuePage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioPublishing.queue'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'social.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const raw = one(sp.status);
  const filter: QueueFilter =
    raw === 'attention' || (JOB_STATUSES as readonly string[]).includes(raw)
      ? (raw as QueueFilter)
      : 'all';
  // `?job=<id>` comes from the publishing failure alert: that job is fetched on its own (it may not be on this page)
  const jobParam = one(sp.job);
  const focusId = isUuid(jobParam) ? jobParam : null;
  const offset = Math.min(100_000, Math.max(0, Number.parseInt(one(sp.offset), 10) || 0));
  try {
    const api = await getPublishingApi();
    const [jobs, accounts, focused] = await Promise.all([
      api.listJobs({
        limit: LIMIT,
        offset,
        ...(filter === 'attention' ? { attention: true } : {}),
        ...(filter !== 'all' && filter !== 'attention' ? { status: filter as JobStatus } : {}),
      }),
      api.listAccounts(),
      // an unknown or foreign job id just shows the queue without a highlighted row
      focusId ? api.getJob(focusId).catch(() => null) : Promise.resolve(null),
    ]);
    const focus = focused ? (({ events: _events, ...job }) => job)(focused) : null;
    const titles = await postTitles(
      api,
      [...jobs.items, ...(focus ? [focus] : [])].map((j) => j.postId),
    );
    return (
      <>
        {head}
        <StudioQueueView
          jobs={jobs.items}
          total={jobs.total}
          offset={offset}
          limit={LIMIT}
          filter={filter}
          focus={focus}
          posts={titles}
          accounts={Object.fromEntries(accounts.items.map((a) => [a.id, a.displayName]))}
        />
      </>
    );
  } catch (e) {
    return (
      <>
        {head}
        {e instanceof OrgApiError && e.status === 403 ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
}
