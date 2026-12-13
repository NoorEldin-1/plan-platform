'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, EmptyState, Field, Input, Segmented, Select } from '@plan/ui';
import {
  cancelScheduleAction,
  createScheduleAction,
  publishedAccountsAction,
  rescheduleAction,
} from '../../app/(shell)/studio/publishing-actions';
import type { Disambiguation, PublishingSchedule } from '../../lib/api/publishing';
import {
  CALENDAR_STATUSES,
  groupByLocalDay,
  localClock,
  parseDay,
  shiftAnchor,
  timeProblem,
  JOB_TONE,
  type CalendarStatus,
  type CalendarView,
  type TimeProblem,
} from '../../lib/studio-calendar';
import { usePermissions } from '../../lib/session-context';
import { FormModal } from '../organization/form-modal';
import { usePublishingActions } from './use-publishing-actions';

export interface CalendarPost {
  id: string;
  title: string;
  brandId: string;
  status: string;
  revision: number;
  approvedVersionId: string | null;
  targets: { socialAccountId: string; provider: string }[];
}
export interface CalendarBrand {
  id: string;
  name: string;
  timezone: string;
}

const QUIET = ['SCHEDULE_TIME_NONEXISTENT', 'SCHEDULE_TIME_AMBIGUOUS'] as const;
const MAX_CHIPS_MONTH = 3;

/** The time inputs and the daylight-saving answers shared by the schedule and reschedule dialogs. */
function useTimeFields(initial: string, initialZone: string) {
  const [localTime, setLocalTime] = useState(initial);
  const [timeZone, setTimeZone] = useState(initialZone);
  const [disambiguation, setDisambiguation] = useState<Disambiguation | undefined>(undefined);
  const [problem, setProblem] = useState<TimeProblem | null>(null);
  const changeTime = (v: string) => {
    setLocalTime(v);
    setProblem(null);
    setDisambiguation(undefined);
  };
  const changeZone = (v: string) => {
    setTimeZone(v);
    setProblem(null);
    setDisambiguation(undefined);
  };
  return {
    localTime,
    timeZone,
    disambiguation,
    problem,
    setProblem,
    setDisambiguation,
    changeTime,
    changeZone,
  };
}

function ProblemBlock({
  problem,
  localTime,
  zone,
  disambiguation,
  onUse,
  onChoose,
}: {
  problem: TimeProblem;
  localTime: string;
  zone: string;
  disambiguation: Disambiguation | undefined;
  onUse: (time: string) => void;
  onChoose: (d: Disambiguation) => void;
}) {
  const t = useTranslations('studioPublishing.calendar');
  const time = localTime.replace('T', ' ');
  if (problem.kind === 'nonexistent') {
    return (
      <div className="sp-banner sp-warn" data-testid="time-nonexistent">
        <p style={{ margin: 0 }}>{t('nonexistent', { time, zone })}</p>
        {problem.nextValidLocalTime ? (
          <Button
            type="button"
            style={{ marginBlockStart: 8 }}
            onClick={() => onUse(problem.nextValidLocalTime as string)}
          >
            {t('useSuggested', { time: problem.nextValidLocalTime.replace('T', ' ') })}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <fieldset className="sp-banner sp-warn" data-testid="time-ambiguous">
      <legend>{t('ambiguous', { time, zone })}</legend>
      {problem.options.map((o) => (
        <label key={o.disambiguation} className="sp-choice">
          <input
            type="radio"
            name="disambiguation"
            checked={disambiguation === o.disambiguation}
            onChange={() => onChoose(o.disambiguation)}
          />
          <span>{t(o.disambiguation, { offset: o.utcOffset })}</span>
        </label>
      ))}
    </fieldset>
  );
}

function ScheduleDialog({
  posts,
  brands,
  accounts,
  defaultDay,
  onClose,
}: {
  posts: CalendarPost[];
  brands: CalendarBrand[];
  accounts: Record<string, string>;
  defaultDay: string;
  onClose: () => void;
}) {
  const t = useTranslations('studioPublishing.calendar');
  const { exec } = usePublishingActions();
  const [postId, setPostId] = useState(posts[0]?.id ?? '');
  const post = posts.find((p) => p.id === postId);
  const brand = brands.find((b) => b.id === post?.brandId);
  const f = useTimeFields(`${defaultDay}T09:00`, '');
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [republish, setRepublish] = useState(false);
  // accounts this post is already live on (an earlier revision published there): left out unless confirmed. Until
  // they are known the API's own default (which leaves them out too) applies.
  const [published, setPublished] = useState<{ postId: string; ids: ReadonlySet<string> } | null>(
    null,
  );
  useEffect(() => {
    if (!postId) return;
    let live = true;
    void publishedAccountsAction(postId).then((r) => {
      if (live) setPublished({ postId, ids: new Set(r.ok ? r.data : []) });
    });
    return () => {
      live = false;
    };
  }, [postId]);
  const publishedIds =
    published?.postId === postId ? published.ids : (new Set() as ReadonlySet<string>);
  const targets = post?.targets ?? [];
  const selected =
    chosen ?? targets.map((x) => x.socialAccountId).filter((id) => !publishedIds.has(id));
  const again = selected.some((id) => publishedIds.has(id));
  const valid =
    Boolean(post?.approvedVersionId) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(f.localTime);
  const zone = f.timeZone.trim() || brand?.timezone || '';

  return (
    <FormModal
      title={t('scheduleTitle')}
      submitLabel={t('schedule')}
      valid={
        valid &&
        selected.length > 0 &&
        (!again || republish) &&
        (!f.problem || f.problem.kind !== 'ambiguous' || Boolean(f.disambiguation))
      }
      width="560px"
      onClose={onClose}
      onSubmit={async () => {
        if (!post?.approvedVersionId) return null;
        const r = await exec(
          createScheduleAction(post.id, {
            versionId: post.approvedVersionId,
            expectedRevision: post.revision,
            localTime: f.localTime,
            ...(f.timeZone.trim() ? { timeZone: f.timeZone.trim() } : {}),
            ...(f.disambiguation ? { disambiguation: f.disambiguation } : {}),
            ...(selected.length < targets.length || publishedIds.size > 0
              ? { accountIds: selected }
              : {}),
            ...(again && republish ? { republish: true } : {}),
          }),
          t('scheduledToast'),
          QUIET,
        );
        if (r.ok) return null;
        f.setProblem(timeProblem(r.code, r.details));
        return r.message;
      }}
    >
      <Field label={t('post')} required>
        <Select
          value={postId}
          onChange={(v) => {
            setPostId(v);
            setChosen(null);
            setRepublish(false);
          }}
          options={posts.map((p) => ({ value: p.id, label: p.title }))}
        />
      </Field>
      <div className="row wrap">
        <Field label={t('localTime')} required>
          <Input
            type="datetime-local"
            step={60}
            value={f.localTime}
            onChange={(e) => f.changeTime(e.target.value)}
          />
        </Field>
        <Field
          label={t('timeZone')}
          hint={brand ? t('brandZone', { zone: brand.timezone }) : t('timeZoneHint')}
        >
          <Input
            value={f.timeZone}
            onChange={(e) => f.changeZone(e.target.value)}
            placeholder={brand?.timezone ?? 'Africa/Cairo'}
            maxLength={64}
          />
        </Field>
      </div>
      {f.problem ? (
        <ProblemBlock
          problem={f.problem}
          localTime={f.localTime}
          zone={zone}
          disambiguation={f.disambiguation}
          onUse={f.changeTime}
          onChoose={f.setDisambiguation}
        />
      ) : null}
      {targets.length > 1 || publishedIds.size > 0 ? (
        <fieldset className="col" style={{ gap: 6, border: 0, padding: 0, margin: 0 }}>
          <legend>{t('accounts')}</legend>
          {targets.map((x) => (
            <Checkbox
              key={x.socialAccountId}
              label={
                publishedIds.has(x.socialAccountId)
                  ? t('alreadyPublished', { account: accounts[x.socialAccountId] ?? x.provider })
                  : (accounts[x.socialAccountId] ?? x.provider)
              }
              checked={selected.includes(x.socialAccountId)}
              onChange={(e) =>
                setChosen(
                  e.target.checked
                    ? [...selected, x.socialAccountId]
                    : selected.filter((id) => id !== x.socialAccountId),
                )
              }
            />
          ))}
        </fieldset>
      ) : null}
      {again ? (
        <div className="sp-banner sp-warn" role="note" data-testid="republish-confirm">
          <p style={{ margin: '0 0 6px' }}>{t('republishHint')}</p>
          <Checkbox
            label={t('republish')}
            checked={republish}
            onChange={(e) => setRepublish(e.target.checked)}
          />
        </div>
      ) : null}
    </FormModal>
  );
}

function DetailDialog({
  schedule,
  title,
  accounts,
  canChange,
  onClose,
}: {
  schedule: PublishingSchedule;
  title: string;
  accounts: Record<string, string>;
  canChange: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('studioPublishing.calendar');
  const ts = useTranslations('studioPublishing.status');
  const tc = useTranslations('studioPublishing.common');
  const { exec } = usePublishingActions();
  const f = useTimeFields(schedule.localTime, schedule.timeZone);
  // the server's own answer for this schedule (permission, status and a pending job), not a job-level guess
  const editable = canChange && schedule.actions.canReschedule;
  const [cancelling, setCancelling] = useState(false);
  const zone = f.timeZone.trim() || schedule.timeZone;

  return (
    <FormModal
      title={`${t('rescheduleTitle')}: ${title}`}
      submitLabel={t('reschedule')}
      valid={
        editable &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(f.localTime) &&
        (!f.problem || f.problem.kind !== 'ambiguous' || Boolean(f.disambiguation))
      }
      width="560px"
      onClose={onClose}
      onSubmit={async () => {
        const r = await exec(
          rescheduleAction(schedule.id, schedule.version, {
            localTime: f.localTime,
            ...(f.timeZone.trim() ? { timeZone: f.timeZone.trim() } : {}),
            ...(f.disambiguation ? { disambiguation: f.disambiguation } : {}),
          }),
          t('rescheduledToast'),
          QUIET,
        );
        if (r.ok) return null;
        f.setProblem(timeProblem(r.code, r.details));
        return r.message;
      }}
    >
      <p className="muted" style={{ margin: 0 }}>
        {schedule.localTime.replace('T', ' ')} {schedule.timeZone} (UTC{schedule.utcOffset})
        {schedule.testMode ? (
          <>
            {' '}
            <Badge tone="amber">{tc('testMode')}</Badge>
          </>
        ) : null}
      </p>
      {schedule.jobs.length > 0 ? (
        <ul aria-label={t('jobs')} style={{ margin: 0, paddingInlineStart: 18 }}>
          {schedule.jobs.map((j) => (
            <li key={j.id}>
              {accounts[j.socialAccountId] ?? j.provider}{' '}
              <Badge tone={JOB_TONE[j.status]}>{ts(j.status)}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {!canChange ? <p className="muted">{t('readOnly')}</p> : null}
      {canChange && !editable ? <p className="muted">{t('notEditable')}</p> : null}
      {editable ? (
        <>
          <div className="row wrap">
            <Field label={t('localTime')} required>
              <Input
                type="datetime-local"
                step={60}
                value={f.localTime}
                onChange={(e) => f.changeTime(e.target.value)}
              />
            </Field>
            <Field label={t('timeZone')} hint={t('timeZoneHint')}>
              <Input
                value={f.timeZone}
                onChange={(e) => f.changeZone(e.target.value)}
                maxLength={64}
              />
            </Field>
          </div>
          {f.problem ? (
            <ProblemBlock
              problem={f.problem}
              localTime={f.localTime}
              zone={zone}
              disambiguation={f.disambiguation}
              onUse={f.changeTime}
              onChoose={f.setDisambiguation}
            />
          ) : null}
          <div>
            <Button
              type="button"
              variant="danger"
              loading={cancelling}
              onClick={async () => {
                setCancelling(true);
                const r = await exec(
                  cancelScheduleAction(schedule.id, schedule.version),
                  t('cancelledToast'),
                );
                setCancelling(false);
                if (r.ok) onClose();
              }}
            >
              {t('cancelSchedule')}
            </Button>
          </div>
        </>
      ) : null}
    </FormModal>
  );
}

export function StudioCalendarView({
  view,
  anchor,
  today,
  days,
  schedules,
  posts,
  approvedPosts,
  accounts,
  brands,
  brandId,
  status,
}: {
  view: CalendarView;
  anchor: string;
  today: string;
  days: string[];
  schedules: PublishingSchedule[];
  posts: Record<string, string>;
  approvedPosts: CalendarPost[];
  accounts: Record<string, string>;
  brands: CalendarBrand[];
  brandId: string;
  status: CalendarStatus;
}) {
  const t = useTranslations('studioPublishing.calendar');
  const tc = useTranslations('studioPublishing.common');
  const ts = useTranslations('studioPublishing.status');
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const { can } = usePermissions();
  const [open, setOpen] = useState<PublishingSchedule | null>(null);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const canSchedule = can('social.schedule');
  const byDay = useMemo(() => groupByLocalDay(schedules), [schedules]);
  const anchorMonth = anchor.slice(0, 7);

  const go = (next: {
    view?: CalendarView;
    date?: string;
    brand?: string;
    status?: CalendarStatus;
  }) => {
    const sp = new URLSearchParams();
    sp.set('view', next.view ?? view);
    sp.set('date', next.date ?? anchor);
    const b = next.brand ?? brandId;
    if (b) sp.set('brand', b);
    const st = next.status ?? status;
    if (st !== 'active') sp.set('status', st);
    router.replace(`${pathname}?${sp}`);
  };

  const dayLabel = (d: string, opts: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...opts }).format(
      new Date(`${d}T00:00:00Z`),
    );
  const first = days[0] as string;
  const last = days[days.length - 1] as string;
  const range =
    view === 'month'
      ? dayLabel(`${anchorMonth}-01`, { month: 'long', year: 'numeric' })
      : `${dayLabel(first, { day: 'numeric', month: 'short' })} - ${dayLabel(last, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  const titleOf = (s: PublishingSchedule) => posts[s.postId] ?? tc('unknownPost');
  const statusOf = (s: PublishingSchedule) =>
    s.status === 'active'
      ? s.jobs[0]
        ? ts(s.jobs[0].status)
        : t('scheduleStatus.active')
      : t(`scheduleStatus.${s.status}`);

  return (
    <>
      <div className="row wrap mb" style={{ justifyContent: 'space-between' }}>
        <div className="row wrap">
          <Button onClick={() => go({ date: shiftAnchor(view, anchor, -1) })}>{t('prev')}</Button>
          <Button onClick={() => go({ date: parseDay(today) ?? anchor })}>{t('today')}</Button>
          <Button onClick={() => go({ date: shiftAnchor(view, anchor, 1) })}>{t('next')}</Button>
          <strong aria-live="polite">{range}</strong>
        </div>
        <div className="row wrap">
          <Segmented
            aria-label={t('viewLabel')}
            value={view}
            onChange={(v) => go({ view: v as CalendarView })}
            items={[
              { value: 'week', label: t('week') },
              { value: 'month', label: t('month') },
            ]}
          />
          <Select
            aria-label={tc('brandFilter')}
            value={brandId || 'all'}
            onChange={(v) => go({ brand: v === 'all' ? '' : v })}
            options={[
              { value: 'all', label: tc('allBrands') },
              ...brands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
          <Select
            aria-label={t('statusFilter')}
            value={status}
            onChange={(v) => go({ status: v as CalendarStatus })}
            options={CALENDAR_STATUSES.map((v) => ({ value: v, label: t(`statusOption.${v}`) }))}
          />
          {canSchedule ? (
            <Button
              variant="dark"
              icon="plus"
              disabled={approvedPosts.length === 0}
              onClick={() => setCreating(true)}
            >
              {t('schedulePost')}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="muted">{t('timeZoneNote')}</p>
      {canSchedule && approvedPosts.length === 0 ? (
        <p className="muted">{t('noApproved')}</p>
      ) : null}

      {schedules.length === 0 ? (
        <EmptyState icon="calendar" title={t('empty')} description={t('emptyText')} />
      ) : null}
      <div
        className={`sp-cal is-${view}`}
        role="list"
        aria-label={t('gridLabel', { range })}
        data-testid="calendar-grid"
      >
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const limit = view === 'month' && expanded !== d ? MAX_CHIPS_MONTH : list.length;
          return (
            <div
              key={d}
              role="listitem"
              className={`sp-day${d === today ? ' is-today' : ''}${
                view === 'month' && d.slice(0, 7) !== anchorMonth ? ' is-out' : ''
              }${list.length === 0 ? ' is-empty' : ''}`}
            >
              <h3>
                <time dateTime={d}>
                  {dayLabel(d, { weekday: 'short', day: 'numeric', month: 'short' })}
                </time>
              </h3>
              {list.slice(0, limit).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`sp-chip${s.status === 'cancelled' ? ' is-cancelled' : ''}`}
                  data-testid="calendar-chip"
                  onClick={() => setOpen(s)}
                >
                  <strong>{localClock(s.localTime)}</strong> {titleOf(s)}
                  <small>
                    {s.timeZone} (UTC{s.utcOffset}) {statusOf(s)}
                    {s.testMode ? ` · ${tc('testMode')}` : ''}
                  </small>
                </button>
              ))}
              {list.length > limit ? (
                <Button size="sm" onClick={() => setExpanded(d)}>
                  {t('more', { count: list.length - limit })}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>

      {creating ? (
        <ScheduleDialog
          posts={approvedPosts}
          brands={brands}
          accounts={accounts}
          defaultDay={today > first && today < last ? today : first}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {open ? (
        <DetailDialog
          schedule={open}
          title={titleOf(open)}
          accounts={accounts}
          canChange={canSchedule}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}
