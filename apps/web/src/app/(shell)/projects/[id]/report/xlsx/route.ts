import { getLocale, getTranslations } from 'next-intl/server';
import { loadProjectReport } from '../../../../../../components/project-report/project-report.server';
import { workbook } from '../../../../../../components/project-report/xlsx';
import { OrgApiError } from '../../../../../../lib/api/org';
import { hasPermission } from '../../../../../../lib/permissions';
import { getSession } from '../../../../../../lib/session';

/** The full project report as an Excel workbook. Read with the caller's own session, like the page. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const [session, { id }, t, locale] = await Promise.all([
    getSession(),
    params,
    getTranslations('projectReport'),
    getLocale(),
  ]);
  if (!hasPermission(session.permissions, 'project.read'))
    return new Response(null, { status: 403 });
  let report;
  try {
    report = await loadProjectReport(id, session);
  } catch (e) {
    if (e instanceof OrgApiError) return new Response(null, { status: e.status });
    throw e;
  }
  const notes = [
    ...(report.missing.length ? [t('missing', { parts: report.missing.join(', ') })] : []),
    ...(report.tasksTruncated ? [t('partialTasks')] : []),
  ];
  const file = workbook(
    [
      {
        name: t('summary'),
        header: [report.name, ''],
        rows: [
          ...report.facts.map((x) => [x.label, x.value]),
          ...report.figures.map((x) => [x.label, x.value]),
          ...notes.map((n) => [n, null]),
        ],
      },
      ...report.sections.map((s) => ({ name: s.title, header: s.header, rows: s.rows })),
    ],
    locale === 'ar',
  );
  const name = `${report.project.code}-report-${new Date().toISOString().slice(0, 10)}.xlsx`;
  return new Response(new Uint8Array(file), {
    headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
