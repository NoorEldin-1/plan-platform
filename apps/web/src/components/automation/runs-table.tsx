import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import type { Run } from '../../lib/api/automation';
import { RunStatusBadge, SanitizedErrorText, Stamp } from './common';

/** Trigger of a run as one short text (event type, schedule, webhook, intake-cap marker...). */
export function triggerText(
  t: (key: string) => string,
  run: Pick<Run, 'trigger'>,
  has: (key: string) => boolean,
): string {
  const type = run.trigger.type;
  const label = has(`trigger.types.${type}`) ? t(`trigger.types.${type}`) : type;
  return run.trigger.eventType ? `${label}: ${run.trigger.eventType}` : label;
}

/** Run history rows (server-rendered). Every row links to the run's timeline. */
export async function RunsTable({
  runs,
  workflowNames,
  emptyTitle,
  emptyText,
}: {
  runs: Run[];
  /** When given, a Workflow column is shown (the failed-run queue spans workflows). */
  workflowNames?: Map<string, string>;
  emptyTitle: string;
  emptyText: string;
}) {
  const t = await getTranslations('automation');
  if (runs.length === 0) return <EmptyState title={emptyTitle} description={emptyText} />;
  return (
    <div className="table-wrap">
      <table className="table au-runs" data-testid="runs-table">
        <thead>
          <tr>
            <th scope="col">{t('runs.started')}</th>
            {workflowNames ? <th scope="col">{t('runs.workflow')}</th> : null}
            <th scope="col">{t('runs.status')}</th>
            <th scope="col">{t('runs.trigger')}</th>
            <th scope="col">{t('runs.version')}</th>
            <th scope="col">{t('runs.retries')}</th>
            <th scope="col">{t('runs.error')}</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id} data-testid="run-row" data-run-id={r.id}>
              <td>
                <Link
                  href={`/automation/${r.workflowId}/runs/${r.id}`}
                  aria-label={t('runs.open', { id: r.id.slice(0, 8) })}
                >
                  <Stamp value={r.createdAt} />
                </Link>
              </td>
              {workflowNames ? (
                <td>{workflowNames.get(r.workflowId) ?? r.workflowId.slice(0, 8)}</td>
              ) : null}
              <td>
                <RunStatusBadge status={r.status} />
              </td>
              <td>{triggerText(t, r, (k) => t.has(k))}</td>
              <td className="mono">
                {r.definitionVersion !== null ? `v${r.definitionVersion}` : '—'}
              </td>
              <td className="num" data-testid="run-retries">
                {r.retryCount}
              </td>
              <td>
                <SanitizedErrorText error={r.error} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
