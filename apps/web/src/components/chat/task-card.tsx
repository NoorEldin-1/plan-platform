'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';
import { Avatar, Badge, Icon, cx, type IconName } from '@plan/ui';
import type { ChatMessageDto, ChatTaskCardDto } from '@plan/validation';
import { colorFor } from '../../lib/auth/session-mapper';
import { taskIdsIn } from '../../lib/chat/rows';
import type { TaskStatus } from '../../lib/api/tasks';
import { useFormat } from '../../lib/use-format';
import { STATUS_TONE } from '../tasks/labels';
import { useStore, useTaskCard, type useChatTime } from './use-chat';

/** The tasks of a message: made from it, or linked in its text. Each reader sees only the ones they may read. */
export function TaskCards({ message: m }: { message: ChatMessageDto }) {
  const linked = useMemo(
    () =>
      (typeof window === 'undefined' ? [] : taskIdsIn(m, window.location.host)).filter(
        (id) => !m.taskIds.includes(id),
      ),
    [m],
  );
  if (!m.taskIds.length && !linked.length) return null;
  return (
    <div className="ch-tasks" suppressHydrationWarning>
      {m.taskIds.map((id) => (
        <TaskCard key={id} id={id} made />
      ))}
      {linked.map((id) => (
        <TaskCard key={id} id={id} />
      ))}
    </div>
  );
}

/** `made`: from this message, so its place is kept while it loads, and it says so when the reader may not see it. */
function TaskCard({ id, made = false }: { id: string; made?: boolean }) {
  const t = useTranslations('chat');
  const store = useStore();
  const card = useTaskCard(store, id);
  useEffect(() => store.watchTask(id), [store, id]);
  if (card) return <Card card={card} />;
  if (!made) return null;
  return card === undefined ? (
    <span className="ch-task skeleton" aria-hidden="true" />
  ) : (
    <span className="ch-task is-hidden">
      <Icon name="lock" size={15} />
      {t('task.hidden')}
    </span>
  );
}

function Card({ card: c }: { card: ChatTaskCardDto }) {
  const t = useTranslations('chat');
  const ts = useTranslations('tasks.status');
  const f = useFormat();
  const done = c.status === 'completed' || c.status === 'cancelled';
  return (
    <Link href={`/tasks/${c.id}`} className="ch-task" data-testid="chat-task-card">
      <span className="ch-task-text">
        <small>
          <bdi>{c.code}</bdi>
          {c.dueDate ? (
            <span className={cx(c.overdue && 'is-late')}>
              {c.overdue
                ? t('task.late', { date: f.date(c.dueDate) })
                : t('task.due', { date: f.date(c.dueDate) })}
            </span>
          ) : null}
        </small>
        <bdi className={cx(done && 'is-done')}>{c.title}</bdi>
      </span>
      {c.assignees.length ? (
        <span className="ch-stack">
          {c.assignees.slice(0, 3).map((p) => (
            <Avatar
              key={p.userId}
              size="sm"
              className="ch-av-s"
              name={p.displayName}
              color={colorFor(p.userId)}
            />
          ))}
        </span>
      ) : null}
      <Badge tone={STATUS_TONE[c.status as TaskStatus] ?? 'gray'}>
        {ts(c.status as TaskStatus)}
      </Badge>
    </Link>
  );
}

const ICONS: Record<NonNullable<ChatMessageDto['update']>['type'], IconName> = {
  task_completed: 'checkSquare',
  milestone_achieved: 'flag',
  project_status: 'folder',
};

/** One quiet line about the project instead of a message with a picture and a name. */
export function UpdateLine({
  message: m,
  time,
}: {
  message: ChatMessageDto;
  time: ReturnType<typeof useChatTime>;
}) {
  const t = useTranslations('chat.update');
  const tp = useTranslations('projects.status');
  const ar = useLocale() === 'ar';
  const u = m.update!;
  const name = () => <bdi className="ch-update-who">{m.author.displayName}</bdi>;
  return (
    <p className="ch-update">
      <Icon name={ICONS[u.type]} size={16} />
      <span>
        {u.type === 'task_completed'
          ? t.rich('task', {
              name,
              task: () => (
                <Link href={`/tasks/${u.taskId}`}>
                  <bdi>{`${u.code} ${u.title}`}</bdi>
                </Link>
              ),
            })
          : u.type === 'milestone_achieved'
            ? t.rich('milestone', {
                name,
                milestone: () => (
                  <bdi className="ch-update-who">{ar && u.nameAr ? u.nameAr : u.name}</bdi>
                ),
              })
            : t.rich('status', {
                name,
                status: tp.has(u.status as never) ? tp(u.status as never) : u.status,
              })}
      </span>
      <time dateTime={m.createdAt} title={time.full(m.createdAt) || undefined}>
        {time.time(m.createdAt)}
      </time>
    </p>
  );
}
