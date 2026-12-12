import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, EmptyState } from '@plan/ui';
import type { Cell, ReportResult } from '../../lib/api/reports';
import { getFormat } from '../../lib/server-format';
import { formatCell, hiddenColumn, refHref, rowTitle } from './reports-logic';

/**
 * The report as a table. Money cells use their row's currency, and the totals are one row per currency: a figure in
 * one currency is never added to another's. On narrow screens the rows stack (each cell carries its column label).
 */
export async function ReportTable({ result, locale }: { result: ReportResult; locale: string }) {
  const [t, f] = await Promise.all([getTranslations('reports'), getFormat()]);
  const ar = locale === 'ar';
  const columns = result.columns.filter((c) => !hiddenColumn(c.key));
  const label = (key: string): string => t(`columns.${key}`);
  const show = (
    key: string,
    kind: Parameters<typeof formatCell>[1],
    cell: Cell,
    cur: string | null,
  ) =>
    key === 'status' && cell !== null
      ? t(`status.${String(cell)}`)
      : formatCell(cell, kind, f.intlLocale, cur);

  if (result.rows.length === 0) {
    return <EmptyState icon="chart" title={t('emptyTitle')} description={t('emptyText')} />;
  }
  const multiCurrency = result.totals.filter((x) => x.currency !== null).length > 1;
  return (
    <div className="ex-table-wrap" data-testid="report-table">
      <table className="table ex-table rp-table">
        <caption className="sr-only">{t('table.caption')}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col">
                {label(c.key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, i) => {
            const currency = typeof row.currency === 'string' ? row.currency : null;
            return (
              <tr key={i} data-testid="report-row">
                {columns.map((c, ci) => {
                  const value =
                    c.key === 'title'
                      ? rowTitle(row, ar)
                      : show(c.key, c.kind, row[c.key] ?? null, currency);
                  const numeric =
                    c.kind === 'integer' ||
                    c.kind === 'money' ||
                    c.kind === 'decimal' ||
                    c.kind === 'ratio';
                  const ref = ci === 0 ? (result.refs[i] ?? null) : null;
                  return ci === 0 ? (
                    <th key={c.key} scope="row" data-label={label(c.key)} data-col={c.key}>
                      {ref ? (
                        <Link
                          href={refHref(ref)}
                          data-testid="drill-link"
                          aria-label={t('table.open', { name: String(value) })}
                        >
                          {value}
                        </Link>
                      ) : (
                        value
                      )}
                    </th>
                  ) : (
                    <td
                      key={c.key}
                      data-label={label(c.key)}
                      data-col={c.key}
                      className={numeric ? 'rp-num' : undefined}
                    >
                      {value}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          {result.totals.map((total, i) => (
            <tr key={i} data-testid={`report-total${total.currency ? `-${total.currency}` : ''}`}>
              {columns.map((c, ci) => {
                if (ci === 0)
                  return (
                    <th key={c.key} scope="row" data-label={t('table.total')}>
                      {total.currency
                        ? t('table.totalCurrency', { currency: total.currency })
                        : t('table.total')}
                    </th>
                  );
                const cell = c.key === 'currency' ? total.currency : (total.values[c.key] ?? null);
                const numeric =
                  c.kind === 'integer' ||
                  c.kind === 'money' ||
                  c.kind === 'decimal' ||
                  c.kind === 'ratio';
                return (
                  <td
                    key={c.key}
                    data-label={label(c.key)}
                    data-col={c.key}
                    className={numeric ? 'rp-num' : undefined}
                  >
                    {cell === null ? '' : formatCell(cell, c.kind, f.intlLocale, total.currency)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tfoot>
      </table>
      {multiCurrency ? (
        <p className="muted ex-note">
          <Badge tone="blue">{t('table.noGrandTotal')}</Badge>
        </p>
      ) : null}
      {result.truncated ? (
        <p className="muted ex-note" data-testid="truncated">
          {t('truncated', { count: f.num(result.rowCount) })}
        </p>
      ) : null}
    </div>
  );
}
