import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { WorkflowBuilder } from '../../../../../components/automation/builder';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getAutomationApi } from '../../../../../lib/api/automation.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.builder');
  return { title: t('title') };
}

/** The workflow builder (task 4.2). */
export default async function WorkflowPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t, session] = await Promise.all([
    params,
    getTranslations('automation'),
    getSession(),
  ]);
  const crumbs = (
    <nav className="crumbs" aria-label={t('breadcrumb')}>
      <Link href="/automation">{t('title')}</Link>
    </nav>
  );
  if (!hasPermission(session.permissions, ['automation.read', 'automation.manage']))
    return (
      <>
        {crumbs}
        <PageHead title={t('builder.title')} sub="" />
        <NoAccess />
      </>
    );
  const [workflow, actions, hooks] = await Promise.all([
    load(async () => (await getAutomationApi()).getWorkflow(id)),
    load(async () => (await getAutomationApi()).actions()),
    load(async () => (await getAutomationApi()).listHooks()),
  ]);
  if (workflow.kind === 'notFound') notFound();
  if (workflow.kind === 'noAccess')
    return (
      <>
        {crumbs}
        <PageHead title={t('builder.title')} sub="" />
        <NoAccess />
      </>
    );
  if (workflow.kind !== 'ok' || actions.kind !== 'ok')
    return (
      <>
        {crumbs}
        <PageHead title={t('builder.title')} sub="" />
        <LoadFailed />
      </>
    );
  const w = workflow.data;
  return (
    <>
      {crumbs}
      <PageHead title={w.name} sub={w.description ?? t('builder.sub')} />
      <WorkflowBuilder
        workflow={w}
        catalogue={actions.data.items}
        hooks={hooks.kind === 'ok' ? hooks.data.items : []}
        canManage={hasPermission(session.permissions, 'automation.manage')}
      />
    </>
  );
}
