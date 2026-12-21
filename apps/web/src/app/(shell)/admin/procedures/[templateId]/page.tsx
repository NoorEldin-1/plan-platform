import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { NotFoundView } from '../../../../../components/not-found-view';
import { TemplateEditor } from '../../../../../components/procedures/template-editor';
import '../../../../../components/procedures/procedures.css';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('procedures.editor');
  return { title: t('title') };
}

/** Procedure template editor: stages, weights (live total), criteria, outputs, gates; save a draft and publish. */
export default async function ProcedureTemplatePage({
  params,
}: {
  params: Promise<{ templateId: string }>;
}) {
  const [t, session, { templateId }] = await Promise.all([
    getTranslations('procedures'),
    getSession(),
    params,
  ]);
  if (!/^[0-9a-f-]{36}$/i.test(templateId)) return <NotFoundView />;
  if (session.mock || !hasPermission(session.permissions, 'procedure.read'))
    return (
      <div className="hm-pg">
        <PageHead title={t('editor.title')} sub={t('sub')} />
        <NoAccess />
      </div>
    );
  const result = await load(async () => (await getProceduresApi()).getTemplate(templateId));
  if (result.kind === 'notFound') return <NotFoundView />;
  if (result.kind !== 'ok')
    return (
      <div className="hm-pg">
        <PageHead title={t('editor.title')} sub={t('sub')} />
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </div>
    );
  return (
    <div className="hm-pg">
      <TemplateEditor
        template={result.data}
        canManage={hasPermission(session.permissions, 'procedure.manage')}
      />
    </div>
  );
}
