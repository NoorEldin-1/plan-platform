import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AiWorkspace } from '../../../components/ai/ai-workspace';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import { getAiApi } from '../../../lib/api/ai.server';
import { requireFeatureOr404 } from '../../../lib/feature-guard';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ai');
  return { title: t('title') };
}

/**
 * The AI assistant workspace (task 4.4): pick a capability and its context, ask, review the answer or the proposed
 * change, and approve or reject it. Behind the `ai` feature flag (404 when off) and `ai.use`.
 */
export default async function AiPage() {
  await requireFeatureOr404('ai');
  const [t, session] = await Promise.all([getTranslations('ai'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'ai.use')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const canDraft = hasPermission(session.permissions, 'content.create');
  const [projects, brands] = await Promise.all([
    load(async () => (await getAiApi()).projects()),
    canDraft ? load(async () => (await getAiApi()).brands()) : Promise.resolve(null),
  ]);
  if (projects.kind !== 'ok') {
    return (
      <>
        {head}
        {projects.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  return (
    <>
      {head}
      <AiWorkspace
        projects={projects.data}
        brands={brands && brands.kind === 'ok' ? brands.data : []}
        canReport={hasPermission(session.permissions, 'report.read')}
      />
    </>
  );
}
