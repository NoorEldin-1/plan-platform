import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { DrilldownList } from '../../../../components/executive/drilldown-list';
import { filterQuery, parseFilters } from '../../../../components/executive/executive-logic';
import '../../../../components/executive/executive.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getExecutiveApi } from '../../../../lib/api/executive.server';
import { isDrilldownMetric } from '../../../../lib/api/executive';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

type Search = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ metric: string }>;
}): Promise<Metadata> {
  const { metric } = await params;
  const t = await getTranslations('executive');
  return { title: isDrilldownMetric(metric) ? t(`drilldown.${metric}.title`) : t('title') };
}

/** The authorized records behind one executive metric (same scope and filters as the dashboard). */
export default async function ExecutiveDrilldownPage({
  params,
  searchParams,
}: {
  params: Promise<{ metric: string }>;
  searchParams: Search;
}) {
  const [{ metric }, sp, session, t, locale] = await Promise.all([
    params,
    searchParams,
    getSession(),
    getTranslations('executive'),
    getLocale(),
  ]);
  if (!isDrilldownMetric(metric)) notFound();
  const filters = parseFilters(sp);
  const back = (
    <Link className="btn btn-sm" href={`/executive${filterQuery(filters)}`}>
      {t('drilldown.back')}
    </Link>
  );
  const head = (
    <PageHead
      title={t(`drilldown.${metric}.title`)}
      sub={t(`drilldown.${metric}.sub`)}
      actions={back}
    />
  );
  if (!hasPermission(session.permissions, 'report.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const result = await load(async () =>
    (await getExecutiveApi()).drilldown(metric, { ...filters, limit: 100 }),
  );
  if (result.kind === 'noAccess' || result.kind === 'notFound') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  return (
    <>
      {head}
      <DrilldownList metric={metric} data={result.data} locale={locale} />
    </>
  );
}
