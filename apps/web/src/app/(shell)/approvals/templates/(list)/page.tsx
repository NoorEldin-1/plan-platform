import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { TemplatesView } from '../../../../../components/approvals/templates-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../../lib/api/approvals.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('templates.title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function TemplatesPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    searchParams,
  ]);
  const canManage = hasPermission(session.permissions, 'approval.manage_templates');
  const includeArchived = (Array.isArray(sp.archived) ? sp.archived[0] : sp.archived) === 'true';
  const head = (
    <PageHead
      title={t('templates.title')}
      sub={t('templates.sub')}
      actions={
        canManage ? (
          <Link href="/approvals/templates/new" className="btn btn-dark" data-testid="new-template">
            {t('templates.new')}
          </Link>
        ) : null
      }
    />
  );
  const result = await load(async () =>
    (await getApprovalsApi()).listTemplates({
      limit: 100,
      ...(includeArchived ? { includeArchived: true } : {}),
    }),
  );
  if (result.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  return (
    <>
      {head}
      <TemplatesView
        templates={result.data.items}
        canManage={canManage}
        includeArchived={includeArchived}
      />
    </>
  );
}
