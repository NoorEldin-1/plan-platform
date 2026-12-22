'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Badge, Button, Card, EmptyState, Icon, useToast } from '@plan/ui';
import {
  moveTaskAction,
  setStoryPointsAction,
} from '../../app/(shell)/projects/[id]/planning-actions';
import type { Backlog, PlanningTask, SprintDetail } from '../../lib/api/planning';
import type { TaskPriority } from '../../lib/api/tasks';
import { useFormat } from '../../lib/use-format';
import { PRIORITY_TONE } from '../tasks/labels';
import { NewTaskButton } from '../tasks/new-task-modal';
import { planMove } from './planning-logic';
import { usePlanningRun } from './use-planning-run';
import { Select } from '../controls';
import { TASK_DRAG_TYPE } from '../work/work-context';
import { BulkBar, type BulkMember } from '../tasks/bulk-bar';
import { useSelection } from '../tasks/use-selection';

type Drop = { id: string; pos: 'before' | 'after' } | null;

/**
 * Backlog (reference `/projects/:id/backlog`): the order is the priority. Reorder by dragging, with the handle's
 * arrow keys, or with the move buttons; every path ends in the same API call naming the neighbour the task follows.
 */
export function BacklogView({
  projectId,
  backlog,
  sprints,
  canCreate = false,
  members = [],
  canBulk = false,
}: {
  projectId: string;
  /** The caller holds `task.create` and the project is not archived. */
  canCreate?: boolean;
  backlog: Backlog;
  sprints: SprintDetail[];
  /** People a bulk edit can assign. */
  members?: BulkMember[];
  /** The caller may change tasks in bulk and the project is not archived. */
  canBulk?: boolean;
}) {
  const { run, errorText, t } = usePlanningRun();
  const tb = useTranslations('taskBulk');
  const toast = useToast();
  const f = useFormat();
  const [items, setItems] = useState<PlanningTask[]>(backlog.items);
  const [announce, setAnnounce] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const sel = useSelection(items.map((i) => i.id));
  const chosen = items.filter((i) => sel.selected.has(i.id));
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const canPlan = backlog.canPlan && !backlog.readOnly;
  const open = sprints.filter((s) => s.status !== 'closed');
  /** An empty backlog means "all planned" only when sprints hold tasks; otherwise the project has none yet. */
  const hasAnyTask = items.length > 0 || open.some((s) => s.taskCount > 0);

  const router = useRouter();
  /** Versions returned by moves still in flight: the queue reads them synchronously, before React re-renders. */
  const versions = useRef(new Map<string, number>());
  useEffect(() => {
    versions.current.clear();
    setItems(backlog.items);
  }, [backlog.items]);
  useEffect(() => {
    if (focusId) handles.current.get(focusId)?.focus();
  }, [focusId, items]);

  const versionOf = (id: string) => items.find((i) => i.id === id)?.version ?? 1;
  const total = items.reduce((a, i) => a + (i.storyPoints ?? 0), 0);

  const versionOfRef = useRef(versionOf);
  versionOfRef.current = versionOf;
  const currentVersion = (id: string) => versions.current.get(id) ?? versionOfRef.current(id);

  function patch(id: string, p: Partial<PlanningTask>) {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...p } : i)));
  }

  /** Serialized: a second move waits for the first, so the task's version is current when it is sent. */
  function move(id: string, toIndex: number) {
    const plan = planMove(items, id, toIndex);
    if (!plan) return;
    const task = items.find((i) => i.id === id) as PlanningTask;
    setItems(plan.items);
    setAnnounce(
      t('backlog.moved', {
        code: task.code,
        pos: f.num(plan.items.findIndex((i) => i.id === id) + 1),
        total: f.num(items.length),
      }),
    );
    queue.current = queue.current.then(async () => {
      const res = await moveTaskAction(projectId, {
        taskId: id,
        expectedVersion: currentVersion(id),
        sprintId: null,
        afterTaskId: plan.afterTaskId,
      });
      if (res.ok) {
        versions.current.set(id, res.data.item.version);
        patch(id, { version: res.data.item.version });
      } else {
        toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
        setItems(backlog.items);
        router.refresh();
        setAnnounce(errorText(res.error.code));
      }
    });
  }
  async function toSprint(task: PlanningTask, sprintId: string) {
    const sprint = open.find((s) => s.id === sprintId);
    if (!sprint) return;
    const last = sprint.tasks[sprint.tasks.length - 1];
    await run(
      moveTaskAction(projectId, {
        taskId: task.id,
        expectedVersion: task.version,
        sprintId,
        afterTaskId: last ? last.id : null,
      }),
      t('backlog.addedToSprint', { code: task.code, name: sprint.name }),
    );
  }

  async function commitPoints(task: PlanningTask, raw: string) {
    const value = raw.trim() === '' ? null : Number(raw);
    if (value === task.storyPoints) return;
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 21)) {
      toast(t('backlog.pointsRange'), { tone: 'red', icon: 'alert' });
      return;
    }
    const res = await setStoryPointsAction(task.id, task.version, value);
    if (res.ok) patch(task.id, { storyPoints: res.data.storyPoints, version: res.data.version });
    else {
      toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
      setItems((prev) => prev.map((i) => (i.id === task.id ? { ...i } : i)));
    }
  }

  function onHandleKey(e: KeyboardEvent, id: string, index: number) {
    if (!canPlan) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      move(id, index + (e.key === 'ArrowUp' ? -1 : 1));
      setFocusId(id);
    }
  }

  function onDragOver(e: DragEvent, id: string) {
    if (!dragId) return;
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDrop({ id, pos: e.clientY < r.top + r.height / 2 ? 'before' : 'after' });
  }
  function onDrop(e: DragEvent, id: string) {
    e.preventDefault();
    if (!dragId || !drop) return;
    const from = items.findIndex((i) => i.id === dragId);
    const slot = items.findIndex((i) => i.id === id) + (drop.pos === 'after' ? 1 : 0);
    move(dragId, from < slot ? slot - 1 : slot);
    setDragId(null);
    setDrop(null);
  }

  return (
    <div data-testid="backlog">
      <div className="page-head">
        <div>
          <p className="muted" data-testid="backlog-totals">
            {t('backlog.sub', { count: f.num(items.length), points: f.num(total) })}
          </p>
        </div>
        <div className="row wrap">
          <Link href={`/projects/${encodeURIComponent(projectId)}/sprints`} className="btn">
            <Icon name="layers" size={15} />
            {t('nav.sprints')}
          </Link>
        </div>
      </div>
      {backlog.readOnly ? (
        <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <span>
            <b>{t('readOnlyTitle')}</b> {t('readOnlyText')}
          </span>
        </div>
      ) : null}
      {canBulk && chosen.length > 0 ? (
        <BulkBar
          projectId={projectId}
          targets={chosen.map((i) => ({ id: i.id, version: i.version }))}
          members={members}
          onClear={sel.clear}
        />
      ) : null}
      <div className="grid g-main">
        <Card>
          {items.length ? (
            <ol className="pj-bl" aria-label={t('backlog.orderLabel')} data-testid="backlog-list">
              {items.map((x, i) => (
                <li
                  key={x.id}
                  className={`pj-blrow${dragId === x.id ? ' dragging' : ''}${drop?.id === x.id && dragId !== x.id ? ` drop-${drop.pos}` : ''}`}
                  data-testid="backlog-row"
                  data-code={x.code}
                  draggable={canPlan}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(TASK_DRAG_TYPE, `${x.id}|${currentVersion(x.id)}`);
                    setDragId(x.id);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDrop(null);
                  }}
                  onDragOver={(e) => onDragOver(e, x.id)}
                  onDrop={(e) => onDrop(e, x.id)}
                >
                  {canBulk ? (
                    <input
                      type="checkbox"
                      className="bulk-cb"
                      aria-label={tb('selectTask', { code: x.code })}
                      data-testid="select-row"
                      checked={sel.selected.has(x.id)}
                      onChange={(e) => sel.toggle(x.id, e.target.checked)}
                    />
                  ) : null}
                  {canPlan ? (
                    <button
                      type="button"
                      className="pj-handle"
                      data-testid="drag-handle"
                      ref={(el) => {
                        if (el) handles.current.set(x.id, el);
                        else handles.current.delete(x.id);
                      }}
                      onKeyDown={(e) => onHandleKey(e, x.id, i)}
                      onBlur={() => setFocusId((cur) => (cur === x.id ? null : cur))}
                      aria-label={t('backlog.handleLabel', {
                        code: x.code,
                        pos: f.num(i + 1),
                        total: f.num(items.length),
                      })}
                    >
                      <Icon name="drag" size={16} />
                    </button>
                  ) : null}
                  <span className="pj-rank num">{f.num(i + 1)}</span>
                  <Link className="mono pj-key" href={`/tasks/${encodeURIComponent(x.id)}`}>
                    {x.code}
                  </Link>
                  <Link className="pj-blt pj-clamp1" href={`/tasks/${encodeURIComponent(x.id)}`}>
                    {x.title}
                  </Link>
                  <Badge tone={PRIORITY_TONE[x.priority as TaskPriority] ?? 'gray'}>
                    {x.priority}
                  </Badge>
                  <input
                    type="number"
                    min={1}
                    max={21}
                    className="input pj-pts-in num"
                    defaultValue={x.storyPoints ?? ''}
                    key={`${x.id}-${x.storyPoints}`}
                    disabled={!canPlan}
                    data-testid="story-points"
                    aria-label={t('backlog.pointsLabel', { code: x.code })}
                    onBlur={(e) => void commitPoints(x, e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                  />
                  {canPlan ? (
                    <div className="pj-bl-act">
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon="arrowUp"
                        disabled={i === 0}
                        onClick={() => move(x.id, i - 1)}
                        aria-label={t('backlog.moveUp', { code: x.code })}
                        data-testid="move-up"
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        icon="arrowDown"
                        disabled={i === items.length - 1}
                        onClick={() => move(x.id, i + 1)}
                        aria-label={t('backlog.moveDown', { code: x.code })}
                        data-testid="move-down"
                      />
                      <Select
                        className="pj-xs"
                        value=""
                        placeholder={t('backlog.sprintPlaceholder')}
                        options={open.map((s) => ({ value: s.id, label: s.name }))}
                        testId="add-to-sprint"
                        aria-label={t('backlog.addToSprint', { code: x.code })}
                        onChange={(v) => v && void toSprint(x, v)}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState
              icon="check"
              title={t(hasAnyTask ? 'backlog.emptyTitle' : 'backlog.noTasksTitle')}
              description={t(hasAnyTask ? 'backlog.emptyText' : 'backlog.noTasksText')}
              action={
                canCreate ? (
                  <NewTaskButton
                    projectId={projectId}
                    defaultStatus="backlog"
                    label={t('backlog.addTask')}
                  />
                ) : undefined
              }
            />
          )}
          <div className="pl-sr" role="status" aria-live="polite" data-testid="backlog-live">
            {announce}
          </div>
        </Card>
        <div className="stack">
          {open.map((s) => (
            <Card
              key={s.id}
              className={`pj-sprint${s.status === 'active' ? ' is-active' : ''}`}
              aria-label={s.name}
            >
              <div className="row between wrap">
                <h2 className="h3">{s.name}</h2>
                <Badge tone={s.status === 'active' ? 'green' : 'blue'} dot>
                  {t(`sprints.status.${s.status}`)}
                </Badge>
              </div>
              <div className="muted pj-sub">
                {t('backlog.sprintTasks', {
                  count: f.num(s.taskCount),
                  points: f.num(s.points.planned),
                })}
              </div>
            </Card>
          ))}
          {open.length === 0 ? (
            <Card>
              <div className="hint">{t('backlog.noOpenSprints')}</div>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
