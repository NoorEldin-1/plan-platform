import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState, type BadgeTone } from '@plan/ui';
import { HooksPanel } from '../../../components/automation/hooks-panel';
import {
  WORKFLOW_STATES,
  filterWorkflows,
  parseWorkflowFilters,
  workflowState,
} from '../../../components/automation/list-logic';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import type { Workflow } from '../../../lib/api/automation';
import { getAutomationApi } from '../../../lib/api/automation.server';
import { hasPermission } from '../../../lib/permissions';
import { getFormat } from '../../../lib/server-format';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

const STATE_TONE: Record<string, BadgeTone> = {
  enabled: 'green',
  disabled: 'gray',
  draft: 'amber',
  archived: 'gray',
};

/** Every workflow of the organization (the API pages them; a few pages cover any realistic organization). */
async function allWorkflows(): Promise<Workflow[]> {
  const api = await getAutomationApi();
  const items: Workflow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const page = await api.listWorkflows(cursor ? { cursor } : {});
    items.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return items;
}

/**
 * Automation (task 4.2): the organization's workflows with filters in the URL, the failed-run queue entry and the
 * incoming webhook hooks. Reading needs `automation.read` (or manage); building needs `automation.manage`.
 */
export default async function AutomationPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp, f] = await Promise.all([
    getTranslations('automation'),
    getSession(),
    searchParams,
    getFormat(),
  ]);
  const canRead = hasPermission(session.permissions, ['automation.read', 'automation.manage']);
  const canManage = hasPermission(session.permissions, 'automation.manage');
  const head = (
    <PageHead
      title={t('title')}
      sub={t('sub')}
      actions={
        canRead ? (
          <>
            <Link className="btn" href="/automation/failed" data-testid="failed-queue-link">
              {t('failed.title')}
            </Link>
            {canManage ? (
              <Link className="btn btn-dark" href="/automation/new" data-testid="new-workflow">
                {t('list.new')}
              </Link>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
  if (!canRead)
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const filters = parseWorkflowFilters(sp);
  const [workflows, hooks] = await Promise.all([
    load(allWorkflows),
    load(async () => (await getAutomationApi()).listHooks()),
  ]);
  if (workflows.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (workflows.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  const shown = filterWorkflows(workflows.data, filters);
  return (
    <>
      {head}
      <div className="au-page">
        <Card title={t('list.title')} sub={t('list.sub')}>
          <form className="au-filters" method="get" action="/automation" role="search">
            <label className="au-filter">
              <span className="label">{t('list.search')}</span>
              <input
                className="input"
                type="search"
                name="q"
                defaultValue={filters.q}
                data-testid="workflow-search"
              />
            </label>
            <label className="au-filter">
              <span className="label">{t('list.state')}</span>
              <select
                className="select"
                name="state"
                defaultValue={filters.state}
                data-testid="workflow-state"
              >
                {WORKFLOW_STATES.map((s) => (
                  <option key={s} value={s}>
                    {t(`state.${s}`)}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn">
              {t('list.apply')}
            </button>
          </form>
          {shown.length === 0 ? (
            <EmptyState
              title={t('list.emptyTitle')}
              description={workflows.data.length ? t('list.noMatch') : t('list.emptyText')}
            />
          ) : (
            <div className="table-wrap">
              <table className="table" data-testid="workflow-table">
                <thead>
                  <tr>
                    <th scope="col">{t('list.name')}</th>
                    <th scope="col">{t('list.trigger')}</th>
                    <th scope="col">{t('list.version')}</th>
                    <th scope="col">{t('list.state')}</th>
                    <th scope="col">{t('list.updated')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((w) => {
                    const state = workflowState(w);
                    return (
                      <tr key={w.id} data-testid="workflow-row">
                        <td>
                          <Link href={`/automation/${w.id}`}>{w.name}</Link>
                        </td>
                        <td>
                          {w.triggerType ? (
                            <span className="tag">{t(`trigger.types.${w.triggerType}`)}</span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td className="mono">
                          {w.latestVersion ? `v${f.num(w.latestVersion)}` : '—'}
                        </td>
                        <td>
                          <Badge tone={STATE_TONE[state] ?? 'gray'}>{t(`state.${state}`)}</Badge>
                        </td>
                        <td>{f.dateLong(w.updatedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <HooksPanel hooks={hooks.kind === 'ok' ? hooks.data.items : []} canManage={canManage} />
      </div>
    </>
  );
}
