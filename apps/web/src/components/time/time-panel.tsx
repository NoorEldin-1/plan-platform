'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState, useTransition } from 'react';
import { Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import {
  correctEntryAction,
  createManualEntryAction,
  getEntryHistoryAction,
  startTimerAction,
  stopTimerAction,
  voidEntryAction,
} from '../../app/(shell)/me/time/actions';
import type { TimeEntry, TimeRevision } from '../../lib/api/time';
import { useFormat } from '../../lib/use-format';

export interface TimeTaskOption {
  id: string;
  label: string;
}

/** Elapsed whole minutes of a running timer. */
export const elapsedMinutes = (startedAt: string | null, now: number): number =>
  startedAt ? Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 60_000)) : 0;

/** "My time": the live timer, a manual entry form and the recent entries (originals and corrections shown). */
export function TimePanel({
  current,
  entries,
  tasks,
}: {
  current: TimeEntry | null;
  entries: TimeEntry[];
  tasks: TimeTaskOption[];
}) {
  const t = useTranslations('time');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [pending, run] = useTransition();
  const [now, setNow] = useState<number>(() => Date.now());
  const [taskId, setTaskId] = useState(tasks[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [date, setDate] = useState('');
  const [minutes, setMinutes] = useState('');
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editMinutes, setEditMinutes] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editReason, setEditReason] = useState('');
  const [history, setHistory] = useState<{ id: string; revisions: TimeRevision[] } | null>(null);

  useEffect(() => {
    if (!current) return;
    const h = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(h);
  }, [current]);

  const errorText = (code: string): string =>
    code === 'TIMER_ALREADY_RUNNING' ||
    code === 'TIME_OVERLAP' ||
    code === 'TIME_IN_FUTURE' ||
    code === 'TIME_ENTRY_LOCKED' ||
    code === 'TIME_ENTRY_VOIDED' ||
    code === 'STALE_VERSION'
      ? t(`errors.${code}`)
      : t('errors.generic');

  function act(
    fn: () => Promise<{ ok: true } | { ok: false; error: { code: string } }>,
    ok: string,
  ) {
    run(async () => {
      const res = await fn();
      if (res.ok) {
        toast(ok, { tone: 'green', icon: 'check' });
        router.refresh();
      } else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
    });
  }

  return (
    <div className="stack" data-testid="time-panel">
      <Card>
        <h2 className="h3">{t('timer.title')}</h2>
        {current ? (
          <div className="row wrap" style={{ gap: 12 }}>
            <p data-testid="timer-running" role="status">
              {t('timer.running', { minutes: f.mins(elapsedMinutes(current.startedAt, now)) })}
            </p>
            <Button
              disabled={pending}
              onClick={() => act(() => stopTimerAction(current.id), t('timer.stopped'))}
              data-testid="timer-stop"
            >
              {t('timer.stop')}
            </Button>
          </div>
        ) : (
          <form
            className="row wrap"
            style={{ gap: 12, alignItems: 'flex-end' }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!taskId) return;
              act(() => startTimerAction({ taskId }, note.trim() || undefined), t('timer.started'));
            }}
          >
            <Field label={t('fields.task')} required>
              <select
                value={taskId}
                onChange={(e) => setTaskId(e.target.value)}
                data-testid="timer-task"
                aria-label={t('fields.task')}
                required
              >
                {tasks.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('fields.note')}>
              <Input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Button type="submit" disabled={pending || !taskId} data-testid="timer-start">
              {t('timer.start')}
            </Button>
          </form>
        )}
      </Card>

      <Card>
        <h2 className="h3">{t('manual.title')}</h2>
        <form
          className="row wrap"
          style={{ gap: 12, alignItems: 'flex-end' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!taskId) return;
            const n = Number(minutes);
            const byInterval = startAt !== '' && endAt !== '';
            if (!byInterval && (!date || !Number.isInteger(n) || n < 1)) return;
            act(
              () =>
                createManualEntryAction({
                  taskId,
                  ...(byInterval
                    ? {
                        startedAt: new Date(startAt).toISOString(),
                        endedAt: new Date(endAt).toISOString(),
                      }
                    : { workDate: date, durationMinutes: n }),
                  ...(note.trim() ? { note: note.trim() } : {}),
                }),
              t('manual.added'),
            );
          }}
        >
          <Field label={t('fields.task')} required>
            <select
              value={taskId}
              onChange={(e) => setTaskId(e.target.value)}
              data-testid="manual-task"
              aria-label={t('fields.task')}
              required
            >
              {tasks.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('fields.date')}>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('fields.minutes')}>
            <Input
              type="number"
              min={1}
              max={1440}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </Field>
          <Field label={t('fields.start')} hint={t('manual.intervalHint')}>
            <Input
              type="datetime-local"
              value={startAt}
              onChange={(e) => setStartAt(e.target.value)}
            />
          </Field>
          <Field label={t('fields.end')}>
            <Input type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} />
          </Field>
          <Button type="submit" disabled={pending || !taskId} data-testid="manual-add">
            {t('manual.add')}
          </Button>
        </form>
      </Card>

      <Card>
        <h2 className="h3">{t('entries.title')}</h2>
        {entries.length === 0 ? (
          <EmptyState title={t('entries.emptyTitle')} description={t('entries.emptyText')} />
        ) : (
          <ul className="stack" aria-label={t('entries.title')} data-testid="time-entries">
            {entries.map((e) => (
              <li key={e.id} className="row wrap" style={{ gap: 12 }}>
                <span>{f.dateLong(e.workDate)}</span>
                <span>
                  {e.status === 'running'
                    ? t('entries.running')
                    : e.durationMinutes !== null
                      ? f.mins(e.durationMinutes)
                      : ''}
                </span>
                <span className="muted">{e.note ?? ''}</span>
                {e.corrected ? (
                  <span className="chip" data-testid="entry-corrected">
                    {t('entries.corrected', {
                      original: f.mins(e.original.durationMinutes ?? 0),
                    })}
                  </span>
                ) : null}
                {e.needsReview ? (
                  <span className="chip" data-testid="entry-needs-review">
                    {t('entries.needsReview')}
                  </span>
                ) : null}
                {e.status === 'voided' ? <span className="chip">{t('entries.voided')}</span> : null}
                {e.status === 'recorded' && !e.locked ? (
                  <Button
                    disabled={pending}
                    onClick={() => {
                      setEditing(editing === e.id ? null : e.id);
                      setEditMinutes(String(e.durationMinutes ?? ''));
                      setEditNote(e.note ?? '');
                      setEditReason('');
                    }}
                    data-testid="entry-edit"
                  >
                    {t('entries.edit')}
                  </Button>
                ) : null}
                <Button
                  disabled={pending}
                  data-testid="entry-history"
                  onClick={() => {
                    if (history?.id === e.id) return setHistory(null);
                    run(async () => {
                      const res = await getEntryHistoryAction(e.id);
                      if (res.ok) setHistory({ id: e.id, revisions: res.data.revisions });
                      else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
                    });
                  }}
                >
                  {t('entries.history')}
                </Button>
                {e.status === 'recorded' && !e.locked ? (
                  <Button
                    disabled={pending}
                    onClick={() =>
                      act(
                        () => voidEntryAction(e.id, e.version, t('entries.voidReason')),
                        t('entries.voidDone'),
                      )
                    }
                  >
                    {t('entries.void')}
                  </Button>
                ) : null}
                {editing === e.id ? (
                  <form
                    className="row wrap"
                    style={{ gap: 12, alignItems: 'flex-end', width: '100%' }}
                    aria-label={t('correct.title')}
                    data-testid="correct-form"
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      const n = Number(editMinutes);
                      if (!Number.isInteger(n) || !editReason.trim()) return;
                      act(
                        () =>
                          correctEntryAction(e.id, e.version, editReason.trim(), {
                            durationMinutes: n,
                            note: editNote,
                          }),
                        t('correct.done'),
                      );
                      setEditing(null);
                    }}
                  >
                    <Field label={t('fields.minutes')} required>
                      <Input
                        type="number"
                        min={1}
                        max={1440}
                        value={editMinutes}
                        onChange={(ev) => setEditMinutes(ev.target.value)}
                        required
                      />
                    </Field>
                    <Field label={t('fields.note')}>
                      <Input
                        value={editNote}
                        maxLength={1000}
                        onChange={(ev) => setEditNote(ev.target.value)}
                      />
                    </Field>
                    <Field label={t('correct.reason')} required>
                      <Input
                        value={editReason}
                        minLength={3}
                        maxLength={500}
                        onChange={(ev) => setEditReason(ev.target.value)}
                        required
                      />
                    </Field>
                    <Button type="submit" disabled={pending} data-testid="correct-save">
                      {t('correct.save')}
                    </Button>
                  </form>
                ) : null}
                {history?.id === e.id ? (
                  <ol
                    className="stack"
                    style={{ width: '100%' }}
                    aria-label={t('history.title')}
                    data-testid="entry-history-list"
                  >
                    {history.revisions.map((r) => (
                      <li key={r.revision}>
                        {t(`history.kind.${r.kind}`)}
                        {r.after.durationMinutes != null
                          ? `: ${f.mins(r.after.durationMinutes)}`
                          : ''}
                        {r.reason ? ` (${r.reason})` : ''}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
