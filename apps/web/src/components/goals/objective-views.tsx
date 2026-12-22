import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, Progress } from '@plan/ui';
import {
  percent,
  type Confidence,
  type GoalProject,
  type KeyResult,
  type Objective,
  type Pace,
} from '../../lib/api/goals';
import { getFormat } from '../../lib/server-format';
import { CheckInForm, EditKeyResult } from './goal-forms';
import { goalTree, STALE_DAYS, type GoalNode } from './goals-logic';
import './goals.css';

const tone = (c: Confidence | null): 'green' | 'amber' | 'red' | 'gray' =>
  c === 'on_track' ? 'green' : c === 'at_risk' ? 'amber' : c === 'off_track' ? 'red' : 'gray';

const PACE_TONE: Record<Pace, 'green' | 'amber' | 'red'> = {
  done: 'green',
  on_track: 'green',
  behind: 'amber',
  late: 'red',
};

/** Progress with a mark where the calendar says it should be. */
export async function GoalProgress({ o }: { o: Objective }) {
  const [t, f] = await Promise.all([getTranslations('goals'), getFormat()]);
  const expected = percent(o.expected);
  return (
    <div className="gl-progress">
      <div className="gl-bar">
        <Progress value={percent(o.progress) / 100} label={t('progressOf', { title: o.title })} />
        {o.status === 'active' ? (
          <i style={{ insetInlineStart: `${expected}%` }} aria-hidden="true" />
        ) : null}
      </div>
      <span className="muted">
        {o.progress === null ? t('notMeasured') : <b>{f.pct(percent(o.progress) / 100)}</b>}
        {o.status === 'active' ? ` · ${t('expected', { value: f.pct(expected / 100) })}` : ''}
        {o.progressSource === 'projects' ? ` · ${t('fromProjects')}` : ''}
      </span>
    </div>
  );
}

export async function LinkedProjects({ projects }: { projects: GoalProject[] }) {
  const [t, ts, f] = await Promise.all([
    getTranslations('goals'),
    getTranslations('projects.status'),
    getFormat(),
  ]);
  return (
    <ul className="gl-projects" data-testid="goal-projects-list">
      {projects.map((p) => (
        <li key={p.id}>
          <Link href={`/projects/${encodeURIComponent(p.id)}/overview`} dir="auto">
            {f.locale === 'ar' && p.titleAr ? p.titleAr : p.title}
          </Link>
          <span className="muted">
            {p.progress === null ? t('noTasks') : f.pct(percent(p.progress) / 100)}
          </span>
          <span className="muted">{ts(p.status)}</span>
          <span className="muted">{t('dueOn', { date: f.date(p.targetDate) })}</span>
          {p.overdueTasks > 0 ? (
            <Badge tone="red">{t('overdueTasks', { count: p.overdueTasks })}</Badge>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

async function ObjectiveRow({ o, today }: { o: Objective; today: number }) {
  const [t, f] = await Promise.all([getTranslations('goals'), getFormat()]);
  const stale =
    o.status === 'active' &&
    o.keyResultCount > 0 &&
    o.pace !== 'done' &&
    (!o.lastCheckInAt || today - Date.parse(o.lastCheckInAt) > STALE_DAYS * 86_400_000);
  return (
    <Card className="gl-card" data-testid="objective-row" data-pace={o.pace ?? undefined}>
      <div className="row between wrap">
        <h2 className="h3">
          <Link href={`/goals/${o.id}`} dir="auto">
            {o.title}
          </Link>
        </h2>
        <span className="gl-meta">
          {o.pace ? (
            <Badge tone={PACE_TONE[o.pace]}>{t(`pace.${o.pace}`)}</Badge>
          ) : (
            <Badge tone="gray">{t(`status.${o.status}`)}</Badge>
          )}
          {o.confidence && o.confidence !== 'on_track' ? (
            <Badge tone={tone(o.confidence)}>{t(`confidence.${o.confidence}`)}</Badge>
          ) : null}
        </span>
      </div>
      <GoalProgress o={o} />
      {o.projects.length > 0 ? <LinkedProjects projects={o.projects} /> : null}
      <div className="gl-meta muted">
        <span>{t('keyResultCount', { count: o.keyResultCount })}</span>
        <span>{o.department?.name ?? t('wholeOrganization')}</span>
        <span>
          {f.date(o.periodStart)} – {f.dateLong(o.periodEnd)}
        </span>
        <span dir="auto">{o.owner.displayName}</span>
        {stale ? <span className="gl-stale">{t('stale', { count: STALE_DAYS })}</span> : null}
      </div>
    </Card>
  );
}

/** The goals as a tree: a supporting goal sits under the goal it supports, the most urgent first. */
export function ObjectiveList({ items }: { items: Objective[] }) {
  const today = Date.now();
  const branch = (nodes: GoalNode[]) => (
    <ul className="gl-list">
      {nodes.map((n) => (
        <li key={n.goal.id}>
          <ObjectiveRow o={n.goal} today={today} />
          {n.children.length > 0 ? <div className="gl-children">{branch(n.children)}</div> : null}
        </li>
      ))}
    </ul>
  );
  return <div data-testid="objective-list">{branch(goalTree(items))}</div>;
}

/** One key result with its progress and (when allowed) the check-in form. */
export async function KeyResultRow({ kr, canEdit }: { kr: KeyResult; canEdit: boolean }) {
  const t = await getTranslations('goals');
  const f = await getFormat();
  return (
    <li className="gl-kr" data-testid="key-result">
      <div className="row between wrap">
        <b dir="auto">{kr.title}</b>
        <span className="gl-meta">
          <Badge tone={tone(kr.confidence)}>{t(`confidence.${kr.confidence}`)}</Badge>
          {canEdit ? <EditKeyResult key={kr.version} kr={kr} /> : null}
        </span>
      </div>
      <Progress value={percent(kr.progress) / 100} label={t('progressOf', { title: kr.title })} />
      <div className="gl-meta muted">
        <span>
          {t('valueOf', {
            current: f.num(Number(kr.currentValue)),
            target: f.num(Number(kr.targetValue)),
          })}
        </span>
        <span>{f.pct(percent(kr.progress) / 100)}</span>
        <span dir="auto">{kr.owner.displayName}</span>
      </div>
      {kr.canCheckIn ? <CheckInForm keyResultId={kr.id} current={kr.currentValue} /> : null}
    </li>
  );
}
