import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, Card, EmptyState, Icon, Progress, type BadgeTone } from '@plan/ui';
import type { Locale } from '../../../i18n/config';
import { isDevToolsEnabled } from '../../../lib/dev-tools';
import {
  SAMPLE_APPROVALS,
  SAMPLE_MILESTONES,
  SAMPLE_NOW,
  SAMPLE_PROJECTS,
  SAMPLE_TODAY,
} from '../../../lib/sample-data';
import { hasPermission } from '../../../lib/permissions';
import { getFormat } from '../../../lib/server-format';
import { getSession } from '../../../lib/session';
import { DashboardPeriod } from './period';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dashboard');
  return { title: t('title') };
}

const STATUS_TONE: Record<string, BadgeTone> = {
  active: 'green',
  onHold: 'amber',
  delivered: 'violet',
};
const PRIORITY_TONE: Record<string, BadgeTone> = {
  urgent: 'red',
  high: 'amber',
  normal: 'blue',
  low: 'gray',
};

const dayDiff = (a: string, b: string) =>
  Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);

export default async function DashboardPage() {
  const [t, ts, locale, f, session] = await Promise.all([
    getTranslations('dashboard'),
    getTranslations('states'),
    getLocale(),
    getFormat(),
    getSession(),
  ]);
  // Sample content is a dev/demo tool; without it the widgets show their empty state until the real modules exist.
  const demo = isDevToolsEnabled();
  const projects = demo ? SAMPLE_PROJECTS : [];
  const approvals = demo ? SAMPLE_APPROVALS : [];
  const milestones = demo ? SAMPLE_MILESTONES : [];
  const empty = <EmptyState title={ts('emptyTitle')} description={ts('emptyText')} />;
  const l = locale as Locale;
  const canCreate = hasPermission(session.permissions, 'project.manage');
  const first = session.user.name.split(' ')[0];

  const kpis: {
    icon: 'folder' | 'checkSquare' | 'alert' | 'users';
    label: string;
    value: number | null;
    delta: number;
    bad?: boolean;
  }[] = [
    { icon: 'folder', label: t('kpi.projects'), value: demo ? projects.length : null, delta: 0 },
    { icon: 'checkSquare', label: t('kpi.activeTasks'), value: demo ? 42 : null, delta: 1 },
    { icon: 'alert', label: t('kpi.overdue'), value: demo ? 3 : null, delta: 1, bad: true },
    { icon: 'users', label: t('kpi.members'), value: session.organization.members, delta: 0 },
  ];

  return (
    <div className="hm-pg hm-mgr">
      <div className="hm-head">
        <div>
          <h1>{t('welcome', { name: first ?? '' })}</h1>
          <p className="muted">{t('subtitle')}</p>
        </div>
        <div className="row wrap">
          <DashboardPeriod />
          {canCreate ? (
            <Button variant="dark" icon="plus">
              {t('createProject')}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="hm-kpis" role="list" aria-label={t('kpi.label')}>
        {kpis.map((k) => (
          <div className="hm-kpi" role="listitem" key={k.label}>
            <div className="hm-kl">
              <Icon name={k.icon} size={15} />
              {k.label}
            </div>
            <div className="hm-kv">{k.value === null ? '—' : f.num(k.value)}</div>
            <div className={k.bad ? 'hm-kd bad' : 'hm-kd'}>
              {k.value !== null && k.delta
                ? `+${f.num(k.delta)} ${t('kpi.vs')}`
                : t('kpi.noChange')}
            </div>
          </div>
        ))}
      </div>

      <div className="hm-layout">
        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          <Card
            title={t('projects.title')}
            sub={t('projects.sub')}
            actions={
              canCreate ? (
                <Button variant="dark" size="sm" icon="plus">
                  {t('projects.new')}
                </Button>
              ) : null
            }
          >
            {projects.length === 0 ? (
              empty
            ) : (
              <div
                className="table-wrap"
                role="region"
                aria-label={t('projects.title')}
                tabIndex={0}
              >
                <table className="table hm-table">
                  <thead>
                    <tr>
                      <th scope="col">{t('projects.project')}</th>
                      <th scope="col">{t('projects.status')}</th>
                      <th scope="col">{t('projects.progress')}</th>
                      <th scope="col">{t('projects.priority')}</th>
                      <th scope="col">{t('projects.deadline')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => {
                      const soon = dayDiff(p.target, SAMPLE_TODAY) < 60 && p.status === 'active';
                      return (
                        <tr key={p.id}>
                          <td>
                            <span className="hm-pn">
                              <b>{p.name[l]}</b>
                              <span className="muted">
                                {p.owner[l]} · {p.client[l]}
                              </span>
                            </span>
                          </td>
                          <td>
                            <Badge tone={STATUS_TONE[p.status]} dot>
                              {t(`status.${p.status}`)}
                            </Badge>
                          </td>
                          <td>
                            <div className="hm-prog">
                              <Progress value={p.progress} label={p.name[l]} />
                              <span className="num">{f.pct(p.progress)}</span>
                            </div>
                          </td>
                          <td>
                            <Badge tone={PRIORITY_TONE[p.priority]}>
                              {t(`priority.${p.priority}`)}
                            </Badge>
                          </td>
                          <td className={soon ? 'hm-dl soon' : 'hm-dl'}>
                            <Icon name="calendar" size={14} /> {f.date(p.target)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          {demo ? (
            <p className="hint" style={{ margin: 0 }}>
              {t('sampleNote')}
            </p>
          ) : null}
        </div>

        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          <Card title={t('approvals.title')} sub={t('approvals.sub')}>
            {approvals.length === 0 ? (
              empty
            ) : (
              <ul className="hm-aq">
                {approvals.map((a) => (
                  <li key={a.id}>
                    <div className="hm-aq-main">
                      <b>{a.title[l]}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {a.requester[l]} · {t('approvals.due')} {f.rel(a.due, SAMPLE_NOW)}
                      </div>
                    </div>
                    {hasPermission(session.permissions, 'approval.decide') ? (
                      <div className="row" style={{ gap: 6 }}>
                        <Button size="sm" variant="dark">
                          {t('approvals.approve')}
                        </Button>
                        <Button size="sm">{t('approvals.changes')}</Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title={t('milestones.title')}>
            {milestones.length === 0 ? (
              empty
            ) : (
              <ul className="hm-ms">
                {milestones.map((m) => {
                  const d = dayDiff(m.due, SAMPLE_TODAY);
                  return (
                    <li key={m.id}>
                      <span className={m.atRisk ? 'hm-dot red' : 'hm-dot violet'}>
                        <Icon name="flag" size={13} />
                      </span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b>{m.name[l]}</b>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {m.project[l]}
                        </div>
                      </div>
                      <div style={{ textAlign: 'end' }}>
                        <div style={{ fontSize: 12.5 }}>{f.date(m.due)}</div>
                        <div className={d < 0 ? 'hm-red' : 'muted'} style={{ fontSize: 11.5 }}>
                          {d < 0
                            ? t('milestones.late', { days: f.num(-d) })
                            : t('milestones.in', { days: f.num(d) })}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
