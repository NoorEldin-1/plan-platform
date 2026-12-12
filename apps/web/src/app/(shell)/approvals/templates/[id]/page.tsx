import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { TemplateEditor, type Option } from '../../../../../components/approvals/template-editor';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../../lib/api/approvals.server';
import { getOrgApi } from '../../../../../lib/api/org.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('templates.builderTitle') };
}

export default async function TemplateBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    params,
  ]);
  const head = <PageHead title={t('templates.builderTitle')} sub={t('templates.builderSub')} />;
  // The builder is a management tool; the API enforces the permission again on every write.
  if (!hasPermission(session.permissions, 'approval.manage_templates')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => {
    const api = await getApprovalsApi();
    const org = await getOrgApi();
    const [template, members, roles] = await Promise.all([
      id === 'new' ? Promise.resolve(null) : api.getTemplate(id),
      org.listMembers({ status: 'active', limit: 100 }).catch(() => ({ items: [] })),
      org.listRoles().catch(() => []),
    ]);
    return { template, members: members.items, roles };
  });
  if (result.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (result.kind === 'notFound') notFound();
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  const members: Option[] = result.data.members.map((m) => ({ value: m.id, label: m.displayName }));
  const roles: Option[] = result.data.roles.map((r) => ({ value: r.key, label: r.name }));
  return (
    <>
      <PageHead
        title={result.data.template ? result.data.template.name : t('templates.newTitle')}
        sub={t('templates.builderSub')}
      />
      <TemplateEditor
        // A new version re-initializes the editor from what the server stored.
        key={`${result.data.template?.id ?? 'new'}:${result.data.template?.latestVersion ?? 0}`}
        template={result.data.template}
        members={members}
        roles={roles}
      />
    </>
  );
}
