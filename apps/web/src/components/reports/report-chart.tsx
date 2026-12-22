import { getTranslations } from 'next-intl/server';
import type { ReportResult, ReportType } from '../../lib/api/reports';
import { getFormat } from '../../lib/server-format';
import { CHARTS, chartRows, formatCell } from './reports-logic';

/**
 * The report at a glance: columns for periods, bars for projects and people. The table below holds the same numbers,
 * so the picture is hidden from assistive technology except for its caption.
 */
export async function ReportChart({ result }: { result: ReportResult }) {
  const [t, f] = await Promise.all([getTranslations('reports'), getFormat()]);
  const spec = CHARTS[result.type as ReportType];
  const rows = chartRows(result, f.locale === 'ar');
  if (!spec || rows.length < 2) return null;
  const max = Math.max(...rows.flatMap((r) => r.values));
  const show = (v: number) => formatCell(String(v), spec.kind, f.intlLocale, null);
  const label = (r: { label: string }) => (spec.time ? f.date(r.label) : r.label);
  const names = spec.series.map((s) => t(`columns.${s}`));
  const tip = (r: (typeof rows)[number]) =>
    `${label(r)}: ${r.values.map((v, i) => `${names[i]} ${show(v)}`).join(', ')}`;
  const every = Math.ceil(rows.length / 8);
  return (
    <figure className="rc" data-testid="report-chart">
      <figcaption>
        {names.length > 1 ? (
          <span className="rc-legend">
            {names.map((n, i) => (
              <span key={n}>
                <i data-series={i} aria-hidden="true" />
                {n}
              </span>
            ))}
          </span>
        ) : (
          names[0]
        )}
      </figcaption>
      {spec.time ? (
        <div className="rc-cols" aria-hidden="true">
          <span className="rc-max">{show(max)}</span>
          {rows.map((r, i) => (
            <div key={r.label} className="rc-col" title={tip(r)}>
              <div className="rc-stack">
                {r.values.map((v, s) => (
                  <b key={s} data-series={s} style={{ blockSize: `${(v / max) * 100}%` }} />
                ))}
              </div>
              <span>{i % every === 0 ? label(r) : ''}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="rc-bars" aria-hidden="true">
          {rows.map((r) => (
            <div key={r.label} className="rc-row" title={tip(r)}>
              <span dir="auto">{r.label}</span>
              <div>
                {r.values.map((v, s) => (
                  <div key={s} className="rc-line">
                    <b data-series={s} style={{ inlineSize: `${(v / max) * 85}%` }} />
                    <span>{show(v)}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}

/** The report's totals as figures; money keeps one group per currency. */
export async function ReportTotals({ result }: { result: ReportResult }) {
  const [t, f] = await Promise.all([getTranslations('reports'), getFormat()]);
  const tiles = result.totals.flatMap((total) =>
    Object.entries(total.values)
      .filter(([, v]) => v !== null)
      .map(([key, v]) => ({
        key: `${key}-${total.currency ?? ''}`,
        name: t.has(`totals.${key}`) ? t(`totals.${key}`) : t(`columns.${key}`),
        value: formatCell(
          v,
          result.columns.find((c) => c.key === key && c.kind !== 'text')?.kind ?? 'integer',
          f.intlLocale,
          total.currency,
        ),
      })),
  );
  if (result.rows.length === 0 || tiles.length === 0 || tiles.length > 12) return null;
  return (
    <dl className="rc-tiles" data-testid="report-tiles">
      {tiles.map((x) => (
        <div key={x.key}>
          <dt>{x.name}</dt>
          <dd>{x.value}</dd>
        </div>
      ))}
    </dl>
  );
}
