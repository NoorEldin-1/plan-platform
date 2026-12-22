import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { GRANULARITIES, REPORT_TYPES, type ReportFilters } from '../../lib/api/reports';
import { getFormat } from '../../lib/server-format';
import { DatePicker, Select } from '../controls';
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
    <>
      <nav aria-label={t('types.label')}>
        <ul className="rp-types">
          {REPORT_TYPES.map((r) => (
            <li key={r}>
              <Link
                href={`/reports${filterQuery(filters, { type: r })}`}
                {...(filters.type === r ? { 'aria-current': 'page' as const } : {})}
              >
                <b>{t(`types.${r}`)}</b>
                <span>{t(`typeShort.${r}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="ex-filters" data-testid="filters">
        <form method="get" className="ex-form" aria-label={t('filters.label')}>
          <input type="hidden" name="type" value={filters.type} />
          <div className="field ex-field">
            <label className="label" htmlFor="rp-from">
              {t('filters.from')}
            </label>
            <DatePicker id="rp-from" name="from" defaultValue={filters.from ?? period.from} />
          </div>
          <div className="field ex-field">
            <label className="label" htmlFor="rp-to">
              {t('filters.to')}
            </label>
            <DatePicker id="rp-to" name="to" defaultValue={filters.to ?? period.to} />
          </div>
          <div className="field ex-field">
            <label className="label" htmlFor="rp-granularity">
              {t('filters.granularity')}
            </label>
            <Select
              id="rp-granularity"
              name="granularity"
              defaultValue={filters.granularity ?? ''}
              emptyOption={t('filters.all')}
              options={GRANULARITIES.map((g) => ({ value: g, label: t(`granularity.${g}`) }))}
            />
          </div>
          {projects.length ? (
            <div className="field ex-field">
              <label className="label" htmlFor="rp-project">
                {t('filters.project')}
              </label>
              <Select
                id="rp-project"
                name="projectId"
                defaultValue={filters.projectId ?? ''}
                emptyOption={t('filters.all')}
                options={projects.map((p) => ({ value: p.id, label: p.label }))}
              />
            </div>
          ) : null}
          {filters.type === 'campaigns_overview' && brands.length ? (
            <div className="field ex-field">
              <label className="label" htmlFor="rp-brand">
                {t('filters.brand')}
              </label>
              <Select
                id="rp-brand"
                name="brandId"
                defaultValue={filters.brandId ?? ''}
                emptyOption={t('filters.all')}
                options={brands.map((b) => ({ value: b.id, label: b.label }))}
              />
            </div>
          ) : null}
          {filters.type === 'budget_variance' || filters.type === 'campaigns_overview' ? (
            <div className="field ex-field">
              <label className="label" htmlFor="rp-currency">
                {t('filters.currency')}
              </label>
              <input
                id="rp-currency"
                className="input"
                type="text"
                name="currency"
                maxLength={3}
                defaultValue={filters.currency ?? ''}
                placeholder="USD"
                pattern="[A-Za-z]{3}"
                autoCapitalize="characters"
              />
            </div>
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
    </>
  );
}
