import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { StudioDashboard, type Section } from '../../../../components/studio/studio-dashboard';
import { NoAccess, PageHead } from '../../../../components/organization/page-state';
import { OrgApiError } from '../../../../lib/api/org';
import { getStudioApi } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioHub.dashboard');
  return { title: t('title') };
}

/** One failing source never blanks the page: each section carries its own outcome. */
async function section<T>(fn: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    return {
      ok: false,
      reason: e instanceof OrgApiError && e.status === 403 ? 'forbidden' : 'failed',
    };
  }
}

export default async function StudioDashboardPage() {
  const [t, session] = await Promise.all([getTranslations('studioHub.dashboard'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'studio.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const apiP = getStudioApi();
  apiP.catch(() => undefined);
  const [brands, campaigns, posts, scheduled, attention] = await Promise.all([
    section(async () => (await apiP).listBrands({ status: 'active', limit: 100 })),
    section(async () => (await apiP).listCampaigns({ status: 'all', limit: 100 })),
    section(async () => (await apiP).listPosts()),
    section(async () =>
      (await apiP).listJobs({
        status: 'scheduled',
        order: 'run_at',
        runFrom: new Date().toISOString(),
        limit: 200,
      }),
    ),
    section(async () => (await apiP).listJobs({ attention: true, limit: 5 })),
  ]);
  return (
    <>
      {head}
      <StudioDashboard
        brands={brands}
        campaigns={campaigns}
        posts={posts}
        scheduled={scheduled}
        attention={attention}
        nowIso={new Date().toISOString()}
      />
    </>
  );
}
