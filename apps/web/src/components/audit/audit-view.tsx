import { getTranslations } from 'next-intl/server';
import { Badge, Button, Card, EmptyState, Icon, type BadgeTone } from '@plan/ui';
import type { AuditEntry } from '../../lib/api/my-work';
import { friendlyClientName } from '../../lib/mcp-client-name';
import { getFormat } from '../../lib/server-format';
import { TransitionLink } from '../../lib/view-transitions';
import { DatePicker } from '../controls';

export interface AuditFilterValues {
  operation: string;
  resourceType: string;
  from: string;
  to: string;
}

const OUTCOME_TONE: Record<string, BadgeTone> = {
  success: 'green',
  failure: 'red',
  denied: 'amber',
};

export function auditHref(base: string, f: AuditFilterValues, cursor?: string): string {
  const sp = new URLSearchParams();
  if (f.operation) sp.set('operation', f.operation);
  if (f.resourceType) sp.set('resourceType', f.resourceType);
  if (f.from) sp.set('from', f.from);
  if (f.to) sp.set('to', f.to);
  if (cursor) sp.set('cursor', cursor);
  return sp.size ? `${base}?${sp}` : base;
}

/** Filterable, paged audit log. Plain GET form + links: filters live in the URL, no client state. */
export async function AuditView({
  items,
  nextCursor,
  filters,
  hasCursor,
  canExport,
  exportMax,
}: {
  items: AuditEntry[];
  nextCursor: string | null;
  filters: AuditFilterValues;
  hasCursor: boolean;
  canExport: boolean;
  exportMax: number;
}) {
  const [t, f] = await Promise.all([getTranslations('auditLog'), getFormat()]);
  const filtered = Boolean(filters.operation || filters.resourceType || filters.from || filters.to);
  return (
    <>
      <form
        method="get"
        className="au-filters"
        aria-label={t('filters.label')}
        data-testid="audit-filters"
      >
        <label>
          {t('filters.operation')}
          <input
            className="input"
            name="operation"
            defaultValue={filters.operation}
            placeholder={t('filters.operationHint')}
            maxLength={100}
          />
        </label>
        <label>
          {t('filters.resourceType')}
          <input
            className="input"
            name="resourceType"
            defaultValue={filters.resourceType}
            maxLength={100}
          />
        </label>
        <label>
          {t('filters.from')}
          <DatePicker name="from" defaultValue={filters.from} />
        </label>
        <label>
          {t('filters.to')}
          <DatePicker name="to" defaultValue={filters.to} />
        </label>
        <Button type="submit" variant="dark" size="sm" data-testid="audit-apply">
          {t('filters.apply')}
        </Button>
        {filtered ? (
          <TransitionLink className="btn btn-sm" href="/admin/audit" data-testid="audit-reset">
            {t('filters.reset')}
          </TransitionLink>
        ) : null}
        {canExport ? (
          <a
            className="btn btn-sm"
            href={auditHref('/admin/audit/export', filters)}
            download
            data-testid="audit-export"
            aria-describedby="audit-export-hint"
          >
            <Icon name="download" size={14} /> {t('export')}
          </a>
        ) : null}
      </form>
      {canExport ? (
        <p id="audit-export-hint" className="hint">
          {t('exportHint', { max: f.num(exportMax) })}
        </p>
      ) : null}
      <span className="muted" role="status">
        {t('count', { count: items.length })}
      </span>

      {items.length === 0 ? (
        <Card>
          <EmptyState
            icon="shield"
            title={filtered ? t('emptyFilteredTitle') : t('emptyTitle')}
            description={filtered ? t('emptyFilteredText') : t('emptyText')}
          />
        </Card>
      ) : (
        <Card>
          <div className="table-wrap" role="region" aria-label={t('tableLabel')} tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('cols.time')}</th>
                  <th scope="col">{t('cols.operation')}</th>
                  <th scope="col">{t('cols.outcome')}</th>
                  <th scope="col">{t('cols.actor')}</th>
                  <th scope="col">{t('cols.resource')}</th>
                  <th scope="col">{t('cols.details')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id} data-testid="audit-row" data-operation={e.operation}>
                    <td className="num">
                      {f.date(e.createdAt, {
                        dateStyle: 'medium',
                        timeStyle: 'medium',
                        timeZone: 'UTC',
                      })}
                    </td>
                    <td className="au-op">{e.operation}</td>
                    <td>
                      <Badge tone={OUTCOME_TONE[e.outcome] ?? 'gray'} dot>
                        {t(`outcome.${e.outcome}`)}
                      </Badge>
                    </td>
                    <td className="au-op" title={e.actorUserId ?? undefined}>
                      {e.actorUserId ? (e.actorName ?? e.actorUserId.slice(0, 8)) : t('system')}
                      {e.channel === 'mcp' || e.channel === 'assistant' ? (
                        <>
                          {' '}
                          <Badge tone="gray" data-testid="audit-channel">
                            {e.channel === 'assistant'
                              ? t('channel.assistant')
                              : friendlyClientName(e.clientName)
                                ? t('channel.mcpClient', {
                                    client: friendlyClientName(e.clientName)!,
                                  })
                                : t('channel.mcp')}
                          </Badge>
                        </>
                      ) : null}
                    </td>
                    <td className="au-op">
                      {e.resourceType}
                      {e.resourceId ? ` · ${e.resourceId.slice(0, 8)}` : ''}
                    </td>
                    <td className="au-sum">
                      {isEmpty(e.summary) ? (
                        <span className="muted">{t('noDetails')}</span>
                      ) : (
                        <details>
                          <summary>{t('details')}</summary>
                          <pre dir="ltr">{JSON.stringify(e.summary, null, 2)}</pre>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <div className="au-pager">
        {hasCursor ? (
          <TransitionLink className="btn btn-sm" href={auditHref('/admin/audit', filters)}>
            {t('first')}
          </TransitionLink>
        ) : null}
        {nextCursor ? (
          <TransitionLink
            className="btn btn-sm"
            href={auditHref('/admin/audit', filters, nextCursor)}
            data-testid="audit-next"
          >
            {t('next')}
          </TransitionLink>
        ) : null}
      </div>
    </>
  );
}

function isEmpty(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === 'object' && Object.keys(v).length === 0);
}
