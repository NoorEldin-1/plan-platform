import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DescribeWorkflow } from '../../../../components/automation/describe-workflow';
import { NewWorkflowForm } from '../../../../components/automation/new-workflow-form';
import { NoAccess, PageHead } from '../../../../components/organization/page-state';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.new');
  return { title: t('title') };
}

/** New workflow (task 4.2): needs `automation.manage` (the API enforces it as well). */
export default async function NewWorkflowPage() {
  const [t, session] = await Promise.all([getTranslations('automation.new'), getSession()]);
  const describe = hasPermission(session.permissions, 'ai.use');
  return (
    <>
      <PageHead title={t('title')} sub={t('sub')} />
      {hasPermission(session.permissions, 'automation.manage') ? (
        <div className="au-create">
          {describe ? <DescribeWorkflow /> : null}
          <section>
            <h2>{t('manual')}</h2>
            <NewWorkflowForm autoFocus={!describe} />
          </section>
        </div>
      ) : (
        <NoAccess />
      )}
    </>
  );
}
