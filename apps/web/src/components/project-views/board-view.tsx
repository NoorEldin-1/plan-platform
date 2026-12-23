'use client';

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { TASK_STATUSES } from '@plan/validation';
import { Badge, Button, Field, Icon, Modal, Textarea, useToast } from '@plan/ui';
import { getTaskMovesAction, type TaskMoves } from '../../app/(shell)/projects/[id]/views-actions';
import { submitTaskAction, transitionTaskAction } from '../../app/(shell)/tasks/workflow-actions';
import type { TaskStatus, TaskSummary } from '../../lib/api/tasks';
import { FormModal } from '../organization/form-modal';
import { STATUS_TONE } from '../tasks/labels';
import { NewTaskModal } from '../tasks/new-task-modal';
import { useWorkStage } from '../work/work-context';
import { stageForNewTask } from '../work/work-logic';
import { TasksEmpty } from './tasks-empty';
import { Assignees, DueLabel, PriorityBadge, taskHref } from './task-bits';

type CreateStatus = 'backlog' | 'todo';
const isCreateStatus = (s: TaskStatus): s is CreateStatus => s === 'backlog' || s === 'todo';

type MoveVerdict =
  { ok: true; reasonRequired: boolean; submit?: boolean } | { ok: false; reason: string };

/** The stage of the side rail under the pointer at the end of a drag, if any. */
function stageUnder(e: DragEndEvent): string | null {
  const a = e.activatorEvent as Partial<PointerEvent & TouchEvent>;
  const start = a.touches?.[0] ?? a;
  if (start.clientX === undefined || start.clientY === undefined) return null;
  for (const el of document.elementsFromPoint(
    start.clientX + e.delta.x,
    start.clientY + e.delta.y,
  )) {
    const hit = el.closest<HTMLElement>('[data-stage-drop]');
    if (hit) return hit.dataset.stageDrop ?? null;
  }
  return null;
}

const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

/**
 * Kanban board of a project's tasks (reference `/projects/:id/board`). A move, by pointer, touch or keyboard, is
 * ONE call to `POST /tasks/:id/transitions` with the task's current version, so approval gates, reviewer rules
 * (`TASK_SELF_REVIEW`) and optimistic concurrency are decided by the API exactly as on the task page. The moves a
 * person may make come from `GET /tasks/:id/workflow`; the others are disabled and say why.
 */
/** Whoever may start the review of handed-in work may complete it in one move: the review starts on the way. */
const completesAtOnce = (from: TaskStatus, to: TaskStatus, moves: TaskMoves | null): boolean =>
  from === 'submitted' &&
  to === 'completed' &&
  !moves?.approvalRequired &&
  Boolean(moves?.transitions.some((m) => m.to === 'in_review'));

export function BoardView({
  tasks: initial,
  today,
  hideEmptyDefault = false,
  projectId,
  totalCount,
  canCreate,
}: {
  tasks: TaskSummary[];
  today: string;
  projectId: string;
  /** Tasks of the project before any filter: tells "no tasks yet" from "the filter hides them all". */
  totalCount: number;
  canCreate: boolean;
  hideEmptyDefault?: boolean;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const tw = useTranslations('taskWorkflow');
  const router = useRouter();
  const toast = useToast();
  const { assign } = useWorkStage();
  const [tasks, setTasks] = useState(initial);
  const [hideEmpty, setHideEmpty] = useState(hideEmptyDefault);
  const [announcement, setAnnouncement] = useState('');
  const [dragged, setDragged] = useState<TaskSummary | null>(null);
  const [verdicts, setVerdicts] = useState<Map<TaskStatus, MoveVerdict> | null>(null);
  const [menuFor, setMenuFor] = useState<TaskSummary | null>(null);
  const [reasonFor, setReasonFor] = useState<{
    task: TaskSummary;
    to: TaskStatus;
    submit?: boolean | undefined;
  } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [createIn, setCreateIn] = useState<CreateStatus | null>(null);
  const cache = useRef(new Map<string, Promise<TaskMoves | null>>());
  const columnsRef = useRef<HTMLDivElement>(null);

  // A server refresh (filters, a stale-version conflict) hands us fresh rows: they win over local state.
  useEffect(() => {
    setTasks(initial);
    cache.current.clear();
  }, [initial]);
  useEffect(() => {
    if (!focusId) return;
    columnsRef.current
      ?.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(focusId)}"]`)
      ?.focus();
    setFocusId(null);
  }, [focusId, tasks]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  );

  const errorText = (code: string) =>
    tw.has(`errors.${code}`) ? tw(`errors.${code}`) : tw('errors.generic');

  const columns = useMemo(
    () => TASK_STATUSES.filter((s) => !hideEmpty || tasks.some((x) => x.status === s)),
    [hideEmpty, tasks],
  );

  /** The caller's moves for one task, fetched once per task and kept until the board refreshes. */
  const loadMoves = useCallback((task: TaskSummary): Promise<TaskMoves | null> => {
    const hit = cache.current.get(task.id);
    if (hit) return hit;
    const p = getTaskMovesAction(task.id).then((r) => (r.ok ? r.data : null));
    cache.current.set(task.id, p);
    void p.then((v) => {
      if (!v && cache.current.get(task.id) === p) cache.current.delete(task.id);
    });
    return p;
  }, []);

  const verdictFor = useCallback(
    (task: TaskSummary, moves: TaskMoves, to: TaskStatus): MoveVerdict => {
      if (to === task.status) return { ok: false, reason: t('board.sameColumn') };
      if (task.readOnly) return { ok: false, reason: t('board.readOnly') };
      if (completesAtOnce(task.status, to, moves)) return { ok: true, reasonRequired: false };
      const m = moves.transitions.find((x) => x.to === to);
      if (!m)
        return { ok: false, reason: t('board.notAllowed', { from: ts(task.status), to: ts(to) }) };
      if (m.channel === 'submit') return { ok: true, reasonRequired: true, submit: true };
      return { ok: true, reasonRequired: m.reasonRequired };
    },
    [t, ts],
  );

  /** Sends the move. Returns an error message, or null once the API accepted it. */
  async function perform(
    task: TaskSummary,
    to: TaskStatus,
    reason?: string,
  ): Promise<string | null> {
    const moves = await loadMoves(task);
    let version = moves?.version ?? task.version;
    let from = task.status;
    setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, status: to } : x)));
    const submits = moves?.transitions.find((m) => m.to === to)?.channel === 'submit';
    const text = reason?.trim();
    if (completesAtOnce(from, to, moves)) {
      const started = await transitionTaskAction(task.id, {
        to: 'in_review',
        expectedVersion: version,
      });
      if (started.ok) {
        from = 'in_review'; // where the card goes if completing it is refused
        version = started.data.entry.taskVersion;
      } else {
        cache.current.delete(task.id);
        setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, status: from } : x)));
        if (started.error.code === 'STALE_VERSION') router.refresh();
        return errorText(started.error.code);
      }
    }
    const res = submits
      ? await submitTaskAction(task.id, {
          expectedVersion: version,
          ...(text ? { note: text } : {}),
          fileIds: [],
        })
      : await transitionTaskAction(task.id, {
          to,
          expectedVersion: version,
          ...(text ? { reason: text } : {}),
        });
    cache.current.delete(task.id);
    if (!res.ok) {
      setTasks((prev) => prev.map((x) => (x.id === task.id ? { ...x, status: from, version } : x)));
      if (res.error.code === 'STALE_VERSION') router.refresh();
      return errorText(res.error.code);
    }
    setTasks((prev) =>
      prev.map((x) =>
        x.id === task.id
          ? {
              ...x,
              status: to,
              version: 'entry' in res.data ? res.data.entry.taskVersion : version + 1,
            }
          : x,
      ),
    );
    return null;
  }

  /** The one entry point for pointer, touch and keyboard moves. */
  async function attempt(task: TaskSummary, to: TaskStatus) {
    if (to === task.status) return;
    const moves = await loadMoves(task);
    if (!moves) {
      setAnnouncement(t('board.loadFailed', { code: task.code }));
      toast(t('board.loadFailed', { code: task.code }), { tone: 'red', icon: 'alert' });
      return;
    }
    const v = verdictFor(task, moves, to);
    if (!v.ok) {
      setAnnouncement(`${task.code}: ${v.reason}`);
      toast(v.reason, { tone: 'amber', icon: 'lock' });
      setFocusId(task.id);
      return;
    }
    if (v.reasonRequired) {
      setReasonFor({ task, to, submit: v.submit });
      return;
    }
    const error = await perform(task, to);
    done(task, to, error);
  }

  function done(task: TaskSummary, to: TaskStatus, error: string | null) {
    if (error) {
      setAnnouncement(t('board.moveFailed', { code: task.code, error }));
      toast(error, { tone: 'red', icon: 'alert' });
    } else {
      const text = t('board.moved', { code: task.code, status: ts(to) });
      setAnnouncement(text);
      toast(text, { tone: 'green', icon: 'check' });
    }
    setFocusId(task.id);
  }

  function onDragStart(e: DragStartEvent) {
    const task = (e.active.data.current as { task: TaskSummary } | undefined)?.task;
    if (!task) return;
    setDragged(task);
    setVerdicts(null);
    setAnnouncement(t('board.pickedUp', { code: task.code, status: ts(task.status) }));
    void loadMoves(task).then((moves) => {
      if (!moves) return;
      setVerdicts(new Map(TASK_STATUSES.map((s) => [s, verdictFor(task, moves, s)])));
    });
  }
  function onDragEnd(e: DragEndEvent) {
    const task = dragged;
    setDragged(null);
    setVerdicts(null);
    const stage = task && assign ? stageUnder(e) : null;
    if (task && assign && stage) {
      const next = stageForNewTask(stage);
      if (next !== (task.stageCode ?? null)) void assign(task, next);
      return;
    }
    const to = e.over?.id as TaskStatus | undefined;
    if (!task || !to) {
      if (task) setAnnouncement(t('board.dropCancelled', { code: task.code }));
      return;
    }
    void attempt(task, to);
  }
  function onDragCancel() {
    if (dragged) setAnnouncement(t('board.dropCancelled', { code: dragged.code }));
    setDragged(null);
    setVerdicts(null);
  }

  function onCardKey(e: KeyboardEvent<HTMLElement>, task: TaskSummary) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      setMenuFor(task);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      router.push(taskHref(task.id));
    } else if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const rtl = document.documentElement.dir === 'rtl';
      const dir = (e.key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
      const next = columns[columns.indexOf(task.status) + dir];
      if (next) void attempt(task, next);
    }
  }

  const accessibility = useMemo(
    () => ({
      screenReaderInstructions: { draggable: t('board.dragInstructions') },
      announcements: {
        onDragStart: () => undefined,
        onDragOver: ({ over }: { over: { id: string | number } | null }) =>
          over ? t('board.over', { status: ts(over.id as TaskStatus) }) : undefined,
        onDragEnd: () => undefined,
        onDragCancel: () => undefined,
      },
    }),
    [t, ts],
  );

  if (tasks.length === 0) {
    return (
      <TasksEmpty
        projectId={projectId}
        totalCount={totalCount}
        canCreate={canCreate}
        icon="kanban"
        testId="board-empty"
      />
    );
  }

  return (
    <>
      <div className="pv-boardbar">
        <button
          type="button"
          className="chip"
          aria-pressed={hideEmpty}
          data-testid="hide-empty"
          onClick={() => setHideEmpty((v) => !v)}
        >
          <Icon name="eye" size={13} />
          {t('board.hideEmpty')}
        </button>
      </div>
      <div className="sr-only" role="status" aria-live="polite" data-testid="board-live">
        {announcement}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        accessibility={accessibility}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
      >
        <div className="pj-boardwrap">
          <div
            ref={columnsRef}
            className="board pj-board"
            role="list"
            aria-label={t('board.label')}
            data-testid="board"
          >
            {columns.map((s) => (
              <BoardColumn
                key={s}
                status={s}
                tasks={tasks.filter((x) => x.status === s)}
                verdict={dragged ? (verdicts?.get(s) ?? null) : null}
                dragging={dragged !== null}
                source={dragged?.status === s}
                today={today}
                onMenu={setMenuFor}
                onKey={onCardKey}
                onAdd={canCreate && isCreateStatus(s) ? () => setCreateIn(s) : undefined}
              />
            ))}
          </div>
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged ? (
            <div className="task-card pj-card pv-overlay" aria-hidden="true">
              <CardBody task={dragged} today={today} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      <p className="hint pj-kbdhint" data-testid="board-hint">
        <span className="kbd">M</span> {t('board.hintMove')} · <span className="kbd">Shift</span>+
        <span className="kbd">←/→</span> {t('board.hintStep')} · <span className="kbd">Enter</span>{' '}
        {t('board.hintOpen')}
      </p>

      {createIn ? (
        <NewTaskModal
          projectId={projectId}
          defaultStatus={createIn}
          onClose={() => setCreateIn(null)}
        />
      ) : null}
      {menuFor ? (
        <MoveDialog
          task={menuFor}
          loadMoves={loadMoves}
          verdictFor={verdictFor}
          onClose={() => {
            setFocusId(menuFor.id);
            setMenuFor(null);
          }}
          onPick={(to) => {
            const task = menuFor;
            setMenuFor(null);
            void attempt(task, to);
          }}
          onRefused={(task, reason) => setAnnouncement(`${task.code}: ${reason}`)}
        />
      ) : null}
      {reasonFor ? (
        <ReasonDialog
          task={reasonFor.task}
          to={reasonFor.to}
          submit={reasonFor.submit}
          onClose={() => {
            setFocusId(reasonFor.task.id);
            setReasonFor(null);
          }}
          onSubmit={async (reason) => {
            const error = await perform(reasonFor.task, reasonFor.to, reason);
            done(reasonFor.task, reasonFor.to, error);
            return error;
          }}
        />
      ) : null}
    </>
  );
}

function BoardColumn({
  status,
  tasks,
  verdict,
  dragging,
  source,
  today,
  onMenu,
  onKey,
  onAdd,
}: {
  status: TaskStatus;
  tasks: TaskSummary[];
  verdict: MoveVerdict | null;
  dragging: boolean;
  source: boolean;
  today: string;
  onMenu: (t: TaskSummary) => void;
  onKey: (e: KeyboardEvent<HTMLElement>, t: TaskSummary) => void;
  /** Quick-add into this column; absent when the caller may not create or the status is not creatable. */
  onAdd: (() => void) | undefined;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const legal = verdict?.ok === true;
  const illegal = dragging && !source && verdict?.ok === false;
  return (
    <section
      ref={setNodeRef}
      role="listitem"
      className={`column pj-col${isOver && legal ? ' drop' : ''}${legal ? ' pj-legal' : ''}${illegal ? ' pj-illegal' : ''}`}
      data-testid="board-column"
      data-status={status}
      data-drop-state={
        dragging && !source
          ? verdict
            ? verdict.ok
              ? 'allowed'
              : 'refused'
            : 'loading'
          : undefined
      }
      aria-label={t('board.columnLabel', { status: ts(status), count: tasks.length })}
    >
      <div className="column-head">
        <span className="row gap-sm">
          <Badge tone={STATUS_TONE[status]} dot>
            {ts(status)}
          </Badge>
          <span className="pj-count num" data-testid="column-count">
            {tasks.length}
          </span>
        </span>
        {onAdd ? (
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="plus"
            aria-label={t('create.addIn', { status: ts(status) })}
            data-testid="column-add"
            onClick={onAdd}
          />
        ) : null}
      </div>
      <div className="pj-cards">
        {tasks.length === 0 ? <div className="pj-colempty">{t('board.dropHere')}</div> : null}
        {tasks.map((task) => (
          <BoardCard key={task.id} task={task} today={today} onMenu={onMenu} onKey={onKey} />
        ))}
      </div>
    </section>
  );
}

function CardBody({ task, today }: { task: TaskSummary; today: string }) {
  return (
    <>
      <div className="row between">
        <span className="pj-key mono">{task.code}</span>
      </div>
      <span className="pj-ct">{task.title}</span>
      <div className="row wrap gap-sm">
        <PriorityBadge priority={task.priority} />
        {task.tags.slice(0, 2).map((x) => (
          <span key={x} className="tag">
            {x}
          </span>
        ))}
      </div>
      <div className="row between pj-cf">
        <Assignees people={task.assignees} />
        <DueLabel task={task} today={today} />
      </div>
    </>
  );
}

function BoardCard({
  task,
  today,
  onMenu,
  onKey,
}: {
  task: TaskSummary;
  today: string;
  onMenu: (t: TaskSummary) => void;
  onKey: (e: KeyboardEvent<HTMLElement>, t: TaskSummary) => void;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: task.id,
    data: { task },
    disabled: task.readOnly,
  });
  return (
    <article
      ref={setNodeRef}
      {...listeners}
      tabIndex={0}
      className={`task-card pj-card${task.status === 'blocked' ? ' is-blocked' : ''}${isDragging ? ' dragging' : ''}`}
      data-testid="board-card"
      data-card-id={task.id}
      data-code={task.code}
      aria-label={`${task.code} ${task.title}, ${ts(task.status)}. ${t('board.cardHint')}`}
      onKeyDown={(e) => onKey(e, task)}
    >
      <div className="row between">
        <Link href={taskHref(task.id)} className="pj-key mono">
          {task.code}
        </Link>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="more"
          className="pj-move"
          aria-haspopup="dialog"
          aria-label={`${t('board.moveTo')} ${task.code}`}
          data-testid="move-button"
          onClick={() => onMenu(task)}
        />
      </div>
      <Link href={taskHref(task.id)} className="pj-ct">
        {task.title}
      </Link>
      <div className="row wrap gap-sm">
        <PriorityBadge priority={task.priority} />
        {task.tags.slice(0, 2).map((x) => (
          <span key={x} className="tag">
            {x}
          </span>
        ))}
        {task.subtasks.total > 0 ? (
          <span className="badge" title={t('board.subtasks')}>
            <Icon name="layers" size={11} />
            {task.subtasks.completed}/{task.subtasks.total}
          </span>
        ) : null}
      </div>
      <div className="row between pj-cf">
        <Assignees people={task.assignees} />
        <DueLabel task={task} today={today} />
      </div>
    </article>
  );
}

/** "Move to…": the keyboard and screen-reader alternative to dragging. Disallowed targets are listed with the reason. */
function MoveDialog({
  task,
  loadMoves,
  verdictFor,
  onClose,
  onPick,
  onRefused,
}: {
  task: TaskSummary;
  loadMoves: (t: TaskSummary) => Promise<TaskMoves | null>;
  verdictFor: (t: TaskSummary, m: TaskMoves, to: TaskStatus) => MoveVerdict;
  onClose: () => void;
  onPick: (to: TaskStatus) => void;
  onRefused: (t: TaskSummary, reason: string) => void;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const [moves, setMoves] = useState<TaskMoves | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadMoves(task).then((m) => live && setMoves(m));
    return () => {
      live = false;
    };
  }, [loadMoves, task]);
  return (
    <Modal open title={`${t('board.moveTo')} · ${task.code}`} onClose={onClose} width="420px">
      <div data-testid="move-dialog">
        <p className="muted pj-sub">{task.title}</p>
        {moves === undefined ? (
          <p role="status">{t('board.loadingMoves')}</p>
        ) : moves === null ? (
          <p role="alert">{t('board.loadFailed', { code: task.code })}</p>
        ) : (
          <ul className="pv-moves">
            {TASK_STATUSES.map((s) => {
              const v = verdictFor(task, moves, s);
              const current = s === task.status;
              const why = !v.ok && !current ? v.reason : null;
              return (
                <li key={s}>
                  <button
                    type="button"
                    className="pv-move"
                    aria-disabled={!v.ok || undefined}
                    aria-current={current ? 'true' : undefined}
                    aria-describedby={why ? `pv-why-${s}` : undefined}
                    data-testid={`move-to-${s}`}
                    data-allowed={v.ok}
                    onClick={() => {
                      if (v.ok) onPick(s);
                      else if (!current) onRefused(task, v.reason);
                    }}
                  >
                    <Badge tone={STATUS_TONE[s]} dot>
                      {ts(s)}
                    </Badge>
                    {current ? <span className="muted">{t('board.current')}</span> : null}
                    {v.ok && v.reasonRequired ? (
                      <span className="muted">
                        {t(v.submit ? 'board.needsNote' : 'board.needsReason')}
                      </span>
                    ) : null}
                  </button>
                  {why ? (
                    <span id={`pv-why-${s}`} className="pv-why muted">
                      {why}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function ReasonDialog({
  task,
  to,
  submit,
  onClose,
  onSubmit,
}: {
  task: TaskSummary;
  to: TaskStatus;
  /** Handing the work in: the text is the note for the reviewer. */
  submit?: boolean | undefined;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<string | null>;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const [reason, setReason] = useState('');
  return (
    <FormModal
      title={t('board.reasonTitle', { code: task.code, status: ts(to) })}
      submitLabel={t(submit ? 'board.confirmSubmit' : 'board.confirmMove')}
      valid={reason.trim().length > 0}
      onClose={onClose}
      onSubmit={() => onSubmit(reason)}
    >
      <Field
        label={t(submit ? 'board.noteLabel' : 'board.reasonLabel')}
        hint={submit ? t('board.noteHint') : undefined}
        required
      >
        <Textarea
          rows={3}
          maxLength={2000}
          value={reason}
          data-testid="move-reason"
          onChange={(e) => setReason(e.target.value)}
        />
      </Field>
    </FormModal>
  );
}
