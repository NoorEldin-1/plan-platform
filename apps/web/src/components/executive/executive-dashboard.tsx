import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState, Icon, Progress } from '@plan/ui';
import type {
  Exception,
  ExecutiveDashboard,
  ExecutiveFilters,
  HealthReason,
  ProjectRow,
} from '../../lib/api/executive';
import { getFormat } from '../../lib/server-format';
import { formatMoneyExact } from '../planning/planning-logic';
import {
  filterQuery,
  formatRatio,
  isOver,
  presetRange,
  ratioValue,
  splitMinutes,
} from './executive-logic';
import { DatePicker, Select } from '../controls';

type T = Awaited<ReturnType<typeof getTranslations>>;

const REASON_TONE: Record<HealthReason, 'red' | 'amber'> = {
  overdue_milestones: 'red',
  blocking_risks: 'red',
  budget_threshold: 'amber',
};

/** A metric card: label, big value, facts, a definition (native disclosure) and the drill-down link. */
function Metric({
  id,
  label,
  value,
  tone,
  definition,
  defLabel,
  href,
  hrefLabel,
  children,
}: {
  id: string;
  label: string;
  value: string;
  tone?: 'red';
  definition: string;
  defLabel: string;
  href?: string;
  hrefLabel: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="card ex-metric" aria-labelledby={`ex-m-${id}`} data-testid={`metric-${id}`}>
      <h3 className="ex-label" id={`ex-m-${id}`}>
        {label}
      </h3>
      <div className={tone === 'red' ? 'ex-value ex-red' : 'ex-value'} data-testid={`value-${id}`}>
        {value}
      </div>
      <div className="ex-facts">{children}</div>
      <details className="ex-def">
        <summary>{defLabel}</summary>
        <p className="muted">{definition}</p>
      </details>
      {href ? (
        <Link className="ex-more" href={href} data-testid={`drill-${id}`}>
          {hrefLabel}
          <Icon name="chevRight" size={14} className="flip" />
        </Link>
      ) : null}
    </section>
  );
}

function exceptionText(t: T, e: Exception, f: Awaited<ReturnType<typeof getFormat>>, ar: boolean) {
  const title = ar && e.titleAr ? e.titleAr : e.title;
  switch (e.kind) {
    case 'overdue_milestone':
      return {
        kind: t('exceptions.overdue_milestone'),
        title,
        detail: t('exceptions.lateDetail', {
          project: e.projectCode ?? '',
          days: f.num(e.daysLate ?? 0),
          due: e.dueDate
            ? f.date(e.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })
            : '',
        }),
      };
    case 'blocking_risks':
      return {
        kind: t('exceptions.blocking_risks'),
        title,
        detail: t('exceptions.blockingDetail', { count: f.num(e.count ?? 0) }),
      };
    case 'budget_threshold':
      return {
        kind: t('exceptions.budget_threshold'),
        title,
        detail: t('exceptions.budgetDetail'),
      };
    default:
      return {
        kind: t(`exceptions.${e.kind}`),
        title,
        detail: t('exceptions.approvalDetail', { days: f.num(e.ageDays ?? 0) }),
      };
  }
}

export async function ExecutiveDashboardView({
  data,
  filters,
  locale,
}: {
  data: ExecutiveDashboard;
  filters: ExecutiveFilters;
  locale: string;
}) {
  const [t, f] = await Promise.all([getTranslations('executive'), getFormat()]);
  const ar = locale === 'ar';
  const q = filterQuery(filters);
  const m = data.metrics;
  const drill = (metric: string) => `/executive/${metric}${q}`;
  const pct = (r: string | null) => formatRatio(r, f.intlLocale);
  const money = (v: string, cur: string) => formatMoneyExact(v, cur, f.intlLocale);
  const approvals = m.pendingApprovals;
  const effort = splitMinutes(m.workload.assignedMinutes);
  const lowSample = m.onTimeDelivery.sampleSize > 0 && m.onTimeDelivery.sampleSize < 10;

  return (
    <div className="ex-page">
      <Card
        title={t('exceptions.title')}
        sub={t('exceptions.sub')}
        actions={
          <Badge tone={data.exceptions.length ? 'red' : 'green'}>
            {f.num(data.exceptions.length)}
          </Badge>
        }
        data-testid="exceptions"
      >
        {data.exceptions.length === 0 ? (
          <EmptyState
            icon="check"
            title={t('exceptions.emptyTitle')}
            description={t('exceptions.emptyText')}
          />
        ) : (
          <ul className="ex-exceptions">
            {data.exceptions.map((e, i) => {
              const x = exceptionText(t, e, f, ar);
              return (
                <li key={`${e.kind}-${e.href}-${i}`}>
                  <Link href={e.href} className="ex-exrow">
                    <span className="ex-exmain">
                      <span className="eyebrow">{x.kind}</span>
                      <b>{x.title}</b>
                      <span className="muted">{x.detail}</span>
                    </span>
                    <Icon name="chevRight" size={16} className="flip muted" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="ex-metrics">
        <Metric
          id="active"
          label={t('metrics.active.label')}
          value={f.num(m.activeProjects.count)}
          definition={t('metrics.active.definition')}
          defLabel={t('howCalculated')}
          href={drill('active-projects')}
          hrefLabel={t('viewRecords')}
        >
          <Link href={drill('at-risk-projects')} className="ex-chip" data-testid="drill-at-risk">
            <Badge tone={m.activeProjects.atRisk ? 'red' : 'green'}>
              {t('metrics.active.atRisk', { count: f.num(m.activeProjects.atRisk) })}
            </Badge>
          </Link>
        </Metric>

        <Metric
          id="overdue"
          label={t('metrics.overdue.label')}
          value={f.num(m.overdueTasks.count)}
          tone={m.overdueTasks.count ? 'red' : undefined}
          definition={t('metrics.overdue.definition')}
          defLabel={t('howCalculated')}
          href={drill('overdue-tasks')}
          hrefLabel={t('viewRecords')}
        >
          <span className="muted">{t('metrics.overdue.note')}</span>
        </Metric>

        <Metric
          id="completed"
          label={t('metrics.completed.label')}
          value={f.num(m.completedTasks.count)}
          definition={t('metrics.completed.definition')}
          defLabel={t('howCalculated')}
          href={drill('completed-tasks')}
          hrefLabel={t('viewRecords')}
        >
          <span className="muted">
            {t('period', {
              from: f.date(data.period.from, { dateStyle: 'medium' }),
              to: f.date(data.period.to, { dateStyle: 'medium' }),
            })}
          </span>
        </Metric>

        <Metric
          id="ontime"
          label={t('metrics.ontime.label')}
          value={pct(m.onTimeDelivery.ratio) ?? t('notAvailable')}
          definition={t('metrics.ontime.definition')}
          defLabel={t('howCalculated')}
          href={drill('on-time-milestones')}
          hrefLabel={t('viewRecords')}
        >
          <b className="num">
            {f.num(m.onTimeDelivery.onTime)} / {f.num(m.onTimeDelivery.denominator)}
          </b>
          <span className="muted">
            {t('metrics.ontime.sample', { n: f.num(m.onTimeDelivery.sampleSize) })}
          </span>
          {lowSample ? <Badge tone="amber">{t('metrics.ontime.lowSample')}</Badge> : null}
          {m.onTimeDelivery.ratio !== null ? (
            <Progress
              value={ratioValue(m.onTimeDelivery.ratio)}
              brand
              label={t('metrics.ontime.label')}
            />
          ) : (
            <span className="muted">{t('metrics.ontime.none')}</span>
          )}
        </Metric>

        <Metric
          id="approvals"
          label={t('metrics.approvals.label')}
          value={approvals.available ? f.num(approvals.count ?? 0) : t('notAvailable')}
          definition={t('metrics.approvals.definition')}
          defLabel={t('howCalculated')}
          {...(approvals.available ? { href: drill('pending-approvals') } : {})}
          hrefLabel={t('viewRecords')}
        >
          {approvals.available ? (
            <>
              <span className="muted">
                {approvals.oldestAgeDays === null
                  ? t('metrics.approvals.none')
                  : t('metrics.approvals.oldest', { days: f.num(approvals.oldestAgeDays) })}
              </span>
              {approvals.escalated ? (
                <Badge tone="red">
                  {t('metrics.approvals.escalated', { count: f.num(approvals.escalated) })}
                </Badge>
              ) : null}
              {approvals.overdue ? (
                <Badge tone="amber">
                  {t('metrics.approvals.overdue', { count: f.num(approvals.overdue) })}
                </Badge>
              ) : null}
            </>
          ) : (
            <span className="muted">{t('metrics.approvals.restricted')}</span>
          )}
        </Metric>

        <Metric
          id="workload"
          label={t('metrics.workload.label')}
          value={t('metrics.workload.hours', { h: f.num(effort.h), m: f.num(effort.m) })}
          definition={t('metrics.workload.definition')}
          defLabel={t('howCalculated')}
          hrefLabel={t('viewRecords')}
        >
          <span className="muted">
            {t('metrics.workload.assigned', { count: f.num(m.workload.assignedTasks) })}
          </span>
          {m.workload.unestimatedTasks ? (
            <Badge tone="amber">
              {t('metrics.workload.unestimated', { count: f.num(m.workload.unestimatedTasks) })}
            </Badge>
          ) : null}
          {m.workload.capacity === 'available' && m.workload.availableMinutes !== null ? (
            <span className="muted" data-testid="workload-capacity">
              {t('metrics.workload.capacityAvailable', {
                h: f.num(Math.floor(m.workload.availableMinutes / 60)),
                m: f.num(m.workload.availableMinutes % 60),
                pct: f.num((m.workload.utilizationBp ?? 0) / 100, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                }),
              })}
            </span>
          ) : (
            <span className="muted" data-testid="workload-capacity">
              {t('metrics.workload.capacityUnavailable')}
            </span>
          )}
        </Metric>
      </div>

      <div className="ex-grid2">
        <Card title={t('budget.title')} sub={t('budget.sub')} data-testid="budget">
          {m.budget.totals.length === 0 ? (
            <EmptyState
              icon="dollar"
              title={t('budget.emptyTitle')}
              description={t('budget.emptyText')}
            />
          ) : (
            <ul className="ex-currencies">
              {m.budget.totals.map((c) => (
                <li key={c.currency} data-testid={`budget-${c.currency}`}>
                  <div className="row between">
                    <b>{c.currency}</b>
                    <span className="muted">
                      {t('budget.projects', { count: f.num(c.projects) })}
                    </span>
                  </div>
                  <dl className="ex-dl">
                    <div>
                      <dt>{t('budget.planned')}</dt>
                      <dd className="num">{money(c.planned, c.currency)}</dd>
                    </div>
                    <div>
                      <dt>{t('budget.actual')}</dt>
                      <dd className="num">{money(c.actual, c.currency)}</dd>
                    </div>
                    <div>
                      <dt>{isOver(c.variance) ? t('budget.over') : t('budget.remaining')}</dt>
                      <dd className={isOver(c.variance) ? 'num ex-red' : 'num ex-green'}>
                        {money(c.variance, c.currency)}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          <p className="muted ex-note">{t('budget.noConversion')}</p>
          {m.budget.totals.length ? (
            <Link className="ex-more" href={drill('budget')}>
              {t('viewRecords')}
              <Icon name="chevRight" size={14} className="flip" />
            </Link>
          ) : null}
        </Card>

        <Card title={t('marketing.title')} sub={t('marketing.sub')}>
          <EmptyState
            icon="megaphone"
            title={t('marketing.unavailableTitle')}
            description={t('marketing.unavailableText')}
          />
        </Card>
      </div>

      <Card title={t('projects.title')} sub={t('projects.sub')} data-testid="projects">
        {data.projects.length === 0 ? (
          <EmptyState
            icon="folder"
            title={t('projects.emptyTitle')}
            description={t('projects.emptyText')}
          />
        ) : (
          <>
            <div className="ex-table-wrap">
              <table className="table ex-table">
                <caption className="sr-only">{t('projects.title')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('projects.project')}</th>
                    <th scope="col">{t('projects.health')}</th>
                    <th scope="col">{t('projects.progress')}</th>
                    <th scope="col">{t('projects.signals')}</th>
                    <th scope="col">{t('projects.budget')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.projects.map((p) => (
                    <ProjectLine key={p.id} p={p} t={t} f={f} ar={ar} />
                  ))}
                </tbody>
              </table>
            </div>
            {data.projectsTruncated ? (
              <p className="muted ex-note">{t('projects.truncated')}</p>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

function ProjectLine({
  p,
  t,
  f,
  ar,
}: {
  p: ProjectRow;
  t: T;
  f: Awaited<ReturnType<typeof getFormat>>;
  ar: boolean;
}) {
  const title = ar && p.titleAr ? p.titleAr : p.title;
  const ratio = formatRatio(p.progress.ratio, f.intlLocale);
  return (
    <tr data-testid={`project-${p.code}`}>
      <th scope="row" data-label={t('projects.project')}>
        <Link href={p.href}>{title}</Link>
        <div className="muted">
          {p.code} · {t(`status.${p.status}`)}
        </div>
      </th>
      <td data-label={t('projects.health')}>
        {p.health === null ? (
          <span className="muted">{t('health.na')}</span>
        ) : (
          <Badge tone={p.health === 'at_risk' ? 'red' : 'green'}>{t(`health.${p.health}`)}</Badge>
        )}
        {p.reasons.length ? (
          <ul className="ex-reasons">
            {p.reasons.map((r) => (
              <li key={r}>
                <Badge tone={REASON_TONE[r]}>{t(`reasons.${r}`)}</Badge>
              </li>
            ))}
          </ul>
        ) : null}
      </td>
      <td data-label={t('projects.progress')}>
        {ratio === null ? (
          <span className="muted">{t('projects.noTasks')}</span>
        ) : (
          <>
            <b className="num">{ratio}</b>
            <Progress value={ratioValue(p.progress.ratio)} brand label={t('projects.progress')} />
          </>
        )}
        <div className="muted">
          {t('projects.leafTasks', {
            done: f.num(p.progress.completed),
            total: f.num(p.progress.eligible),
          })}
        </div>
      </td>
      <td data-label={t('projects.signals')}>
        <ul className="ex-signals">
          <li>{t('projects.overdueMilestones', { count: f.num(p.overdueMilestones) })}</li>
          <li>{t('projects.blockingRisks', { count: f.num(p.blockingRisks) })}</li>
          {p.pendingChangeRequests ? (
            <li>{t('projects.pendingChanges', { count: f.num(p.pendingChangeRequests) })}</li>
          ) : null}
          {p.activeSprint ? (
            <li>
              {t('projects.sprint', {
                name: p.activeSprint.name,
                done: f.num(p.activeSprint.completedPoints),
                total: f.num(p.activeSprint.plannedPoints),
              })}
            </li>
          ) : null}
        </ul>
      </td>
      <td data-label={t('projects.budget')}>
        {p.budget ? (
          <>
            <div className="num">
              {formatMoneyExact(p.budget.actual, p.budget.currency, f.intlLocale)} /{' '}
              {formatMoneyExact(p.budget.planned, p.budget.currency, f.intlLocale)}
            </div>
            {p.budget.overThreshold ? (
              <Badge tone="amber">{t('projects.overThreshold')}</Badge>
            ) : null}
          </>
        ) : (
          <span className="muted">{t('projects.noBudget')}</span>
        )}
      </td>
    </tr>
  );
}

/** The filter bar: a GET form that keeps every filter in the URL (the controls post their values as hidden inputs). */
export async function FilterBar({
  filters,
  today,
  departments,
  projects,
  generatedAt,
  timeZone,
  locale,
  basePath = '/executive',
}: {
  /** The route that renders this bar: the form, Reset and the presets all target it (it is also the home route). */
  basePath?: string;
  filters: ExecutiveFilters;
  today: string;
  departments: { id: string; name: string }[];
  projects: { id: string; label: string }[];
  generatedAt: string;
  timeZone: string;
  locale: string;
}) {
  const [t, f] = await Promise.all([getTranslations('executive'), getFormat()]);
  void locale;
  const presets = [7, 30, 90].map((days) => ({ days, ...presetRange(today, days) }));
  return (
    <div className="ex-filters" data-testid="filters">
      <form method="get" action={basePath} className="ex-form" aria-label={t('filters.label')}>
        <div className="field ex-field">
          <label className="label" htmlFor="ex-from">
            {t('filters.from')}
          </label>
          <DatePicker id="ex-from" name="from" defaultValue={filters.from ?? ''} />
        </div>
        <div className="field ex-field">
          <label className="label" htmlFor="ex-to">
            {t('filters.to')}
          </label>
          <DatePicker id="ex-to" name="to" defaultValue={filters.to ?? ''} />
        </div>
        {departments.length ? (
          <div className="field ex-field">
            <label className="label" htmlFor="ex-department">
              {t('filters.department')}
            </label>
            <Select
              id="ex-department"
              name="departmentId"
              defaultValue={filters.departmentId ?? ''}
              emptyOption={t('filters.all')}
              options={departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          </div>
        ) : null}
        {projects.length ? (
          <div className="field ex-field">
            <label className="label" htmlFor="ex-project">
              {t('filters.project')}
            </label>
            <Select
              id="ex-project"
              name="projectId"
              defaultValue={filters.projectId ?? ''}
              emptyOption={t('filters.all')}
              options={projects.map((p) => ({ value: p.id, label: p.label }))}
            />
          </div>
        ) : null}
        <button type="submit" className="btn btn-dark">
          {t('filters.apply')}
        </button>
        <Link href={basePath} className="btn btn-ghost">
          {t('filters.reset')}
        </Link>
      </form>
      <div className="ex-presets" aria-label={t('filters.presets')} role="group">
        {presets.map((p) => (
          <Link
            key={p.days}
            className="btn btn-sm"
            href={`${basePath}${filterQuery(filters, { from: p.from, to: p.to })}`}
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
        })}
      </p>
    </div>
  );
}
