'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, EmptyState, Field, Icon, Input, Modal, Textarea } from '@plan/ui';
import {
  closeSprintAction,
  createSprintAction,
  startSprintAction,
} from '../../app/(shell)/projects/[id]/planning-actions';
import type { SprintDetail, SprintStatus } from '../../lib/api/planning';
import { useFormat } from '../../lib/use-format';
import { STATUS_TONE } from '../tasks/labels';
import type { TaskStatus } from '../../lib/api/tasks';
import { usePlanningRun } from './use-planning-run';
import { DatePicker } from '../controls';

const SPRINT_TONE: Record<SprintStatus, 'blue' | 'green' | 'gray'> = {
  planned: 'blue',
  active: 'green',
  closed: 'gray',
};

function Velocity({ sprints }: { sprints: SprintDetail[] }) {
  const { t } = usePlanningRun();
  const f = useFormat();
  const shown = sprints
    .filter((s) => s.status !== 'planned')
    .slice(0, 8)
    .reverse();
  if (!shown.length) return <p className="hint">{t('sprints.velocityEmpty')}</p>;
  const h = 120;
  const w = 56;
  const max = Math.max(1, ...shown.map((s) => s.points.planned));
  return (
    <svg
      viewBox={`0 0 ${shown.length * 64 + 8} ${h + 28}`}
      className="pj-vel"
      role="img"
      aria-label={t('sprints.velocityLabel')}
    >
      {shown.map((s, i) => {
        const x = 8 + i * 64;
        const ph = (s.points.planned / max) * h;
        const dh = (s.points.completed / max) * h;
        return (
          <g key={s.id}>
            <rect x={x} y={h - ph} width={w / 2 - 2} height={ph} rx={4} fill="var(--line-2)" />
            <rect
              x={x + w / 2}
              y={h - dh}
              width={w / 2 - 2}
              height={dh}
              rx={4}
              fill="var(--brand)"
            />
            <text
              x={x + w / 2 - 1}
              y={h + 14}
              textAnchor="middle"
              fontSize={10}
              fill="var(--muted)"
            >
              {s.name.length > 8 ? `${s.name.slice(0, 7)}…` : s.name}
            </text>
            <text x={x + w / 2 - 1} y={h + 25} textAnchor="middle" fontSize={9} fill="var(--faint)">
              {f.num(s.points.completed)}/{f.num(s.points.planned)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** Sprints (reference `/projects/:id/sprints`): one active sprint at a time; closing decides where unfinished work goes. */
export function SprintsView({
  projectId,
  sprints,
  canPlan,
  today,
}: {
  projectId: string;
  sprints: SprintDetail[];
  canPlan: boolean;
  today: string;
}) {
  const { busy, run, t } = usePlanningRun();
  const f = useFormat();
  const [creating, setCreating] = useState(false);
  const [closing, setClosing] = useState<SprintDetail | null>(null);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [formError, setFormError] = useState<string | null>(null);
  const [dest, setDest] = useState('backlog');

  const ordered = [...sprints].sort((a, b) => (a.startDate < b.startDate ? 1 : -1));
  const active = sprints.find((s) => s.status === 'active');
  const writable = canPlan && !sprints.some((s) => s.readOnly && s.status !== 'closed');

  function openCreate() {
    const n = sprints.length + 1;
    setName(t('sprints.defaultName', { n }));
    setGoal('');
    setStart(today);
    setEnd(today);
    setFormError(null);
    setCreating(true);
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!name.trim()) return setFormError(t('sprints.errors.nameRequired'));
    if (!start || !end || end < start) return setFormError(t('errors.SPRINT_INVALID_DATES'));
    const res = await run(
      createSprintAction(projectId, {
        name: name.trim(),
        goal: goal.trim() || null,
        startDate: start,
        endDate: end,
      }),
      t('sprints.created', { name: name.trim() }),
    );
    if (res.ok) setCreating(false);
    else setFormError(res.text ?? t('errors.generic'));
  }

  const start1 = (s: SprintDetail) =>
    run(startSprintAction(s.id, s.version), t('sprints.started', { name: s.name }));

  function openClose(s: SprintDetail) {
    setDest('backlog');
    setFormError(null);
    setClosing(s);
  }
  async function close() {
    if (!closing) return;
    const moveTo =
      dest === 'backlog'
        ? ({ type: 'backlog' } as const)
        : ({ type: 'sprint', sprintId: dest } as const);
    const res = await run(
      closeSprintAction(closing.id, closing.version, moveTo),
      t('sprints.closedToast', { name: closing.name, count: closing.unfinishedCount }),
    );
    if (res.ok) setClosing(null);
    else setFormError(res.text ?? t('errors.generic'));
  }

  const targets = closing
    ? sprints.filter((s) => s.id !== closing.id && s.status !== 'closed')
    : [];

  return (
    <div data-testid="sprints">
      <div className="page-head">
        <div>
          <h1>{t('sprints.title')}</h1>
          <p className="muted">{t('sprints.sub')}</p>
        </div>
        <div className="row wrap">
          {canPlan ? (
            <Button variant="dark" icon="plus" onClick={openCreate} data-testid="new-sprint">
              {t('sprints.new')}
            </Button>
          ) : null}
        </div>
      </div>

      {sprints.length === 0 ? (
        <EmptyState
          icon="layers"
          title={t('sprints.emptyTitle')}
          description={t('sprints.emptyText')}
        />
      ) : (
        <div className="grid g-main">
          <div className="stack">
            {ordered.map((s) => (
              <Card
                key={s.id}
                className={`pj-sprint${s.status === 'active' ? ' is-active' : ''}`}
                aria-label={s.name}
                data-testid={`sprint-${s.status}`}
              >
                <div className="row between wrap">
                  <div>
                    <h2 className="h3">{s.name}</h2>
                    <div className="muted pj-sub">
                      {f.date(s.startDate)} – {f.date(s.endDate)} ·{' '}
                      {t('sprints.points', {
                        done: f.num(s.points.completed),
                        planned: f.num(s.points.planned),
                      })}
                    </div>
                  </div>
                  <div className="row gap-sm wrap">
                    <Badge tone={SPRINT_TONE[s.status]} dot>
                      {t(`sprints.status.${s.status}`)}
                    </Badge>
                    {writable && s.status === 'planned' ? (
                      <Button
                        size="sm"
                        icon="play"
                        disabled={busy || Boolean(active)}
                        onClick={() => start1(s)}
                        data-testid="start-sprint"
                        title={
                          active ? t('sprints.startBlocked', { name: active.name }) : undefined
                        }
                      >
                        {t('sprints.start')}
                      </Button>
                    ) : null}
                    {writable && s.status === 'active' ? (
                      <Button
                        size="sm"
                        variant="dark"
                        icon="check"
                        onClick={() => openClose(s)}
                        data-testid="close-sprint"
                      >
                        {t('sprints.close')}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {s.goal ? (
                  <p className="pj-goal">
                    <Icon name="target" size={16} />
                    {s.goal}
                  </p>
                ) : null}
                {s.status === 'closed' ? (
                  <p className="muted pj-sub">
                    {t('sprints.carried', { count: s.carriedCount ?? 0 })}
                  </p>
                ) : (
                  <div className="pj-stasks">
                    {s.tasks.slice(0, 7).map((x) => (
                      <Link
                        key={x.id}
                        className="pj-issue"
                        href={`/tasks/${encodeURIComponent(x.id)}`}
                      >
                        <span className="mono">{x.code}</span>
                        <span className="pj-clamp1">{x.title}</span>
                        <span className="pj-pts num">
                          {x.storyPoints === null ? '—' : f.num(x.storyPoints)}
                        </span>
                        <Badge tone={STATUS_TONE[x.status as TaskStatus] ?? 'gray'}>
                          {x.status.replace('_', ' ')}
                        </Badge>
                      </Link>
                    ))}
                    {s.tasks.length === 0 ? (
                      <div className="hint">{t('sprints.noTasks')}</div>
                    ) : null}
                    {s.tasks.length > 7 ? (
                      <div className="muted pj-sub">
                        {t('sprints.more', { count: s.tasks.length - 7 })}
                      </div>
                    ) : null}
                  </div>
                )}
              </Card>
            ))}
          </div>
          <Card>
            <div className="card-head">
              <div>
                <h2 className="h3">{t('sprints.velocity')}</h2>
                <div className="sub">{t('sprints.velocitySub')}</div>
              </div>
            </div>
            <Velocity sprints={sprints} />
          </Card>
        </div>
      )}

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title={t('sprints.new')}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setCreating(false)}>{t('common.cancel')}</Button>
            <Button
              variant="dark"
              type="submit"
              form="sprint-form"
              disabled={busy}
              data-testid="create-sprint"
            >
              {t('sprints.create')}
            </Button>
          </>
        }
      >
        <form id="sprint-form" className="stack" onSubmit={create} noValidate>
          <Field label={t('sprints.fields.name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </Field>
          <Field label={t('sprints.fields.goal')}>
            <Textarea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder={t('sprints.goalPlaceholder')}
            />
          </Field>
          <div className="form-grid">
            <Field label={t('sprints.fields.start')}>
              <DatePicker value={start} onChange={setStart} clearable={false} />
            </Field>
            <Field label={t('sprints.fields.end')}>
              <DatePicker
                value={end}
                min={start || undefined}
                onChange={setEnd}
                clearable={false}
              />
            </Field>
          </div>
          {formError ? (
            <div role="alert" className="pj-red">
              {formError}
            </div>
          ) : null}
        </form>
      </Modal>

      <Modal
        open={Boolean(closing)}
        onClose={() => setClosing(null)}
        title={closing ? t('sprints.closeTitle', { name: closing.name }) : ''}
        closeLabel={t('common.close')}
        footer={
          <>
            <Button onClick={() => setClosing(null)}>{t('common.cancel')}</Button>
            <Button
              variant="dark"
              icon="check"
              disabled={busy}
              onClick={close}
              data-testid="confirm-close-sprint"
            >
              {t('sprints.close')}
            </Button>
          </>
        }
      >
        {closing ? (
          <div className="stack">
            <p data-testid="close-summary">
              {t('sprints.closeSummary', {
                done: f.num(closing.points.completed),
                planned: f.num(closing.points.planned),
                count: closing.unfinishedCount,
              })}
            </p>
            {closing.unfinishedCount > 0 ? (
              <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="label">{t('sprints.moveUnfinished')}</legend>
                <label className="pl-radio">
                  <input
                    type="radio"
                    name="dest"
                    value="backlog"
                    checked={dest === 'backlog'}
                    onChange={() => setDest('backlog')}
                  />
                  <span>
                    <b>{t('sprints.toBacklog')}</b>
                    <span className="muted"> — {t('sprints.toBacklogHint')}</span>
                  </span>
                </label>
                {targets.map((s) => (
                  <label key={s.id} className="pl-radio">
                    <input
                      type="radio"
                      name="dest"
                      value={s.id}
                      checked={dest === s.id}
                      onChange={() => setDest(s.id)}
                    />
                    <span>
                      <b>{s.name}</b>
                      <span className="muted">
                        {' '}
                        — {f.date(s.startDate)} – {f.date(s.endDate)}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="muted">{t('sprints.nothingToMove')}</p>
            )}
            {formError ? (
              <div role="alert" className="pj-red">
                {formError}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
