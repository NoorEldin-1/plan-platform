import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Progress } from '@plan/ui';
import { AddKeyResultForm, ObjectiveActions } from '../../../../components/goals/goal-forms';
import { KeyResultRow } from '../../../../components/goals/objective-views';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { NotFoundView } from '../../../../components/not-found-view';
import { percent } from '../../../../lib/api/goals';
import { getGoalsApi } from '../../../../lib/api/workspace.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';
import '../../../../components/goals/goals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('goals');
  return { title: t('title') };
}

export default async function ObjectivePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t, session, f] = await Promise.all([
    params,
    getTranslations('goals'),
    getSession(),
    getFormat(),
  ]);
  if (!hasPermission(session.permissions, 'goal.read')) {
    return (
      <>
        <PageHead title={t('title')} sub={t('sub')} />
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => (await getGoalsApi()).get(id));
  if (result.kind === 'notFound') return <NotFoundView />;
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const o = result.data;
  return (
    <>
      <PageHead
        title={o.title}
        sub={`${o.department?.name ?? t('wholeOrganization')} · ${f.date(o.periodStart)} – ${f.date(o.periodEnd)}`}
        actions={
          o.canManage ? (
            <ObjectiveActions
              id={o.id}
              version={o.version}
              status={o.status}
              keyResultCount={o.keyResultCount}
            />
          ) : null
        }
      />
      <p>
        <Link href="/goals">{t('back')}</Link> ·{' '}
        <Badge tone="dark">{t(`status.${o.status}`)}</Badge>
      </p>
      {o.description ? <p dir="auto">{o.description}</p> : null}
      <Progress value={percent(o.progress) / 100} label={t('progressOf', { title: o.title })} />
      <h2 className="h3" style={{ marginBlockStart: 20 }}>
        {t('keyResults')}
      </h2>
      {o.keyResults.length ? (
        <ul className="gl-list" data-testid="key-result-list">
          {o.keyResults.map((k) => (
            <KeyResultRow key={k.id} kr={k} />
          ))}
        </ul>
      ) : (
        <p className="muted">{t('noKeyResults')}</p>
      )}
      {o.children.length ? (
        <>
          <h2 className="h3" style={{ marginBlockStart: 20 }}>
            {t('children')}
          </h2>
          <ul className="gl-list">
            {o.children.map((c) => (
              <li key={c.id}>
                <Link href={`/goals/${c.id}`} dir="auto">
                  {c.title}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {o.canManage ? (
        <section style={{ marginBlockStart: 24 }}>
          <AddKeyResultForm objectiveId={o.id} />
        </section>
      ) : null}
    </>
  );
}
