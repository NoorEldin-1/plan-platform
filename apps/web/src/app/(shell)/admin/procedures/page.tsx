import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { ProceduresLibrary } from '../../../../components/procedures/procedures-library';
import { getProceduresApi } from '../../../../lib/api/procedures.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('procedures');
  return { title: t('title') };
}

/** Delivery procedure library: built-in and custom templates, with copy and edit for procedure managers. */
export default async function ProceduresPage() {
  const [t, session] = await Promise.all([getTranslations('procedures'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (session.mock || !hasPermission(session.permissions, 'procedure.read'))
    return (
      <div className="hm-pg">
        {head}
        <NoAccess />
      </div>
    );
  const result = await load(async () => (await getProceduresApi()).listTemplates());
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
      <ProceduresLibrary
        templates={result.data}
        canManage={hasPermission(session.permissions, 'procedure.manage')}
      />
    </div>
  );
}
