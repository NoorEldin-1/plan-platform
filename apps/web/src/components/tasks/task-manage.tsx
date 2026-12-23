'use client';

import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { TASK_LIMITS } from '@plan/validation';
import { Button, Field, Input, Textarea, useConfirm, useToast } from '@plan/ui';
import {
  deleteTaskAction,
  listParentTasksAction,
  updateTaskAction,
} from '../../app/(shell)/tasks/actions';
import type { CustomFieldDefinition, TaskDetail, UpdateTaskBody } from '../../lib/api/tasks';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';
import { PRIORITIES } from './labels';
import { useTaskSync } from './task-sync';

type Option = { value: string; label: string };

interface ManageProps {
  task: TaskDetail;
  members: { membershipId: string; displayName: string }[];
  stages: Option[];
  phases: Option[];
}

/**
 * "Edit task" (every detail in one form) and "Delete task", for the people who run the project: its owner, its
 * managers and organization owners. The API re-checks both.
 */
export function TaskManageButtons(props: ManageProps) {
  const { task } = props;
  const t = useTranslations('tasks');
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { refreshing } = useTaskSync();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    const count = task.subtasks.total;
    const ok = await confirm({
      title: t('delete.confirmTitle', { code: task.code }),
      text:
        t('delete.confirmText', { title: task.title }) +
        (count ? ` ${t('delete.confirmSubtasks', { count })}` : ''),
      confirmLabel: t('delete.action'),
      danger: true,
    });
    if (!ok) return;
    setDeleting(true);
    const res = await deleteTaskAction(task.id, task.version);
    if (!res.ok) {
      setDeleting(false);
      const { code } = res.error;
      const text =
        code === 'STALE_VERSION'
          ? t('edit.stale')
          : t.has(`errors.${code}`)
            ? t(`errors.${code}`)
            : t('errors.generic');
      toast(text, { tone: 'red', icon: 'alert' });
      return;
    }
    toast(t('delete.done', { code: task.code }), { tone: 'green', icon: 'check' });
    router.push(task.parent ? `/tasks/${task.parent.id}` : `/projects/${task.projectId}/board`);
  }

  return (
    <div className="row wrap gap-sm">
      <Button
        icon="edit"
        data-testid="task-edit"
        disabled={refreshing || deleting}
        onClick={() => setEditing(true)}
      >
        {t('edit.button')}
      </Button>
      <Button
        icon="trash"
        data-testid="task-delete"
        loading={deleting}
        disabled={refreshing}
        onClick={() => void remove()}
      >
        {t('delete.action')}
      </Button>
      {editing ? <TaskEditModal {...props} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

function TaskEditModal({
  task,
  members,
  stages,
  phases,
  onClose,
}: ManageProps & { onClose: () => void }) {
  const t = useTranslations('tasks');
  const toast = useToast();
  const ar = useLocale() === 'ar';
  const { refresh } = useTaskSync();
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? '');
  const [priority, setPriority] = useState(task.priority);
  const [assignees, setAssignees] = useState(task.assignees.map((a) => a.membershipId));
  const [reviewer, setReviewer] = useState(task.reviewer?.membershipId ?? '');
  const [approver, setApprover] = useState(task.approver?.membershipId ?? '');
  const [start, setStart] = useState(task.startDate ?? '');
  const [due, setDue] = useState(task.dueDate ?? '');
  const [estimate, setEstimate] = useState(
    task.estimateMinutes === null ? '' : String(task.estimateMinutes),
  );
  const [criteria, setCriteria] = useState<{ id?: string; text: string; done: boolean }[]>(
    task.acceptanceCriteria,
  );
  const [phaseId, setPhaseId] = useState(task.phaseId ?? '');
  const [stageCode, setStageCode] = useState(task.stageCode ?? '');
  const [buildTrack, setBuildTrack] = useState(task.buildTrack ?? '');
  const [parentId, setParentId] = useState(task.parentId ?? '');
  const [parents, setParents] = useState<Option[]>([]);
  const [tags, setTags] = useState(task.tags.join(', '));
  const [custom, setCustom] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      task.customFieldDefinitions.map((d) => [d.key, String(task.customFields[d.key] ?? '')]),
    ),
  );

  useEffect(() => {
    let live = true;
    void listParentTasksAction(task.projectId).then((r) => {
      if (live && r.ok)
        setParents(
          r.data
            .filter((x) => x.id !== task.id)
            .map((x) => ({ value: x.id, label: `${x.code} ${x.title}` })),
        );
    });
    return () => {
      live = false;
    };
  }, [task.projectId, task.id]);

  const minutes = estimate.trim();
  const valid =
    title.trim().length > 0 &&
    !(start && due && due < start) &&
    (minutes === '' || (/^\d+$/.test(minutes) && Number(minutes) <= TASK_LIMITS.estimateMinutes));

  /** The current value stays selectable even when it is no longer in the list (a person who left the project). */
  const withCurrent = (options: Option[], current: Option | null): Option[] =>
    current && !options.some((o) => o.value === current.value) ? [current, ...options] : options;
  const people = members.map((m) => ({ value: m.membershipId, label: m.displayName }));
  const person = (p: TaskDetail['reviewer']) =>
    p ? { value: p.membershipId, label: p.displayName } : null;

  function changes(): Omit<UpdateTaskBody, 'expectedVersion'> {
    // Send only what changed: the API refuses an update that changes nothing.
    const body: Omit<UpdateTaskBody, 'expectedVersion'> = {};
    if (title.trim() !== task.title) body.title = title.trim();
    if ((description.trim() || null) !== (task.description?.trim() || null))
      body.description = description.trim() || null;
    if (priority !== task.priority) body.priority = priority;
    if (
      !sameList(
        assignees,
        task.assignees.map((a) => a.membershipId),
      )
    )
      body.assigneeMembershipIds = assignees;
    if (reviewer !== (task.reviewer?.membershipId ?? ''))
      body.reviewerMembershipId = reviewer || null;
    if (approver !== (task.approver?.membershipId ?? ''))
      body.approverMembershipId = approver || null;
    if (start !== (task.startDate ?? '')) body.startDate = start || null;
    if (due !== (task.dueDate ?? '')) body.dueDate = due || null;
    const nextEstimate = minutes === '' ? null : Number(minutes);
    if (nextEstimate !== task.estimateMinutes) body.estimateMinutes = nextEstimate;
    const nextCriteria = criteria
      .map((c) => ({ ...c, text: c.text.trim() }))
      .filter((c) => c.text.length > 0);
    if (
      JSON.stringify(nextCriteria.map((c) => [c.id, c.text])) !==
      JSON.stringify(task.acceptanceCriteria.map((c) => [c.id, c.text]))
    )
      body.acceptanceCriteria = nextCriteria;
    if (phaseId !== (task.phaseId ?? '')) body.phaseId = phaseId || null;
    if (stageCode.trim() !== (task.stageCode ?? '')) body.stageCode = stageCode.trim() || null;
    if (buildTrack.trim() !== (task.buildTrack ?? '')) body.buildTrack = buildTrack.trim() || null;
    if (parentId !== (task.parentId ?? '')) body.parentId = parentId || null;
    const nextTags = tags
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (nextTags.join('\n') !== task.tags.join('\n')) body.tags = nextTags;
    const fields: NonNullable<UpdateTaskBody['customFields']> = {};
    for (const d of task.customFieldDefinitions) {
      const now = (custom[d.key] ?? '').trim();
      if (now === String(task.customFields[d.key] ?? '')) continue;
      fields[d.key] =
        now === ''
          ? null
          : d.type === 'number'
            ? Number(now)
            : d.type === 'boolean'
              ? now === 'true'
              : now;
    }
    if (Object.keys(fields).length) body.customFields = fields;
    return body;
  }

  async function submit(): Promise<string | null> {
    const body = changes();
    if (Object.keys(body).length === 0) return null;
    const res = await updateTaskAction(task.id, { ...body, expectedVersion: task.version });
    if (!res.ok) {
      const { code } = res.error;
      if (code === 'STALE_VERSION') return t('edit.stale');
      return t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
    }
    toast(t('saved'), { tone: 'green', icon: 'check' });
    refresh();
    return null;
  }

  return (
    <FormModal
      title={t('edit.title', { code: task.code })}
      submitLabel={t('edit.save')}
      valid={valid}
      onClose={onClose}
      onSubmit={submit}
      width="640px"
    >
      <Field label={t('edit.name')} required>
        <Input
          maxLength={TASK_LIMITS.title}
          value={title}
          data-testid="task-edit-title"
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('description.title')}>
        <Textarea
          rows={5}
          maxLength={TASK_LIMITS.description}
          value={description}
          data-testid="task-edit-description"
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <fieldset className="tk-edit-set">
        <legend>{t('edit.criteria')}</legend>
        {criteria.map((c, i) => (
          <div key={c.id ?? `new-${i}`} className="row gap-sm">
            <Input
              aria-label={t('edit.criterion', { n: i + 1 })}
              maxLength={TASK_LIMITS.criterionLength}
              value={c.text}
              onChange={(e) =>
                setCriteria((cur) =>
                  cur.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)),
                )
              }
            />
            <Button
              type="button"
              iconOnly
              size="sm"
              variant="ghost"
              icon="x"
              aria-label={t('edit.removeCriterion', { n: i + 1 })}
              onClick={() => setCriteria((cur) => cur.filter((_, j) => j !== i))}
            />
          </div>
        ))}
        <div>
          <Button
            type="button"
            size="sm"
            icon="plus"
            data-testid="task-edit-add-criterion"
            disabled={criteria.length >= TASK_LIMITS.criteria}
            onClick={() => setCriteria((cur) => [...cur, { text: '', done: false }])}
          >
            {t('edit.addCriterion')}
          </Button>
        </div>
      </fieldset>
      <fieldset className="tk-edit-set">
        <legend>{t('props.assignees')}</legend>
        <div className="tk-edit-people">
          {withCurrentPeople(task, people).map((m) => (
            <label key={m.value} className="x-check pj-row-check">
              <input
                type="checkbox"
                checked={assignees.includes(m.value)}
                onChange={(e) =>
                  setAssignees((cur) =>
                    e.target.checked ? [...cur, m.value] : cur.filter((x) => x !== m.value),
                  )
                }
              />{' '}
              <span>{m.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="tk-edit-grid">
        <Field label={t('props.priority')}>
          <Select
            value={priority}
            testId="task-edit-priority"
            onChange={(v) => setPriority(v as typeof priority)}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
          />
        </Field>
        <Field label={t('props.estimateMinutes')}>
          <Input
            inputMode="numeric"
            dir="ltr"
            value={estimate}
            data-testid="task-edit-estimate"
            onChange={(e) => setEstimate(e.target.value)}
          />
        </Field>
        <Field label={t('props.start')}>
          <DatePicker value={start} testId="task-edit-start" onChange={setStart} />
        </Field>
        <Field label={t('props.due')}>
          <DatePicker value={due} testId="task-edit-due" onChange={setDue} />
        </Field>
        <Field label={t('props.reviewer')}>
          <Select
            value={reviewer}
            testId="task-edit-reviewer"
            emptyOption={t('props.none')}
            onChange={setReviewer}
            options={withCurrent(people, person(task.reviewer))}
          />
        </Field>
        <Field label={t('props.approver')}>
          <Select
            value={approver}
            testId="task-edit-approver"
            emptyOption={t('props.none')}
            onChange={setApprover}
            options={withCurrent(people, person(task.approver))}
          />
        </Field>
        {phases.length || task.phaseId ? (
          <Field label={t('edit.phase')}>
            <Select
              value={phaseId}
              testId="task-edit-phase"
              emptyOption={t('edit.noPhase')}
              onChange={setPhaseId}
              options={phases}
            />
          </Field>
        ) : null}
        <Field label={t('props.stageCode')}>
          {stages.length ? (
            <Select
              value={stageCode}
              testId="task-edit-stage"
              emptyOption={t('props.noStage')}
              onChange={setStageCode}
              options={withCurrent(
                stages,
                task.stageCode ? { value: task.stageCode, label: task.stageCode } : null,
              )}
            />
          ) : (
            <Input
              dir="ltr"
              maxLength={32}
              placeholder="S7"
              value={stageCode}
              data-testid="task-edit-stage"
              onChange={(e) => setStageCode(e.target.value)}
            />
          )}
        </Field>
        <Field label={t('props.buildTrack')}>
          <Input
            dir="ltr"
            maxLength={64}
            value={buildTrack}
            data-testid="task-edit-track"
            onChange={(e) => setBuildTrack(e.target.value)}
          />
        </Field>
        <Field label={t('edit.parent')}>
          <Select
            value={parentId}
            testId="task-edit-parent"
            emptyOption={t('edit.noParent')}
            onChange={setParentId}
            options={withCurrent(
              parents,
              task.parent
                ? { value: task.parent.id, label: `${task.parent.code} ${task.parent.title}` }
                : null,
            )}
          />
        </Field>
        <Field label={t('props.tagsHint')}>
          <Input
            value={tags}
            data-testid="task-edit-tags"
            onChange={(e) => setTags(e.target.value)}
          />
        </Field>
        {task.customFieldDefinitions.map((d) => (
          <Field key={d.key} label={ar && d.labelAr ? d.labelAr : d.label} required={d.required}>
            <CustomFieldInput
              def={d}
              value={custom[d.key] ?? ''}
              onChange={(v) => setCustom((cur) => ({ ...cur, [d.key]: v }))}
            />
          </Field>
        ))}
      </div>
    </FormModal>
  );
}

/** The team, plus anybody assigned earlier who has left it since (so they can be taken off the task). */
function withCurrentPeople(task: TaskDetail, people: Option[]): Option[] {
  const gone = task.assignees
    .filter((a) => !people.some((p) => p.value === a.membershipId))
    .map((a) => ({ value: a.membershipId, label: a.displayName }));
  return [...people, ...gone];
}

function CustomFieldInput({
  def,
  value,
  onChange,
}: {
  def: CustomFieldDefinition;
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations('tasks');
  const ar = useLocale() === 'ar';
  const testId = `task-edit-cf-${def.key}`;
  if (def.type === 'date') return <DatePicker value={value} testId={testId} onChange={onChange} />;
  if (def.type === 'select' || def.type === 'boolean')
    return (
      <Select
        value={value}
        testId={testId}
        emptyOption={t('edit.notSet')}
        onChange={onChange}
        options={
          def.type === 'boolean'
            ? [
                { value: 'true', label: t('props.yes') },
                { value: 'false', label: t('props.no') },
              ]
            : def.options.map((o) => ({
                value: o.value,
                label: ar && o.labelAr ? o.labelAr : o.label,
              }))
        }
      />
    );
  return (
    <Input
      type={def.type === 'number' ? 'number' : 'text'}
      step={def.type === 'number' ? 'any' : undefined}
      maxLength={TASK_LIMITS.customText}
      value={value}
      data-testid={testId}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
