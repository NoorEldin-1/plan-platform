'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Avatar, Badge, Button, Card, Icon, Input, Progress, Textarea, useToast } from '@plan/ui';
import {
  addChecklistItemAction,
  createSubtaskAction,
  deleteChecklistItemAction,
  updateChecklistItemAction,
  updateTaskAction,
} from '../../app/(shell)/tasks/actions';
import type { ActionResult } from '../../lib/api/org';
import type { TaskDetail, TaskPerson, UpdateTaskBody } from '../../lib/api/tasks';
import { TaskManageButtons } from './task-manage';
import { TaskSyncProvider, useTaskSync } from './task-sync';
import { useFormat } from '../../lib/use-format';
import { PRIORITIES, PRIORITY_TONE, STATUS_TONE, formatMinutes } from './labels';
import { DatePicker, Select } from '../controls';

interface Member {
  membershipId: string;
  displayName: string;
}

/** The "Details" surface of a task (reference `/tasks/:id`): header, description, criteria, checklist, subtasks, properties. */
export function TaskDetailView(props: DetailProps) {
  return (
    <TaskSyncProvider>
      <TaskDetailInner {...props} />
    </TaskSyncProvider>
  );
}

interface DetailProps {
  task: TaskDetail;
  members: Member[];
  /** The stages of the project's procedure; empty when it follows none. */
  stages?: { value: string; label: string }[];
  /** The phases of the project's plan. */
  phases?: { value: string; label: string }[];
  /** The state machine panel (task 2.3): status control, submissions, history. */
  workflow?: ReactNode;
}

function TaskDetailInner({ task, members, stages = [], phases = [], workflow }: DetailProps) {
  const t = useTranslations('tasks');
  const toast = useToast();
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const [stale, setStale] = useState<{ current: number; by: string | null } | null>(null);
  const [saving, setBusy] = useState(false);
  // The task re-renders from the server after a save; keep the form locked until the new version has arrived, so a
  // second edit cannot be sent with the old expectedVersion (which would raise a false conflict).
  const { refreshing, refresh } = useTaskSync();
  const busy = saving || refreshing;
  const [editingTitle, setEditingTitle] = useState(false);
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [editingProps, setEditingProps] = useState(false);

  const canEdit = task.capabilities.update && !task.readOnly && !stale;
  const canAssign = task.capabilities.assign && !task.readOnly && !stale;
  const projectName = ar && task.project.titleAr ? task.project.titleAr : task.project.title;

  function errorText(code: string): string {
    return t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
  }

  /** Runs a mutation: toasts failures, shows the conflict banner on a stale version, refreshes on success. */
  async function exec<T>(action: Promise<ActionResult<T>>, success?: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await action;
      if (res.ok) {
        if (success) toast(success, { tone: 'green', icon: 'check' });
        refresh();
        return true;
      }
      if (res.error.code === 'STALE_VERSION') {
        const d = res.error.details as
          { currentVersion?: number; updatedBy?: { displayName?: string } | null } | undefined;
        setStale({
          current: d?.currentVersion ?? task.version + 1,
          by: d?.updatedBy?.displayName ?? null,
        });
      } else {
        toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
        if (res.error.code === 'PROJECT_ARCHIVED') refresh();
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  const update = (body: Omit<UpdateTaskBody, 'expectedVersion'>, success = t('saved')) =>
    exec(updateTaskAction(task.id, { ...body, expectedVersion: task.version }), success);

  async function saveTitle(e: FormEvent) {
    e.preventDefault();
    const next = title.trim();
    if (!next || next === task.title) {
      setTitle(task.title);
      setEditingTitle(false);
      return;
    }
    if (await update({ title: next })) setEditingTitle(false);
  }

  const criteriaDone = task.acceptanceCriteria.filter((c) => c.done).length;
  const people = (list: TaskPerson[]) =>
    list.length ? (
      list.map((p) => (
        <span key={p.membershipId} className="row gap-sm">
          <Avatar name={p.displayName} size="sm" decorative />
          {p.displayName}
        </span>
      ))
    ) : (
      <span className="muted">{t('props.unassigned')}</span>
    );

  return (
    <div data-testid="task-detail">
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link href="/projects">{t('crumbs.projects')}</Link>
            <Icon name="chevRight" size={12} className="flip" />
            <Link href={`/projects/${task.project.id}/overview`}>{projectName}</Link>
            {task.parent ? (
              <>
                <Icon name="chevRight" size={12} className="flip" />
                <Link href={`/tasks/${task.parent.id}`}>{task.parent.code}</Link>
              </>
            ) : null}
            <Icon name="chevRight" size={12} className="flip" />
            <span className="mono">{task.code}</span>
          </div>
          <div className="row wrap gap-sm" style={{ marginBottom: 8 }}>
            <span className="pj-code mono" data-testid="task-code">
              {task.code}
            </span>
            <Badge tone={STATUS_TONE[task.status]} dot data-testid="task-status">
              {t(`status.${task.status}`)}
            </Badge>
            <Badge tone={PRIORITY_TONE[task.priority]} data-testid="task-priority">
              {t(`priority.${task.priority}`)}
            </Badge>
            {task.overdue ? <Badge tone="red">{t('overdue')}</Badge> : null}
            {task.readOnly ? (
              <Badge data-testid="task-readonly">
                <Icon name="lock" size={11} /> {t('readOnly')}
              </Badge>
            ) : null}
          </div>
          {editingTitle ? (
            <form className="row gap-sm" onSubmit={(e) => void saveTitle(e)}>
              <Input
                aria-label={t('editTitle')}
                value={title}
                maxLength={300}
                autoFocus
                onChange={(e) => setTitle(e.target.value)}
                data-testid="task-title-input"
              />
              <Button type="submit" variant="dark" size="sm" disabled={busy}>
                {t('save')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setTitle(task.title);
                  setEditingTitle(false);
                }}
              >
                {t('cancel')}
              </Button>
            </form>
          ) : (
            <h1 className="pj-title" data-testid="task-title">
              {task.title}
              {canEdit ? (
                <Button
                  iconOnly
                  variant="ghost"
                  size="sm"
                  icon="edit"
                  aria-label={t('editTitle')}
                  data-testid="task-title-edit"
                  onClick={() => setEditingTitle(true)}
                />
              ) : null}
            </h1>
          )}
        </div>
        {task.capabilities.delete && !task.readOnly && !stale ? (
          <TaskManageButtons task={task} members={members} stages={stages} phases={phases} />
        ) : null}
      </div>

      {stale ? (
        <div className="banner danger mb" role="alert" data-testid="stale-banner">
          <Icon name="alert" size={18} />
          <div style={{ flex: 1 }}>
            <b>{t('stale.title')}</b>
            <div>
              {t('stale.text', {
                by: stale.by ?? t('stale.someone'),
                base: task.version,
                current: stale.current,
              })}
            </div>
          </div>
          <Button
            size="sm"
            variant="dark"
            data-testid="stale-refresh"
            onClick={() => {
              setStale(null);
              refresh();
            }}
          >
            {t('stale.refresh')}
          </Button>
        </div>
      ) : null}

      {task.readOnly ? (
        <div className="banner mb" role="status" data-testid="readonly-banner">
          <Icon name="lock" size={16} />
          <div>{t('readOnlyText')}</div>
        </div>
      ) : null}

      {workflow}

      <div className="pj-task">
        <div className="pj-main">
          <div className="stack pj-tabbody">
            <Card>
              <div className="card-head">
                <div>
                  <h2 className="h3">{t('description.title')}</h2>
                  <div className="sub">{t('description.sub')}</div>
                </div>
                {canEdit ? (
                  <div className="row gap-sm">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || description === (task.description ?? '')}
                      onClick={() => setDescription(task.description ?? '')}
                    >
                      {t('discard')}
                    </Button>
                    <Button
                      size="sm"
                      variant="dark"
                      data-testid="description-save"
                      disabled={busy || description === (task.description ?? '')}
                      onClick={() => void update({ description: description.trim() || null })}
                    >
                      {t('description.save')}
                    </Button>
                  </div>
                ) : null}
              </div>
              {canEdit ? (
                <Textarea
                  aria-label={t('description.title')}
                  rows={5}
                  maxLength={20000}
                  value={description}
                  data-testid="description-input"
                  onChange={(e) => setDescription(e.target.value)}
                />
              ) : task.description ? (
                <p className="pj-rich" data-testid="description-text">
                  {task.description}
                </p>
              ) : (
                <div className="hint">{t('description.none')}</div>
              )}
            </Card>

            <Card>
              <div className="card-head">
                <div>
                  <h2 className="h3">{t('criteria.title')}</h2>
                  <div className="sub">{t('criteria.sub')}</div>
                </div>
                {task.acceptanceCriteria.length ? (
                  <Badge tone={criteriaDone === task.acceptanceCriteria.length ? 'green' : 'gray'}>
                    {f.num(criteriaDone)}/{f.num(task.acceptanceCriteria.length)}
                  </Badge>
                ) : null}
              </div>
              {task.acceptanceCriteria.length ? (
                <div className="col" style={{ gap: 4 }} data-testid="criteria-list">
                  {task.acceptanceCriteria.map((c) => (
                    <label key={c.id} className="x-check pj-row-check">
                      <input
                        type="checkbox"
                        checked={c.done}
                        disabled={!canEdit || busy}
                        onChange={(e) =>
                          void update({
                            acceptanceCriteria: task.acceptanceCriteria.map((x) =>
                              x.id === c.id ? { ...x, done: e.target.checked } : x,
                            ),
                          })
                        }
                      />{' '}
                      <span className={c.done ? 'pj-done' : undefined}>{c.text}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="hint">{t('criteria.none')}</div>
              )}
              {canEdit ? (
                <AddForm
                  label={t('criteria.add')}
                  placeholder={t('criteria.placeholder')}
                  testId="criteria-add"
                  busy={busy}
                  onAdd={(text) =>
                    update({ acceptanceCriteria: [...task.acceptanceCriteria, { text }] })
                  }
                />
              ) : null}
            </Card>

            <Card>
              <div className="card-head">
                <div>
                  <h2 className="h3">{t('checklist.title')}</h2>
                  <div className="sub">{t('checklist.sub')}</div>
                </div>
                {task.checklistItems.length ? (
                  <Badge data-testid="checklist-count">
                    {f.num(task.checklist.done)}/{f.num(task.checklist.total)}
                  </Badge>
                ) : null}
              </div>
              {task.checklistItems.length ? (
                <Progress
                  value={task.checklist.total ? task.checklist.done / task.checklist.total : 0}
                  label={t('checklist.title')}
                />
              ) : null}
              <div className="col" style={{ gap: 4, marginTop: 10 }} data-testid="checklist-list">
                {task.checklistItems.map((i) => (
                  <div key={i.id} className="row between">
                    <label className="x-check pj-row-check">
                      <input
                        type="checkbox"
                        checked={i.done}
                        disabled={!canEdit || busy}
                        onChange={(e) =>
                          void exec(
                            updateChecklistItemAction(task.id, i.id, { done: e.target.checked }),
                          )
                        }
                      />{' '}
                      <span className={i.done ? 'pj-done' : undefined}>{i.text}</span>
                    </label>
                    {canEdit ? (
                      <Button
                        iconOnly
                        variant="ghost"
                        size="sm"
                        icon="x"
                        aria-label={t('checklist.remove', { text: i.text })}
                        disabled={busy}
                        onClick={() => void exec(deleteChecklistItemAction(task.id, i.id))}
                      />
                    ) : null}
                  </div>
                ))}
                {task.checklistItems.length === 0 ? (
                  <div className="hint">{t('checklist.none')}</div>
                ) : null}
              </div>
              {canEdit ? (
                <AddForm
                  label={t('checklist.add')}
                  placeholder={t('checklist.placeholder')}
                  testId="checklist-add"
                  busy={busy}
                  onAdd={(text) => exec(addChecklistItemAction(task.id, text))}
                />
              ) : null}
            </Card>

            <Card>
              <div className="card-head">
                <div>
                  <h2 className="h3">{t('subtasks.title')}</h2>
                  <div className="sub">{t('subtasks.sub')}</div>
                </div>
                {task.subtaskList.length ? (
                  <Badge>
                    {f.num(task.subtasks.completed)}/{f.num(task.subtasks.total)}
                  </Badge>
                ) : null}
              </div>
              <div data-testid="subtask-list">
                {task.subtaskList.map((k) => (
                  <Link key={k.id} href={`/tasks/${k.id}`} className="pj-issue">
                    <span className="mono">{k.code}</span>
                    <span className="pj-clamp1" style={{ flex: 1 }}>
                      {k.title}
                    </span>
                    <Badge tone={STATUS_TONE[k.status]} dot>
                      {t(`status.${k.status}`)}
                    </Badge>
                  </Link>
                ))}
                {task.subtaskList.length === 0 ? (
                  <div className="hint">{t('subtasks.none')}</div>
                ) : null}
              </div>
              {canEdit && !task.parentId ? (
                <AddForm
                  label={t('subtasks.add')}
                  placeholder={t('subtasks.placeholder')}
                  testId="subtask-add"
                  busy={busy}
                  onAdd={(text) => exec(createSubtaskAction(task.projectId, task.id, text))}
                />
              ) : null}
            </Card>
          </div>
        </div>

        <aside className="pj-side" aria-label={t('props.title')}>
          <Card className="pj-props" data-testid="task-props">
            <PropRow label={t('props.status')}>
              <Badge tone={STATUS_TONE[task.status]} dot>
                {t(`status.${task.status}`)}
              </Badge>
            </PropRow>
            <PropRow label={t('props.assignees')}>
              <div className="col" style={{ gap: 4 }} data-testid="prop-assignees">
                {people(task.assignees)}
              </div>
            </PropRow>
            <PropRow label={t('props.reviewer')}>
              {task.reviewer ? people([task.reviewer]) : <span className="muted">—</span>}
            </PropRow>
            <PropRow label={t('props.approver')}>
              {task.approver ? (
                people([task.approver])
              ) : (
                <span className="muted">{t('props.none')}</span>
              )}
            </PropRow>
            <PropRow label={t('props.priority')}>
              <Badge tone={PRIORITY_TONE[task.priority]}>{t(`priority.${task.priority}`)}</Badge>
            </PropRow>
            <PropRow label={t('props.dates')}>
              <span data-testid="prop-dates">
                {task.startDate ? f.date(task.startDate) : '—'} →{' '}
                <span className={task.overdue ? 'pj-red' : undefined}>
                  {task.dueDate ? f.date(task.dueDate) : '—'}
                </span>
              </span>
            </PropRow>
            <PropRow label={t('props.estimate')}>
              {task.estimateMinutes !== null ? formatMinutes(task.estimateMinutes) : '—'}
            </PropRow>
            {task.stageCode ? (
              <PropRow label={t('props.stage')}>
                <span data-testid="prop-stage">
                  {task.stageCode}
                  {task.buildTrack ? ` · ${task.buildTrack}` : ''}
                </span>
              </PropRow>
            ) : null}
            <PropRow label={t('props.tags')}>
              <span data-testid="prop-tags">
                {task.tags.length ? (
                  task.tags.map((tag) => (
                    <span key={tag} className="tag">
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="muted">—</span>
                )}
              </span>
            </PropRow>
            {task.customFieldDefinitions.map((d) => {
              const v = task.customFields[d.key];
              const label = ar && d.labelAr ? d.labelAr : d.label;
              const shown =
                v === undefined
                  ? '—'
                  : typeof v === 'boolean'
                    ? v
                      ? t('props.yes')
                      : t('props.no')
                    : d.type === 'select'
                      ? (d.options.find((o) => o.value === v)?.[ar ? 'labelAr' : 'label'] ??
                        d.options.find((o) => o.value === v)?.label ??
                        String(v))
                      : d.type === 'date'
                        ? f.date(String(v))
                        : String(v);
              return (
                <PropRow key={d.key} label={label}>
                  <span data-testid={`prop-cf-${d.key}`}>{shown}</span>
                </PropRow>
              );
            })}
            <PropRow label={t('props.version')}>
              <span>
                <b className="mono" data-testid="task-version">
                  v{task.version}
                </b>
              </span>
            </PropRow>
            {canEdit || canAssign ? (
              <div style={{ paddingBlock: 10 }}>
                <Button
                  size="sm"
                  data-testid="props-edit"
                  onClick={() => setEditingProps((v) => !v)}
                  aria-expanded={editingProps}
                >
                  {t('props.edit')}
                </Button>
              </div>
            ) : null}
          </Card>

          {editingProps ? (
            <PropsEditor
              task={task}
              members={members}
              stages={stages}
              canEdit={canEdit}
              canAssign={canAssign}
              busy={busy}
              onSave={async (body) => {
                if (await update(body)) setEditingProps(false);
              }}
              errorText={(code) => errorText(code)}
            />
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function PropRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pj-srow">
      <span className="muted">{label}</span>
      <div style={{ minWidth: 0 }}>{children}</div>
      <span />
    </div>
  );
}

function AddForm({
  label,
  placeholder,
  testId,
  busy,
  onAdd,
}: {
  label: string;
  placeholder: string;
  testId: string;
  busy: boolean;
  onAdd: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    if (await onAdd(v)) setText('');
  }
  return (
    <form className="pj-inline-add" onSubmit={(e) => void submit(e)}>
      <Input
        aria-label={label}
        placeholder={placeholder}
        value={text}
        maxLength={500}
        data-testid={`${testId}-input`}
        onChange={(e) => setText(e.target.value)}
      />
      <Button type="submit" size="sm" icon="plus" disabled={busy} data-testid={`${testId}-submit`}>
        {label}
      </Button>
    </form>
  );
}

function PropsEditor({
  task,
  members,
  stages,
  canEdit,
  canAssign,
  busy,
  onSave,
  errorText,
}: {
  task: TaskDetail;
  members: Member[];
  stages: { value: string; label: string }[];
  canEdit: boolean;
  canAssign: boolean;
  busy: boolean;
  onSave: (body: Omit<UpdateTaskBody, 'expectedVersion'>) => Promise<void>;
  errorText: (code: string) => string;
}) {
  const t = useTranslations('tasks');
  const [priority, setPriority] = useState(task.priority);
  const [start, setStart] = useState(task.startDate ?? '');
  const [due, setDue] = useState(task.dueDate ?? '');
  const [estimate, setEstimate] = useState(
    task.estimateMinutes === null ? '' : String(task.estimateMinutes),
  );
  const [tags, setTags] = useState(task.tags.join(', '));
  const [stageCode, setStageCode] = useState(task.stageCode ?? '');
  const [buildTrack, setBuildTrack] = useState(task.buildTrack ?? '');
  const [assignees, setAssignees] = useState(task.assignees.map((a) => a.membershipId));
  const [reviewer, setReviewer] = useState(task.reviewer?.membershipId ?? '');
  const [problem, setProblem] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (start && due && due < start) {
      setProblem(errorText('VALIDATION_FAILED'));
      return;
    }
    setProblem(null);
    const same = (a: string[], b: string[]) =>
      a.length === b.length && a.every((x) => b.includes(x));
    const body: Omit<UpdateTaskBody, 'expectedVersion'> = {};
    if (canEdit) {
      if (priority !== task.priority) body.priority = priority;
      if (start !== (task.startDate ?? '')) body.startDate = start || null;
      if (due !== (task.dueDate ?? '')) body.dueDate = due || null;
      if (estimate !== (task.estimateMinutes === null ? '' : String(task.estimateMinutes)))
        body.estimateMinutes = estimate === '' ? null : Number(estimate);
      const nextTags = tags
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (nextTags.join('\n') !== task.tags.join('\n')) body.tags = nextTags;
      if (stageCode.trim() !== (task.stageCode ?? '')) body.stageCode = stageCode.trim() || null;
      if (buildTrack.trim() !== (task.buildTrack ?? '')) {
        body.buildTrack = buildTrack.trim() || null;
      }
    }
    if (
      canAssign &&
      !same(
        assignees,
        task.assignees.map((a) => a.membershipId),
      )
    )
      body.assigneeMembershipIds = assignees;
    if (canAssign && reviewer !== (task.reviewer?.membershipId ?? ''))
      body.reviewerMembershipId = reviewer || null;
    if (Object.keys(body).length === 0) return;
    void onSave(body);
  }

  return (
    <Card>
      <form onSubmit={submit} className="stack" data-testid="props-form">
        <h2 className="h3">{t('props.edit')}</h2>
        {canEdit ? (
          <>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.priority')}</span>
              <Select
                value={priority}
                testId="edit-priority"
                onChange={(v) => setPriority(v as typeof priority)}
                options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
              />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.start')}</span>
              <DatePicker value={start} testId="edit-start" onChange={setStart} />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.due')}</span>
              <DatePicker value={due} testId="edit-due" onChange={setDue} />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.estimateMinutes')}</span>
              <input
                className="input"
                type="number"
                min={0}
                value={estimate}
                data-testid="edit-estimate"
                onChange={(e) => setEstimate(e.target.value)}
              />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.tagsHint')}</span>
              <input
                className="input"
                value={tags}
                data-testid="edit-tags"
                onChange={(e) => setTags(e.target.value)}
              />
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.stageCode')}</span>
              {stages.length ? (
                <Select
                  value={stageCode}
                  testId="edit-stage"
                  emptyOption={t('props.noStage')}
                  options={
                    stageCode && !stages.some((s) => s.value === stageCode)
                      ? [...stages, { value: stageCode, label: stageCode }]
                      : stages
                  }
                  onChange={setStageCode}
                />
              ) : (
                <input
                  className="input"
                  value={stageCode}
                  maxLength={32}
                  placeholder="S7"
                  data-testid="edit-stage"
                  onChange={(e) => setStageCode(e.target.value)}
                />
              )}
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">{t('props.buildTrack')}</span>
              <input
                className="input"
                value={buildTrack}
                maxLength={64}
                data-testid="edit-track"
                onChange={(e) => setBuildTrack(e.target.value)}
              />
            </label>
          </>
        ) : null}
        {canAssign ? (
          <fieldset className="col" style={{ gap: 4, border: 0, padding: 0 }}>
            <legend className="muted">{t('props.assignees')}</legend>
            {members.map((m) => (
              <label key={m.membershipId} className="x-check pj-row-check">
                <input
                  type="checkbox"
                  checked={assignees.includes(m.membershipId)}
                  data-testid={`edit-assignee-${m.membershipId}`}
                  onChange={(e) =>
                    setAssignees((cur) =>
                      e.target.checked
                        ? [...cur, m.membershipId]
                        : cur.filter((x) => x !== m.membershipId),
                    )
                  }
                />{' '}
                <span>{m.displayName}</span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {canAssign ? (
          <label className="col" style={{ gap: 4 }}>
            <span className="muted">{t('props.reviewer')}</span>
            <Select
              value={reviewer}
              testId="edit-reviewer"
              onChange={setReviewer}
              options={[
                { value: '', label: t('props.none') },
                ...members.map((m) => ({ value: m.membershipId, label: m.displayName })),
              ]}
            />
          </label>
        ) : null}
        {problem ? (
          <div role="alert" className="hint" data-testid="props-error">
            {problem}
          </div>
        ) : null}
        <Button type="submit" variant="dark" disabled={busy} data-testid="props-save">
          {t('save')}
        </Button>
      </form>
    </Card>
  );
}
