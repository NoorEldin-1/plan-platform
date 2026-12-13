import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { PublishingNav } from '../../../../components/studio/publishing-nav';
import { StudioCalendarView } from '../../../../components/studio/studio-calendar-view';
import { OrgApiError } from '../../../../lib/api/org';
import { postTitles } from '../../../../lib/api/publishing';
import { getPublishingApi } from '../../../../lib/api/publishing.server';
import { getStudioApi } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import {
  CALENDAR_STATUSES,
  gridDays,
  parseDay,
  queryWindow,
  type CalendarStatus,
  type CalendarView,
} from '../../../../lib/studio-calendar';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioPublishing.calendar');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CalendarPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioPublishing.calendar'),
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
  const today = new Date().toISOString().slice(0, 10);
  const view: CalendarView = one(sp.view) === 'month' ? 'month' : 'week';
  const anchor = parseDay(one(sp.date)) ?? today;
  const brandId = UUID.test(one(sp.brand)) ? one(sp.brand).toLowerCase() : '';
  const st = one(sp.status);
  const status: CalendarStatus = (CALENDAR_STATUSES as readonly string[]).includes(st)
    ? (st as CalendarStatus)
    : 'active';
  const days = gridDays(view, anchor);
  const window = queryWindow(days);
  try {
    const [api, studio] = await Promise.all([getPublishingApi(), getStudioApi()]);
    const [schedules, posts, accounts, brands] = await Promise.all([
      api.listSchedules({
        ...window,
        ...(status === 'all' ? {} : { status }),
        ...(brandId ? { brandId } : {}),
      }),
      api.listPosts({ status: 'approved', pageSize: 100, ...(brandId ? { brandId } : {}) }),
      api.listAccounts(),
      // Brand names and zones are a convenience: a viewer without brand access still sees the calendar.
      studio.listBrands({ status: 'active' }).catch(() => ({ items: [] })),
    ]);
    const titles = await postTitles(
      api,
      schedules.items.map((x) => x.postId),
    );
    return (
      <>
        {head}
        <PublishingNav />
        <StudioCalendarView
          view={view}
          anchor={anchor}
          today={today}
          days={days}
          schedules={schedules.items}
          posts={titles}
          approvedPosts={posts.items.filter((p) => p.approvedVersionId)}
          accounts={Object.fromEntries(accounts.items.map((a) => [a.id, a.displayName]))}
          brands={brands.items.map((b) => ({ id: b.id, name: b.name, timezone: b.timezone }))}
          brandId={brandId}
          status={status}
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
