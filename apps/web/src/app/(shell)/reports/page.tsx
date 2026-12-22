import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Card } from '@plan/ui';
import '../../../components/executive/executive.css';
import { ExportsPanel } from '../../../components/reports/exports-panel';
import { ProjectReportPicker } from '../../../components/reports/project-report-picker';
import { ReportChart, ReportTotals } from '../../../components/reports/report-chart';
import { ReportTable } from '../../../components/reports/report-table';
import { ReportsFilterBar } from '../../../components/reports/reports-filter-bar';
import { parseReportFilters } from '../../../components/reports/reports-logic';
import '../../../components/reports/reports.css';
import { SchedulesPanel } from '../../../components/reports/schedules-panel';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import { getOrgApi } from '../../../lib/api/org.server';
import { getProjectsApi } from '../../../lib/api/projects.server';
import { getStudioApi } from '../../../lib/api/studio.server';
import { getReportsApi } from '../../../lib/api/reports.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reports');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * Reports (task 3.12). Every figure comes from `GET /reports/run`, which only counts records the caller may report
 * on; the filters live in the URL. Exports and scheduled reports need `report.export` (the API enforces it).
 */
export default async function ReportsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp, locale] = await Promise.all([
    getTranslations('reports'),
    getSession(),
    searchParams,
    getLocale(),
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'report.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const filters = parseReportFilters(sp);
  const canExport = hasPermission(session.permissions, 'report.export');
  const [result, projects, exports, schedules, members, brands] = await Promise.all([
    load(async () => (await getReportsApi()).run(filters)),
    load(async () => (await getProjectsApi()).listProjects({ limit: 100, status: 'all' })),
    canExport ? load(async () => (await getReportsApi()).listExports()) : Promise.resolve(null),
    canExport ? load(async () => (await getReportsApi()).listSchedules()) : Promise.resolve(null),
    canExport
      ? load(async () => (await getOrgApi()).listMembers({ limit: 100 }))
      : Promise.resolve(null),
    filters.type === 'campaigns_overview'
      ? load(async () => (await getStudioApi()).listBrands({}))
      : Promise.resolve(null),
  ]);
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
  const ar = locale === 'ar';
  const brandOptions =
    brands?.kind === 'ok' ? brands.data.items.map((b) => ({ id: b.id, label: b.name })) : [];
  // "Today" is the organization's local day, not the server's or the browser's.
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: result.data.timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const projectOptions =
    projects.kind === 'ok'
      ? projects.data.items.map((p) => ({
          id: p.id,
          label: `${p.code} · ${ar && p.titleAr ? p.titleAr : p.title}`,
        }))
      : [];
  return (
    <>
      {head}
      {projectOptions.length ? (
        <Card className="mb" title={t('project.title')} sub={t('project.sub')}>
          <ProjectReportPicker projects={projectOptions} initial={filters.projectId} />
        </Card>
      ) : null}
      <ReportsFilterBar
        filters={filters}
        today={today}
        projects={projectOptions}
        brands={brandOptions}
        generatedAt={result.data.generatedAt}
        timeZone={result.data.timeZone}
        period={result.data.period}
      />
      <div className="ex-page">
        <Card title={t(`types.${result.data.type}`)} sub={t(`typeHelp.${result.data.type}`)}>
          <ReportTotals result={result.data} />
          <ReportChart result={result.data} />
          <ReportTable result={result.data} locale={locale} />
        </Card>
        {canExport ? (
          <div className="rp-side">
            <ExportsPanel
              filters={{ ...filters, from: result.data.period.from, to: result.data.period.to }}
              initial={exports?.kind === 'ok' ? exports.data.items : []}
            />
            <SchedulesPanel
              schedules={schedules?.kind === 'ok' ? schedules.data.items : []}
              members={
                members?.kind === 'ok'
                  ? members.data.items.map((m) => ({ id: m.id, label: m.displayName || m.email }))
                  : []
              }
              type={filters.type}
              brands={brandOptions}
              defaultBrandId={filters.brandId}
            />
          </div>
        ) : null}
      </div>
    </>
  );
}
