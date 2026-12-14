'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { dirOf, type Locale } from '../../i18n/config';
import { buildOption, MAX_SERIES, SERIES_VARS, type ChartSpec } from './options';
import { readChartTokens } from './tokens';

export interface ChartTable {
  head: string[];
  rows: string[][];
}

/**
 * An Apache ECharts chart (reference "Chart primitives"): drawn client side with the SVG renderer from the design
 * tokens, mirrored in right-to-left, still when the user prefers reduced motion. It is never the only way to read
 * the data: the figure has a text label, a legend and a "View data as table" disclosure with the same numbers.
 */
export function Chart({
  spec,
  label,
  table,
  height = 220,
  legend = true,
  testId,
}: {
  spec: ChartSpec;
  /** One sentence that says what the chart shows (read by assistive technology). */
  label: string;
  table: ChartTable;
  height?: number;
  legend?: boolean;
  testId?: string;
}) {
  const t = useTranslations('charts');
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const rtl = dirOf(locale) === 'rtl';
  // a stable key: callers build `spec` inline on every render
  const key = JSON.stringify(spec);
  const specRef = useRef(spec);
  specRef.current = spec;
  const fmt = useMemo(
    () => (n: number) =>
      format.number(n, {
        maximumFractionDigits: 1,
        notation: Math.abs(n) >= 10000 ? 'compact' : 'standard',
      }),
    [format],
  );

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let cleanup = (): void => undefined;
    import('./echarts-core')
      .then(({ echarts }) => {
        if (disposed || !host.current) return;
        const chart = echarts.init(host.current, undefined, { renderer: 'svg' });
        const draw = (): void => {
          const reducedMotion =
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          chart.setOption(
            buildOption(specRef.current, {
              tokens: readChartTokens(document.documentElement),
              rtl,
              reducedMotion,
              fmt,
            }),
            true,
          );
        };
        draw();
        const resize =
          typeof ResizeObserver === 'function' ? new ResizeObserver(() => chart.resize()) : null;
        resize?.observe(host.current);
        // the theme switch changes the tokens the colours were read from
        const theme = new MutationObserver(draw);
        theme.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-theme', 'class'],
        });
        cleanup = () => {
          resize?.disconnect();
          theme.disconnect();
          chart.dispose();
        };
      })
      .catch(() => {
        if (!disposed) setFailed(true);
      });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [key, rtl, fmt]);

  const items =
    spec.kind === 'donut'
      ? spec.parts.filter((p) => p.value > 0).map((p) => p.name)
      : spec.series.map((s) => s.name);

  return (
    <figure className="ds-fig" data-testid={testId} data-kind={spec.kind}>
      <div
        ref={host}
        role="img"
        aria-label={label}
        data-testid={testId ? `${testId}-canvas` : undefined}
        style={{ width: '100%', height }}
      />
      {failed ? (
        <p className="hint" role="status">
          {t('unavailable')}
        </p>
      ) : null}
      {legend && items.length > 1 ? (
        <ul className="ds-legend" aria-label={t('legend')}>
          {items.slice(0, MAX_SERIES).map((name, i) => (
            <li key={`${name}-${i}`}>
              <span className="ds-lg-dot" style={{ background: `var(${SERIES_VARS[i]})` }} />
              <span>{name}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <details className="ds-data">
        <summary>{t('viewData')}</summary>
        <table className="table">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              {table.head.map((h, i) => (
                <th key={`${h}-${i}`} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) =>
                  ci === 0 ? (
                    <th key={ci} scope="row">
                      {c}
                    </th>
                  ) : (
                    <td key={ci} className="num">
                      {c}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
