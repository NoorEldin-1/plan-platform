'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Field, Input, Segmented, Switch, Textarea, useToast } from '@plan/ui';
import {
  createTaskTemplateAction,
  updateTaskTemplateAction,
} from '../../app/(shell)/projects/[id]/template-actions';
import type { RecurrenceInput, TaskTemplate } from '../../lib/api/task-templates';
import type { TaskPriority } from '../../lib/api/tasks';
import { Combobox, DatePicker, Select, TimeField } from '../controls';
import { FormModal } from '../organization/form-modal';

const PRIORITIES: TaskPriority[] = ['low', 'normal', 'high', 'urgent'];
type Frequency = 'daily' | 'weekly' | 'monthly';

export interface TemplateMember {
  membershipId: string;
  displayName: string;
}

const today = (): string => new Date().toISOString().slice(0, 10);

/** The browser's time zone, or UTC where it cannot be told. */
function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function allZones(): string[] {
  try {
    const list = (
      Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    ).supportedValuesOf?.('timeZone');
    if (list?.length) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    // falls through to the short list
  }
  return ['UTC', 'Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Europe/London', 'America/New_York'];
}

/**
 * Create or edit a task template: the task blueprint plus an optional repeat rule (daily, weekly or monthly, a local
 * time, a time zone and an end date). The API validates the rule and computes the next occurrence.
 */
export function TemplateModal({
  projectId,
  template,
  members,
  onClose,
  onSaved,
}: {
  projectId: string;
  template?: TaskTemplate | undefined;
  members: TemplateMember[];
  onClose: () => void;
  onSaved: (t: TaskTemplate) => void;
}) {
  const t = useTranslations('taskTemplates.form');
  const tp = useTranslations('tasks.priority');
  const ts = useTranslations('tasks.status');
  const tw = useTranslations('taskTemplates.weekdays');
  const locale = useLocale();
  const toast = useToast();
  const bp = template?.blueprint;
  const rec = template?.recurrence;

  const [name, setName] = useState(template?.name ?? '');
  const [title, setTitle] = useState(bp?.title ?? '');
  const [description, setDescription] = useState(bp?.description ?? '');
  const [status, setStatus] = useState<'backlog' | 'todo'>(bp?.status ?? 'backlog');
  const [priority, setPriority] = useState<TaskPriority>(bp?.priority ?? 'normal');
  const [estimate, setEstimate] = useState(bp?.estimateMinutes ? String(bp.estimateMinutes) : '');
  const [dueOffset, setDueOffset] = useState(
    bp?.dueOffsetDays !== undefined ? String(bp.dueOffsetDays) : '',
  );
  const [tags, setTags] = useState((bp?.tags ?? []).join(', '));
  const [checklist, setChecklist] = useState((bp?.checklist ?? []).join('\n'));
  const [assignee, setAssignee] = useState(bp?.assigneeMembershipIds?.[0] ?? '');

  const [repeat, setRepeat] = useState(Boolean(rec));
  const [enabled, setEnabled] = useState(rec?.enabled ?? true);
  const [frequency, setFrequency] = useState<Frequency>(rec?.rule.frequency ?? 'weekly');
  const [interval, setIntervalValue] = useState(String(rec?.rule.interval ?? 1));
  const [weekdays, setWeekdays] = useState<number[]>(rec?.rule.weekdays ?? [new Date().getDay()]);
  const [monthDay, setMonthDay] = useState(String(rec?.rule.monthDay ?? new Date().getDate()));
  const [time, setTime] = useState(rec?.rule.time ?? '09:00');
  const [startsOn, setStartsOn] = useState(rec?.rule.startsOn ?? today());
  const [endsOn, setEndsOn] = useState(rec?.rule.endsOn ?? '');
  const [zone, setZone] = useState(rec?.timeZone ?? localZone());

  const zones = useMemo(() => allZones().map((value) => ({ value })), []);
  const weekdayLabels = useMemo(() => {
    const f = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
    // 2023-01-01 was a Sunday
    return Array.from({ length: 7 }, (_, d) => f.format(new Date(Date.UTC(2023, 0, 1 + d))));
  }, [locale]);

  const intervalNum = Number(interval);
  const repeatValid =
    !repeat ||
    (Number.isInteger(intervalNum) &&
      intervalNum >= 1 &&
      intervalNum <= 52 &&
      /^\d{2}:\d{2}$/.test(time) &&
      startsOn !== '' &&
      (frequency !== 'weekly' || weekdays.length > 0) &&
      (frequency !== 'monthly' ||
        (Number(monthDay) >= 1 && Number(monthDay) <= 31 && Number.isInteger(Number(monthDay)))) &&
      (endsOn === '' || endsOn >= startsOn) &&
      zone.trim() !== '');

  function recurrenceInput(): RecurrenceInput | null {
    if (!repeat) return null;
    return {
      enabled,
      timeZone: zone.trim(),
      rule: {
        frequency,
        interval: intervalNum,
        time,
        startsOn,
        ...(endsOn ? { endsOn } : {}),
        ...(frequency === 'weekly' ? { weekdays: [...weekdays].sort((a, b) => a - b) } : {}),
        ...(frequency === 'monthly' ? { monthDay: Number(monthDay) } : {}),
      },
    };
  }

  async function submit(): Promise<string | null> {
    const estimateNum = estimate.trim() === '' ? undefined : Number(estimate);
    const offsetNum = dueOffset.trim() === '' ? undefined : Number(dueOffset);
    const tagList = tags
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const lines = checklist
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
    const blueprint = {
      title: title.trim(),
      status,
      priority,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(assignee ? { assigneeMembershipIds: [assignee] } : {}),
      ...(estimateNum !== undefined && Number.isFinite(estimateNum)
        ? { estimateMinutes: Math.round(estimateNum) }
        : {}),
      ...(offsetNum !== undefined && Number.isFinite(offsetNum)
        ? { dueOffsetDays: Math.round(offsetNum) }
        : {}),
      ...(tagList.length ? { tags: tagList } : {}),
      ...(lines.length ? { checklist: lines } : {}),
    };
    const recurrence = recurrenceInput();
    const res = template
      ? await updateTaskTemplateAction(template.id, {
          expectedVersion: template.version,
          name: name.trim(),
          blueprint,
          recurrence,
        })
      : await createTaskTemplateAction(projectId, {
          name: name.trim(),
          blueprint,
          ...(recurrence ? { recurrence } : {}),
        });
    if (!res.ok) {
      if (res.error.code === 'TASK_TEMPLATE_NAME_TAKEN') return t('nameTaken');
      if (res.error.code === 'STALE_VERSION') return t('stale');
      if (res.error.code === 'RECURRENCE_NEVER_FIRES') return t('neverFires');
      if (res.error.status === 403) return t('noPermission');
      if (res.error.status === 422) return t('invalid');
      return t('failed');
    }
    toast(t('saved', { name: res.data.name }), { tone: 'green', icon: 'check' });
    onSaved(res.data);
    return null;
  }

  const freqItems = (['daily', 'weekly', 'monthly'] as const).map((f) => ({
    value: f,
    label: t(`frequency.${f}`),
  }));

  return (
    <FormModal
      title={template ? t('editTitle') : t('createTitle')}
      submitLabel={t('submit')}
      valid={name.trim().length > 0 && title.trim().length > 0 && repeatValid}
      onClose={onClose}
      onSubmit={submit}
      width="620px"
    >
      <Field label={t('name')} required>
        <Input
          autoFocus
          maxLength={120}
          autoComplete="off"
          value={name}
          data-testid="template-name"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label={t('taskTitle')} required hint={t('taskTitleHint')}>
        <Input
          maxLength={200}
          autoComplete="off"
          value={title}
          data-testid="template-title"
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('description')}>
        <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <div className="form-grid">
        <Field label={t('status')}>
          <Select
            value={status}
            onChange={(v) => setStatus(v as 'backlog' | 'todo')}
            options={[
              { value: 'backlog', label: ts('backlog') },
              { value: 'todo', label: ts('todo') },
            ]}
          />
        </Field>
        <Field label={t('priority')}>
          <Select
            value={priority}
            onChange={(v) => setPriority(v as TaskPriority)}
            options={PRIORITIES.map((p) => ({ value: p, label: tp(p) }))}
          />
        </Field>
        <Field label={t('assignee')}>
          <Select
            value={assignee}
            onChange={setAssignee}
            emptyOption={t('noAssignee')}
            options={members.map((m) => ({ value: m.membershipId, label: m.displayName }))}
          />
        </Field>
        <Field label={t('estimate')} hint={t('estimateHint')}>
          <Input
            type="number"
            min={0}
            inputMode="numeric"
            value={estimate}
            onChange={(e) => setEstimate(e.target.value)}
          />
        </Field>
        <Field label={t('dueOffset')} hint={t('dueOffsetHint')}>
          <Input
            type="number"
            min={0}
            max={365}
            inputMode="numeric"
            value={dueOffset}
            onChange={(e) => setDueOffset(e.target.value)}
          />
        </Field>
        <Field label={t('tags')} hint={t('tagsHint')}>
          <Input value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
      </div>
      <Field label={t('checklist')} hint={t('checklistHint')}>
        <Textarea rows={3} value={checklist} onChange={(e) => setChecklist(e.target.value)} />
      </Field>

      <section className="tpl-repeat" aria-label={t('repeat')}>
        <Switch
          label={t('repeat')}
          checked={repeat}
          data-testid="template-repeat"
          onChange={(e) => setRepeat(e.target.checked)}
        />
        {repeat ? (
          <div className="col" style={{ gap: 12 }}>
            <Segmented
              aria-label={t('frequencyLabel')}
              items={freqItems}
              value={frequency}
              onChange={(v) => setFrequency(v as Frequency)}
            />
            <div className="form-grid">
              <Field label={t('every')} hint={t(`everyUnit.${frequency}`)}>
                <Input
                  type="number"
                  min={1}
                  max={52}
                  inputMode="numeric"
                  value={interval}
                  data-testid="template-interval"
                  onChange={(e) => setIntervalValue(e.target.value)}
                />
              </Field>
              <Field label={t('time')}>
                <TimeField value={time} onChange={setTime} testId="template-time" />
              </Field>
            </div>
            {frequency === 'weekly' ? (
              <Field label={t('weekdays')}>
                <div className="tpl-days" role="group" aria-label={t('weekdays')}>
                  {weekdayLabels.map((label, d) => (
                    <button
                      key={d}
                      type="button"
                      className="chip"
                      aria-pressed={weekdays.includes(d)}
                      aria-label={tw(String(d))}
                      data-testid={`template-day-${d}`}
                      onClick={() =>
                        setWeekdays((cur) =>
                          cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d],
                        )
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </Field>
            ) : null}
            {frequency === 'monthly' ? (
              <Field label={t('monthDay')} hint={t('monthDayHint')}>
                <Input
                  type="number"
                  min={1}
                  max={31}
                  inputMode="numeric"
                  value={monthDay}
                  onChange={(e) => setMonthDay(e.target.value)}
                />
              </Field>
            ) : null}
            <div className="form-grid">
              <Field label={t('startsOn')}>
                <DatePicker value={startsOn} onChange={setStartsOn} clearable={false} />
              </Field>
              <Field label={t('endsOn')} hint={t('endsOnHint')}>
                <DatePicker value={endsOn} onChange={setEndsOn} clearable min={startsOn} />
              </Field>
            </div>
            <Field label={t('timeZone')} hint={t('timeZoneHint')}>
              <Combobox
                options={zones}
                value={zone}
                onChange={setZone}
                dir="ltr"
                testId="template-zone"
              />
            </Field>
            {template ? (
              <Switch
                label={t('active')}
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
            ) : null}
          </div>
        ) : null}
      </section>
    </FormModal>
  );
}
