'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Icon, Segmented, useToast } from '@plan/ui';
import {
  addDependencyAction,
  removeDependencyAction,
} from '../../app/(shell)/projects/[id]/timeline/actions';
import type { ActionResult } from '../../lib/api/org';
import type { Timeline, TimelineDependency, TimelineTask } from '../../lib/api/dependencies';
import { useFormat } from '../../lib/use-format';
import { STATUS_TONE } from '../tasks/labels';
import { buildLayout, HEAD_HEIGHT, ROW_HEIGHT, type Zoom } from './timeline-geometry';

interface ProjectLite {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
}

const ZOOMS: Zoom[] = ['day', 'week', 'month'];
/** Tone of a bar/diamond (reference `tone2`): task statuses and milestone statuses share the palette. */
const BAR_TONE: Record<string, string> = {
  gray: 'gray',
  blue: 'blue',
  violet: 'violet',
  amber: 'amber',
  green: 'green',
  red: 'red',
  dark: 'gray',
};
const MILESTONE_TONE: Record<string, string> = { open: 'blue', achieved: 'green' };

/** The project timeline (reference `/projects/:id/timeline`): Gantt chart, schedule conflicts, unscheduled work. */
export function TimelineView({
  project,
  timeline,
  today,
}: {
  project: ProjectLite;
  timeline: Timeline;
  today: string;
}) {
  const t = useTranslations('timeline');
  const tt = useTranslations('tasks');
  const router = useRouter();
  const toast = useToast();
  const f = useFormat();
  const rtl = useLocale() === 'ar';
  const [zoom, setZoom] = useState<Zoom>('week');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [successor, setSuccessor] = useState('');
  const [predecessor, setPredecessor] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const todayRef = useRef<SVGLineElement>(null);

  const canManage = timeline.canManage && !timeline.readOnly;
  const taskById = useMemo(() => new Map(timeline.tasks.map((x) => [x.id, x])), [timeline.tasks]);
  const layout = useMemo(
    () => buildLayout({ timeline, today, zoom, rtl }),
    [timeline, today, zoom, rtl],
  );
  const barById = useMemo(() => new Map(layout.bars.map((b) => [b.id, b])), [layout.bars]);
  const title = rtl && project.titleAr ? project.titleAr : project.title;
  const mName = (m: { name: string; nameAr: string | null }) =>
    rtl && m.nameAr ? m.nameAr : m.name;
  const range = (x: TimelineTask) =>
    x.startDate && x.dueDate ? `${f.date(x.startDate)} – ${f.date(x.dueDate)}` : t('noDates');
  const statusLabel = (x: TimelineTask) => tt(`status.${x.status}`);

  const scrollToToday = () =>
    todayRef.current?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  useEffect(() => {
    scrollToToday();
    // only when the chart (re)renders for another zoom or direction
  }, [zoom, rtl]);

  function errorText(code: string, details?: unknown): string {
    if (code === 'TASK_DEPENDENCY_CYCLE') {
      const path = (details as { path?: { code: string }[] } | undefined)?.path;
      return path?.length
        ? t('errors.TASK_DEPENDENCY_CYCLE_PATH', { path: path.map((p) => p.code).join(' → ') })
        : t('errors.TASK_DEPENDENCY_CYCLE');
    }
    return t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
  }

  async function run<T>(action: Promise<ActionResult<T>>, success: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await action;
      if (res.ok) {
        toast(success, { tone: 'green', icon: 'check' });
        router.refresh();
        return true;
      }
      const text = errorText(res.error.code, res.error.details);
      setFormError(text);
      toast(text, { tone: 'red', icon: 'alert' });
      if (res.error.code === 'PROJECT_ARCHIVED') router.refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!successor || !predecessor) {
      setFormError(t('form.bothRequired'));
      return;
    }
    if (successor === predecessor) {
      setFormError(t('errors.TASK_DEPENDENCY_SELF'));
      return;
    }
    const a = taskById.get(predecessor);
    const b = taskById.get(successor);
    if (
      await run(
        addDependencyAction(successor, predecessor),
        t('added', { from: a?.code ?? '', to: b?.code ?? '' }),
      )
    ) {
      setAdding(false);
      setSuccessor('');
      setPredecessor('');
    }
  }

  const remove = (d: TimelineDependency) => {
    const a = taskById.get(d.predecessorId);
    const b = taskById.get(d.successorId);
    return run(
      removeDependencyAction(d.successorId, d.id),
      t('removed', { from: a?.code ?? '', to: b?.code ?? '' }),
    );
  };

  const incoming = (id: string) => timeline.dependencies.filter((d) => d.successorId === id);
  const hasRows = layout.rows.length > 0;
  const arrowId = `tl-arrow-${project.id}`;

  return (
    <div data-testid="timeline" className="tl">
      <div className="mb">
        <Link href={`/projects/${encodeURIComponent(project.id)}/overview`} className="pj-back">
          {t('back')}
        </Link>
      </div>
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted row gap-sm">
            <span className="pj-code">{project.code}</span>
            <span>{title}</span>
          </p>
          <p className="muted tl-sub">{t('sub')}</p>
        </div>
        <div className="row wrap" role="group" aria-label={t('actions')}>
          <Segmented
            aria-label={t('zoom.label')}
            value={zoom}
            onChange={(v) => setZoom(v as Zoom)}
            items={ZOOMS.map((z) => ({ value: z, label: t(`zoom.${z}`) }))}
          />
          <Button icon="target" onClick={scrollToToday} disabled={!hasRows}>
            {t('today')}
          </Button>
          {canManage ? (
            <Button
              variant="dark"
              icon="link"
              aria-expanded={adding}
              data-testid="add-dependency"
              onClick={() => setAdding((v) => !v)}
            >
              {t('addDependency')}
            </Button>
          ) : null}
        </div>
      </div>

      {timeline.readOnly ? (
        <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <span>
            <b>{t('readOnlyTitle')}</b> {t('readOnlyText')}
          </span>
        </div>
      ) : null}
      {timeline.truncated ? (
        <div className="pj-override" role="status">
          <Icon name="info" size={16} />
          <span>{t('truncated')}</span>
        </div>
      ) : null}

      {adding && canManage ? (
        <Card className="tl-form" aria-label={t('addDependency')}>
          <form onSubmit={(e) => void submit(e)} data-testid="dependency-form" noValidate>
            <div className="form-grid">
              <div className="field">
                <label className="label" htmlFor="tl-pred">
                  {t('form.predecessor')}
                </label>
                <select
                  id="tl-pred"
                  className="select"
                  value={predecessor}
                  onChange={(e) => setPredecessor(e.target.value)}
                >
                  <option value="">{t('form.choose')}</option>
                  {timeline.tasks.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} · {x.title}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label" htmlFor="tl-succ">
                  {t('form.successor')}
                </label>
                <select
                  id="tl-succ"
                  className="select"
                  value={successor}
                  onChange={(e) => setSuccessor(e.target.value)}
                >
                  <option value="">{t('form.choose')}</option>
                  {timeline.tasks.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.code} · {x.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <p className="muted tl-hint">{t('form.hint')}</p>
            {formError ? (
              <div className="error-text" role="alert" data-testid="dependency-error">
                <Icon name="alert" size={12} />
                {formError}
              </div>
            ) : null}
            <div className="row gap-sm tl-actions">
              <Button onClick={() => setAdding(false)}>{t('form.cancel')}</Button>
              <Button type="submit" variant="dark" loading={busy}>
                {t('form.submit')}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}

      {hasRows ? (
        <section className="card pj-gantt-card" aria-label={t('chartLabel')}>
          <div
            className="pj-gantt"
            id="pj-gantt"
            tabIndex={0}
            role="group"
            aria-label={t('scrollable')}
            data-testid="gantt"
          >
            <div className="pj-gl" aria-hidden="true">
              <div className="pj-glhead">{t('taskColumn')}</div>
              {layout.rows.map((r) =>
                r.kind === 'milestone' ? (
                  <div className="pj-glrow" key={r.id}>
                    <span
                      className={`pj-diamond sm is-${MILESTONE_TONE[r.milestone.status] ?? 'gray'}`}
                    />
                    <span className="pj-clamp1">
                      <b>{mName(r.milestone)}</b>
                    </span>
                  </div>
                ) : (
                  <div className="pj-glrow" key={r.id}>
                    <span className="mono pj-key">{r.task.code}</span>
                    <span className="pj-clamp1">{r.task.title}</span>
                    {r.task.scheduleViolation ? (
                      <span className="pj-gwarn">
                        <Icon name="flag" size={12} />
                      </span>
                    ) : null}
                  </div>
                ),
              )}
            </div>
            <div className="pj-gchart">
              <svg
                className="pj-gsvg"
                width={layout.width}
                height={layout.height}
                viewBox={`0 0 ${layout.width} ${layout.height}`}
                role="group"
                aria-label={t('svgLabel')}
              >
                <defs>
                  <marker
                    id={arrowId}
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8z" className="pj-gmk" />
                  </marker>
                  <marker
                    id={`${arrowId}-bad`}
                    markerWidth="8"
                    markerHeight="8"
                    refX="7"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M0,0 L8,4 L0,8z" className="pj-gmk bad" />
                  </marker>
                </defs>
                <rect x="0" y="0" width={layout.width} height={HEAD_HEIGHT} className="pj-ghead" />
                {layout.rows.map((r, i) => (
                  <rect
                    key={r.id}
                    x="0"
                    y={HEAD_HEIGHT + i * ROW_HEIGHT}
                    width={layout.width}
                    height={ROW_HEIGHT}
                    className={`pj-gband ${i % 2 ? 'alt' : ''}`}
                  />
                ))}
                {layout.months.map((m) =>
                  m.date.endsWith('-01') ? (
                    <line
                      key={`ml${m.date}`}
                      x1={m.x}
                      x2={m.x}
                      y1={0}
                      y2={layout.height}
                      className="pj-gl-month"
                    />
                  ) : null,
                )}
                {zoom !== 'month'
                  ? layout.weeks.map((w) => (
                      <line
                        key={`wl${w.date}`}
                        x1={w.x}
                        x2={w.x}
                        y1={HEAD_HEIGHT - 6}
                        y2={layout.height}
                        className="pj-gl-week"
                      />
                    ))
                  : null}
                {layout.months.map((m) => (
                  <text
                    key={`mt${m.date}`}
                    x={rtl ? m.x - 6 : m.x + 6}
                    y={18}
                    className="pj-gmon"
                    textAnchor={rtl ? 'end' : 'start'}
                  >
                    {f.date(m.date, { month: 'long', year: 'numeric' })}
                  </text>
                ))}
                {zoom !== 'month'
                  ? layout.weeks.map((w) => (
                      <text
                        key={`wt${w.date}`}
                        x={rtl ? w.x - 4 : w.x + 4}
                        y={HEAD_HEIGHT - 12}
                        className="pj-gday"
                        textAnchor={rtl ? 'end' : 'start'}
                      >
                        {f.date(w.date, { day: 'numeric' })}
                      </text>
                    ))
                  : null}
                {zoom === 'day'
                  ? layout.dayTicks
                      .filter((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() !== 0)
                      .map((d) => (
                        <text
                          key={`dt${d.date}`}
                          x={rtl ? d.x - layout.dayWidth / 2 + 1 : d.x + layout.dayWidth / 2 - 1}
                          y={HEAD_HEIGHT - 12}
                          className="pj-gday"
                          textAnchor="middle"
                          opacity={0.55}
                        >
                          {f.date(d.date, { day: 'numeric' })}
                        </text>
                      ))
                  : null}

                {layout.milestones.map((m) => {
                  const row = layout.rows[m.rowIndex];
                  if (!row || row.kind !== 'milestone') return null;
                  const ms = row.milestone;
                  const label = `${mName(ms)}, ${f.dateLong(ms.dueDate)}`;
                  return (
                    <polygon
                      key={m.id}
                      points={`${m.x},${m.cy - 10} ${m.x + 10},${m.cy} ${m.x},${m.cy + 10} ${m.x - 10},${m.cy}`}
                      className={`pj-gms t-${MILESTONE_TONE[ms.status] ?? 'gray'}`}
                      role="img"
                      aria-label={label}
                    >
                      <title>{label}</title>
                    </polygon>
                  );
                })}

                {layout.bars.map((b) => {
                  const row = layout.rows[b.rowIndex];
                  if (!row || row.kind !== 'task') return null;
                  const x = row.task;
                  const label = `${x.code} ${x.title}, ${statusLabel(x)}, ${range(x)}${b.violation ? `, ${t('violationShort')}` : ''}`;
                  return (
                    <g key={b.id}>
                      <a
                        href={`/tasks/${encodeURIComponent(x.id)}`}
                        aria-label={label}
                        data-testid={`bar-${x.code}`}
                      >
                        <rect
                          x={b.x}
                          y={b.cy - 12}
                          width={b.width}
                          height={24}
                          rx={8}
                          className={`pj-gbar t-${BAR_TONE[STATUS_TONE[x.status]] ?? 'gray'} ${b.late ? 'late' : ''} ${b.violation ? 'viol' : ''}`}
                        >
                          <title>{label}</title>
                        </rect>
                        {b.width > 70 ? (
                          <text
                            x={b.x + b.width / 2}
                            y={b.cy + 4}
                            textAnchor="middle"
                            className="pj-gbt"
                          >
                            {x.code}
                          </text>
                        ) : null}
                      </a>
                      {b.violation ? (
                        <g
                          className="pj-gflag"
                          data-testid={`flag-${x.code}`}
                          transform={`translate(${rtl ? b.x + b.width + 14 : b.x - 14},${b.cy})`}
                        >
                          <circle r={9} />
                          <text y={4} textAnchor="middle">
                            !
                          </text>
                          <title>{t('flagTitle')}</title>
                        </g>
                      ) : null}
                    </g>
                  );
                })}

                {layout.arrows.map((a) => (
                  <path
                    key={a.id}
                    d={a.path}
                    data-testid={`arrow-${a.id}`}
                    data-violation={a.violation ? 'true' : 'false'}
                    className={`pj-garrow ${a.violation ? 'bad' : ''}`}
                    markerEnd={`url(#${a.violation ? `${arrowId}-bad` : arrowId})`}
                  >
                    <title>
                      {taskById.get(a.predecessorId)?.code} → {taskById.get(a.successorId)?.code}
                      {a.violation ? ` · ${t('violationShort')}` : ''}
                    </title>
                  </path>
                ))}

                <g aria-hidden="true">
                  <line
                    ref={todayRef}
                    x1={layout.todayX}
                    x2={layout.todayX}
                    y1={0}
                    y2={layout.height}
                    className="pj-gtoday"
                  />
                  <rect
                    x={layout.todayX - 24}
                    y={2}
                    width={48}
                    height={16}
                    rx={8}
                    className="pj-gtlab"
                  />
                  <text x={layout.todayX} y={14} textAnchor="middle" className="pj-gtt">
                    {t('todayLabel')}
                  </text>
                </g>
              </svg>
            </div>
          </div>
        </section>
      ) : (
        <EmptyState icon="gantt" title={t('emptyTitle')} description={t('emptyText')} />
      )}

      <div className="grid g2 mt">
        <section className="card" aria-labelledby="tl-conf-h" data-testid="conflicts">
          <div className="card-head">
            <div>
              <h2 className="h3" id="tl-conf-h">
                {t('conflicts.title')}
              </h2>
              <div className="sub">{t('conflicts.sub')}</div>
            </div>
            {timeline.violations.length ? (
              <Badge tone="red">{timeline.violations.length}</Badge>
            ) : (
              <Badge tone="green">{t('conflicts.noneBadge')}</Badge>
            )}
          </div>
          {timeline.violations.length ? (
            <ul className="tl-plain">
              {timeline.violations.map((v) => {
                const a = taskById.get(v.predecessorId);
                const b = taskById.get(v.successorId);
                const dep = timeline.dependencies.find((d) => d.id === v.dependencyId);
                return (
                  <li className="pj-conf" key={v.dependencyId} data-testid="conflict">
                    <Icon name="flag" size={15} />
                    <div className="tl-grow">
                      <div className="pj-sub">
                        <Link className="pj-link" href={`/tasks/${v.predecessorId}`}>
                          {a?.code}
                        </Link>{' '}
                        <Icon name="arrowRight" size={12} flip />{' '}
                        <Link className="pj-link" href={`/tasks/${v.successorId}`}>
                          {b?.code}
                        </Link>
                      </div>
                      <div className="muted pj-sub">
                        {t('conflicts.text', {
                          pred: a?.code ?? '',
                          due: f.date(v.predecessorDueDate),
                          succ: b?.code ?? '',
                          start: f.date(v.successorStartDate),
                          days: v.overlapDays,
                        })}
                      </div>
                    </div>
                    {canManage && dep ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void remove(dep)}
                      >
                        {t('removeLink')}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="hint">{t('conflicts.none')}</div>
          )}
        </section>

        <section className="card" aria-labelledby="tl-uns-h" data-testid="unscheduled">
          <div className="card-head">
            <div>
              <h2 className="h3" id="tl-uns-h">
                {t('unscheduled.title')}
              </h2>
              <div className="sub">{t('unscheduled.sub')}</div>
            </div>
            <Badge tone={layout.unscheduled.length ? 'amber' : 'green'}>
              {layout.unscheduled.length}
            </Badge>
          </div>
          {layout.unscheduled.length ? (
            <ul className="tl-plain">
              {layout.unscheduled.map((x) => (
                <li className="pj-conf tl-uns" key={x.id}>
                  <span className="mono pj-key">{x.code}</span>
                  <div className="tl-grow pj-clamp1">{x.title}</div>
                  <Link className="btn btn-sm" href={`/tasks/${x.id}`}>
                    <Icon name="calendar" size={13} />
                    {t('unscheduled.schedule')}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="hint">{t('unscheduled.none')}</div>
          )}
        </section>
      </div>

      <section className="card mt" aria-labelledby="tl-list-h" data-testid="schedule-list">
        <div className="card-head">
          <div>
            <h2 className="h3" id="tl-list-h">
              {t('list.title')}
            </h2>
            <div className="sub">{t('list.sub')}</div>
          </div>
        </div>
        {timeline.tasks.length || timeline.milestones.length ? (
          <ol className="tl-list">
            {timeline.milestones.map((m) => (
              <li key={m.id} className="tl-li">
                <span
                  className={`pj-diamond sm is-${MILESTONE_TONE[m.status] ?? 'gray'}`}
                  aria-hidden="true"
                />
                <div className="tl-grow">
                  <b>{mName(m)}</b>
                  <div className="muted pj-sub">
                    {t('list.milestone')} · {f.dateLong(m.dueDate)}
                  </div>
                </div>
              </li>
            ))}
            {timeline.tasks.map((x) => {
              const deps = incoming(x.id);
              return (
                <li key={x.id} className="tl-li" data-testid={`row-${x.code}`}>
                  <span className="mono pj-key">{x.code}</span>
                  <div className="tl-grow">
                    <Link className="pj-link" href={`/tasks/${x.id}`}>
                      {x.title}
                    </Link>
                    <div className="muted pj-sub">
                      <Badge tone={STATUS_TONE[x.status]}>{statusLabel(x)}</Badge> · {range(x)}
                      {x.scheduleViolation ? (
                        <Badge tone="red" className="tl-viol" data-testid={`violation-${x.code}`}>
                          <Icon name="flag" size={11} /> {t('violationShort')}
                        </Badge>
                      ) : null}
                    </div>
                    {deps.length ? (
                      <ul
                        className="tl-plain tl-waits"
                        aria-label={t('list.waitsFor', { code: x.code })}
                      >
                        {deps.map((d) => {
                          const p = taskById.get(d.predecessorId);
                          return (
                            <li key={d.id} className={d.violation ? 'tl-wait bad' : 'tl-wait'}>
                              <Icon name="link" size={12} />
                              <span>
                                {t('list.waits', { code: p?.code ?? '' })}
                                {d.violation
                                  ? ` · ${t('list.overlap', { days: d.violation.overlapDays })}`
                                  : ''}
                              </span>
                              {canManage ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  aria-label={t('list.removeFrom', {
                                    from: p?.code ?? '',
                                    to: x.code,
                                  })}
                                  onClick={() => void remove(d)}
                                >
                                  {t('removeLink')}
                                </Button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </div>
                  {barById.has(x.id) ? null : <Badge tone="amber">{t('unscheduled.badge')}</Badge>}
                </li>
              );
            })}
          </ol>
        ) : (
          <div className="hint">{t('list.none')}</div>
        )}
      </section>
    </div>
  );
}
