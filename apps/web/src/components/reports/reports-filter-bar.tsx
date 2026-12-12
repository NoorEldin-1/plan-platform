import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { GRANULARITIES, REPORT_TYPES, type ReportFilters } from '../../lib/api/reports';
import { getFormat } from '../../lib/server-format';
import { filterQuery, presetRange } from './reports-logic';

/** The filter bar: a plain GET form (works without JavaScript, keeps every filter in the URL). */
export async function ReportsFilterBar({
  filters,
  today,
  projects,
  brands,
  generatedAt,
  timeZone,
  period,
}: {
  filters: ReportFilters;
  today: string;
  projects: { id: string; label: string }[];
  brands: { id: string; label: string }[];
  generatedAt: string;
  timeZone: string;
  period: { from: string; to: string };
}) {
  const [t, f] = await Promise.all([getTranslations('reports'), getFormat()]);
  const presets = [7, 30, 90].map((days) => ({ days, ...presetRange(today, days) }));
  return (
    <div className="ex-filters" data-testid="filters">
      <form method="get" className="ex-form" aria-label={t('filters.label')}>
        <label>
          <span>{t('types.label')}</span>
          <select name="type" defaultValue={filters.type}>
            {REPORT_TYPES.map((r) => (
              <option key={r} value={r}>
                {t(`types.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>{t('filters.from')}</span>
          <input type="date" name="from" defaultValue={filters.from ?? period.from} />
        </label>
        <label>
          <span>{t('filters.to')}</span>
          <input type="date" name="to" defaultValue={filters.to ?? period.to} />
        </label>
        <label>
          <span>{t('filters.granularity')}</span>
          <select name="granularity" defaultValue={filters.granularity ?? ''}>
            <option value="">{t('filters.all')}</option>
            {GRANULARITIES.map((g) => (
              <option key={g} value={g}>
                {t(`granularity.${g}`)}
              </option>
            ))}
          </select>
        </label>
        {projects.length ? (
          <label>
            <span>{t('filters.project')}</span>
            <select name="projectId" defaultValue={filters.projectId ?? ''}>
              <option value="">{t('filters.all')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {filters.type === 'campaigns_overview' && brands.length ? (
          <label>
            <span>{t('filters.brand')}</span>
            <select name="brandId" defaultValue={filters.brandId ?? ''}>
              <option value="">{t('filters.all')}</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {filters.type === 'budget_variance' || filters.type === 'campaigns_overview' ? (
          <label>
            <span>{t('filters.currency')}</span>
            <input
              type="text"
              name="currency"
              maxLength={3}
              defaultValue={filters.currency ?? ''}
              placeholder="USD"
              pattern="[A-Za-z]{3}"
              autoCapitalize="characters"
            />
          </label>
        ) : null}
        <button type="submit" className="btn btn-dark">
          {t('filters.apply')}
        </button>
        <Link href="/reports" className="btn btn-ghost">
          {t('filters.reset')}
        </Link>
      </form>
      <div className="ex-presets" aria-label={t('filters.presets')} role="group">
        {presets.map((p) => (
          <Link
            key={p.days}
            className="btn btn-sm"
            href={`/reports${filterQuery(filters, { from: p.from, to: p.to })}`}
          >
            {t('filters.lastDays', { days: f.num(p.days) })}
          </Link>
        ))}
      </div>
      <p className="muted ex-fresh" data-testid="refreshed">
        {t('refreshed', {
          at: new Intl.DateTimeFormat(f.intlLocale, {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone,
          }).format(new Date(generatedAt)),
          zone: timeZone,
        })}{' '}
        ·{' '}
        {t('period', {
          from: f.date(period.from, { dateStyle: 'medium' }),
          to: f.date(period.to, { dateStyle: 'medium' }),
        })}
      </p>
    </div>
  );
}
