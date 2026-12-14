import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { LegalHoldsView } from '../../../../components/legal-holds/legal-holds-view';
import { getLegalHoldsApi } from '../../../../lib/api/legal-holds.server';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('legalHolds');
  return { title: t('title') };
}

/** Legal holds: freeze deletion and retention purge of a project's or a user's data. */
export default async function LegalHoldsPage() {
  const [t, session] = await Promise.all([getTranslations('legalHolds'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  // The API requires legal_hold.manage and is the authority; this only avoids a pointless request.
  if (session.mock || !hasPermission(session.permissions, 'legal_hold.manage'))
    return (
      <div className="hm-pg">
        {head}
        <NoAccess />
      </div>
    );
  const result = await load(async () => {
    const [holds, projects, members] = await Promise.all([
      getLegalHoldsApi().then((a) => a.list('all')),
      getProjectsApi()
        .then((a) => a.listProjects({ limit: 100 }))
        .catch(() => ({ items: [] })),
      getOrgApi()
        .then((a) => a.listMembers({ limit: 100 }))
        .catch(() => ({ items: [] })),
    ]);
    return { holds, projects: projects.items, members: members.items };
  });
  if (result.kind !== 'ok')
    return (
      <div className="hm-pg">
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </div>
    );
  return (
    <div className="hm-pg">
      {head}
      <LegalHoldsView
        holds={result.data.holds}
        projects={result.data.projects.map((p) => ({ id: p.id, label: `${p.code} ${p.title}` }))}
        users={result.data.members.map((m) => ({
          id: m.userId,
          label: `${m.displayName} (${m.email})`,
        }))}
      />
    </div>
  );
}
