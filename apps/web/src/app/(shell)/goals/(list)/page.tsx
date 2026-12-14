import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CreateObjectiveForm } from '../../../../components/goals/goal-forms';
import { ObjectiveList } from '../../../../components/goals/objective-views';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { EmptyState } from '@plan/ui';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getGoalsApi } from '../../../../lib/api/workspace.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('goals');
  return { title: t('title') };
}

/** Goals / OKRs (task 3.13). The list only holds objectives of departments the caller may read. */
export default async function GoalsPage() {
  const [t, session] = await Promise.all([getTranslations('goals'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'goal.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const [result, departments] = await Promise.all([
    load(async () => (await getGoalsApi()).list()),
    load(async () => (await getOrgApi()).listDepartments({ limit: 100 })),
  ]);
  if (result.kind === 'noAccess' || result.kind === 'notFound') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  const { items, canCreate } = result.data;
  return (
    <>
      {head}
      {items.length ? (
        <ObjectiveList items={items} />
      ) : (
        <EmptyState icon="target" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {canCreate ? (
        <section style={{ marginBlockStart: 24 }}>
          <CreateObjectiveForm
            departments={
              departments.kind === 'ok'
                ? departments.data.items.map((d) => ({ id: d.id, name: d.name }))
                : []
            }
          />
        </section>
      ) : null}
    </>
  );
}
