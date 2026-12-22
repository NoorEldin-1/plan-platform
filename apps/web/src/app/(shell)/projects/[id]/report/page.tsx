import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { NotFoundView } from '../../../../../components/not-found-view';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { PrintButton } from '../../../../../components/project-report/print-button';
import '../../../../../components/project-report/project-report.css';
import { loadProjectReport } from '../../../../../components/project-report/project-report.server';
import type { SheetCell } from '../../../../../components/project-report/xlsx';
import { hasPermission } from '../../../../../lib/permissions';
import { getFormat } from '../../../../../lib/server-format';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projectReport');
  return { title: t('title') };
}

/** The full report of one project: every detail the reader may see, to print, save as PDF or download as Excel. */
export default async function ProjectReportPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, f, session, { id }] = await Promise.all([
    getTranslations('projectReport'),
    getFormat(),
    getSession(),
    params,
  ]);
  if (!hasPermission(session.permissions, 'project.read')) return <NoAccess />;
  const result = await load(() => loadProjectReport(id, session));
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <NotFoundView />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const r = result.data;
  const base = `/projects/${encodeURIComponent(id)}`;
  const show = (v: SheetCell) =>
    v === null || v === ''
      ? '–'
      : typeof v === 'number'
        ? f.num(v)
        : typeof v === 'object'
          ? f.dateLong(v.day)
          : v;
  return (
    <article className="pr" data-testid="project-report-page">
      <div className="page-head">
        <div>
          <h1 dir="auto">{r.name}</h1>
          <p className="muted">{t('sub', { date: f.dateLong(new Date()) })}</p>
        </div>
        <div className="row wrap pr-actions">
          <Link className="btn btn-ghost" href={`${base}/overview`}>
            {t('back')}
          </Link>
          <a className="btn" href={`${base}/report/xlsx`} download data-testid="report-excel">
            {t('excel')}
          </a>
          <PrintButton label={t('pdf')} />
        </div>
      </div>
      <dl className="pr-figures">
        {r.figures.map((x) => (
          <div key={x.label}>
            <dt>{x.label}</dt>
            <dd>{x.value}</dd>
          </div>
        ))}
      </dl>
      <dl className="pr-facts">
        {r.facts.map((x) => (
          <div key={x.label}>
            <dt>{x.label}</dt>
            <dd dir="auto">{show(x.value)}</dd>
          </div>
        ))}
      </dl>
      {r.missing.length > 0 ? (
        <p className="muted" data-testid="report-missing">
          {t('missing', { parts: r.missing.join(f.locale === 'ar' ? '، ' : ', ') })}
        </p>
      ) : null}
      {r.sections.map((s) => (
        <section key={s.key} data-testid={`report-${s.key}`}>
          <h2 className="h3">{s.title}</h2>
          {s.rows.length === 0 ? (
            <p className="muted">{t('none')}</p>
          ) : (
            <div className="pr-scroll" role="region" aria-label={s.title} tabIndex={0}>
              <table className="table">
                <thead>
                  <tr>
                    {s.header.map((h) => (
                      <th key={h} scope="col">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((v, c) => (
                        <td key={c} dir="auto">
                          {show(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {s.key === 'tasks' && r.tasksTruncated ? (
            <p className="muted">{t('truncated', { count: f.num(s.rows.length) })}</p>
          ) : null}
        </section>
      ))}
    </article>
  );
}
