import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { TimePanel } from '../../../../components/time/time-panel';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { getTimeApi } from '../../../../lib/api/time.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('time');
  return { title: t('title') };
}

export default async function MyTimePage() {
  const [t, session] = await Promise.all([getTranslations('time'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'timesheet.log'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const result = await load(async () => {
    const api = await getTimeApi();
    const [current, entries, tasks] = await Promise.all([
      api.current(),
      api.list(),
      (await getMyWorkApi()).myTasks({ view: 'open', limit: 200 }),
    ]);
    return { current: current.entry, entries: entries.items, tasks: tasks.items };
  });
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  return (
    <>
      {head}
      <TimePanel
        current={result.data.current}
        entries={result.data.entries}
        tasks={result.data.tasks.map((x) => ({ id: x.id, label: `${x.code} ${x.title}` }))}
      />
    </>
  );
}
