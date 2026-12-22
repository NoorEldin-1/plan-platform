import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@plan/ui';
import {
  AddKeyResultForm,
  ObjectiveActions,
  ObjectiveButton,
} from '../../../../components/goals/goal-forms';
import { goalOptions } from '../../../../components/goals/goal-options.server';
import {
  GoalProgress,
  KeyResultRow,
  LinkedProjects,
} from '../../../../components/goals/objective-views';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { NotFoundView } from '../../../../components/not-found-view';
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
  const [{ id }, t, session, f, locale] = await Promise.all([
    params,
    getTranslations('goals'),
    getSession(),
    getFormat(),
    getLocale(),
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
  const [options, others] = o.canManage
    ? await Promise.all([
        goalOptions(locale === 'ar'),
        getGoalsApi()
          .then((api) => api.list())
          .then((r) => r.items)
          .catch(() => []),
      ])
    : [null, []];
  const parent = o.parentObjectiveId
    ? (others.find((x) => x.id === o.parentObjectiveId) ??
      (await getGoalsApi()
        .then((api) => api.get(o.parentObjectiveId!))
        .catch(() => null)))
    : null;
  return (
    <>
      <PageHead
        title={o.title}
        sub={`${o.department?.name ?? t('wholeOrganization')} · ${f.date(o.periodStart)} – ${f.date(o.periodEnd)}`}
        actions={
          o.canManage ? (
            <div className="row wrap gap-sm">
              {options ? (
                <ObjectiveButton
                  key={o.version}
                  objective={o}
                  departments={options.departments}
                  projects={options.projects}
                  parents={others
                    .filter((x) => x.id !== o.id && x.status !== 'closed')
                    .map((x) => ({ id: x.id, label: x.title }))}
                />
              ) : null}
              <ObjectiveActions
                id={o.id}
                version={o.version}
                status={o.status}
                measurable={o.keyResultCount + o.projects.length > 0}
              />
            </div>
          ) : null
        }
      />
      <p>
        <Link href="/goals">{t('back')}</Link> ·{' '}
        <Badge tone="dark">{t(`status.${o.status}`)}</Badge>
        {o.pace ? (
          <>
            {' '}
            <Badge tone={o.pace === 'late' ? 'red' : o.pace === 'behind' ? 'amber' : 'green'}>
              {t(`pace.${o.pace}`)}
            </Badge>
          </>
        ) : null}
      </p>
      {o.description ? <p dir="auto">{o.description}</p> : null}
      {parent ? (
        <p>
          {t('supports')}{' '}
          <Link href={`/goals/${parent.id}`} dir="auto">
            {parent.title}
          </Link>
        </p>
      ) : null}
      <GoalProgress o={o} />
      <h2 className="h3" style={{ marginBlockStart: 20 }}>
        {t('fields.projects')}
      </h2>
      {o.projects.length ? (
        <LinkedProjects projects={o.projects} />
      ) : (
        <p className="muted">{t('noProjects')}</p>
      )}
      <h2 className="h3" style={{ marginBlockStart: 20 }}>
        {t('keyResults')}
      </h2>
      {o.keyResults.length ? (
        <ul className="gl-list" data-testid="key-result-list">
          {o.keyResults.map((k) => (
            <KeyResultRow key={k.id} kr={k} canEdit={o.canManage} />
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
