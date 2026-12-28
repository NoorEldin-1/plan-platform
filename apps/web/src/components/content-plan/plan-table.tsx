'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Avatar, cx, Icon } from '@plan/ui';
import type { PlanPost, PlanPostPatch } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { InlineText, Platforms, Stars, StatusNote, StatusPill } from './bits';
import type { Column } from './plan-logic';
import { useProjectName } from './use-plan';

export interface PostListProps {
  posts: PlanPost[];
  canWrite: boolean;
  onOpen: (post: PlanPost) => void;
  onPatch: (post: PlanPost, patch: PlanPostPatch) => Promise<boolean>;
}

/** The plan as a table in its own scroll area: the date column and the header stay in sight. */
export function PlanTable({
  posts,
  columns,
  canWrite,
  onOpen,
  onPatch,
}: PostListProps & { columns: readonly Column[] }) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const projectName = useProjectName();
  const num = (n: number) => (n > 0 ? f.num(n) : <span className="muted">{t('none')}</span>);
  const text = (value: string, empty: string) =>
    value ? (
      <div className="cp-clamp" dir="auto">
        {value}
      </div>
    ) : (
      <span className="muted">{empty}</span>
    );

  const cell: Record<Column, (p: PlanPost) => ReactNode> = {
    date: (p) => (
      <span className="cp-day">
        {f.date(p.plannedDate, { day: 'numeric', month: 'long' })}
        <small>{f.date(p.plannedDate, { weekday: 'long' })}</small>
      </span>
    ),
    time: (p) =>
      p.plannedTime ? (
        <span className="num">{f.time(`${p.plannedDate}T${p.plannedTime}:00Z`)}</span>
      ) : (
        <span className="muted">{t('none')}</span>
      ),
    channels: (p) =>
      p.channels.length ? (
        <Platforms channels={p.channels} />
      ) : (
        <span className="muted">{t('noPlatforms')}</span>
      ),
    type: (p) => t(`type.${p.type}`),
    heading: (p) =>
      canWrite ? (
        <InlineText
          value={p.heading}
          label={t('columns.heading')}
          placeholder={t('noHeading')}
          maxLength={300}
          onSave={(heading) => onPatch(p, { heading })}
        />
      ) : (
        text(p.heading, t('noHeading'))
      ),
    caption: (p) => {
      const own = p.channels.filter((c) => c.caption !== null);
      return (
        <>
          {text(p.caption, t('notWritten'))}
          {own.length ? (
            <span className="cp-sub">{t('ownTexts', { count: own.length })}</span>
          ) : null}
        </>
      );
    },
    target: (p) => (
      <>
        <bdi>{p.projectId ? (projectName(p) ?? t('hiddenProject')) : t('companyPlan')}</bdi>
        {p.product ? (
          <span className="cp-sub">
            <bdi>{p.product}</bdi>
          </span>
        ) : null}
      </>
    ),
    hashtags: (p) => text(p.hashtags, t('none')),
    imageBrief: (p) => text(p.imageBrief, t('notWritten')),
    designUrl: (p) =>
      p.designUrl ? (
        <a
          className="cp-link"
          href={p.designUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={p.designUrl}
        >
          <Icon name="link" size={14} />
          {t('openDesign')}
        </a>
      ) : (
        <span className="muted">{t('none')}</span>
      ),
    status: (p) => (
      <>
        <StatusPill
          status={p.status}
          label={t('columns.status')}
          onChange={canWrite ? (status) => void onPatch(p, { status }) : undefined}
        />
        <StatusNote channels={p.channels} late={p.late} />
      </>
    ),
    notes: (p) =>
      canWrite ? (
        <InlineText
          value={p.notes}
          label={t('columns.notes')}
          placeholder={t('addNote')}
          maxLength={4000}
          multiline
          onSave={(notes) => onPatch(p, { notes })}
        />
      ) : (
        text(p.notes, t('none'))
      ),
    owner: (p) =>
      p.owner ? (
        <span className="cp-who">
          <Avatar name={p.owner.displayName} size="sm" decorative />
          <bdi>{p.owner.displayName}</bdi>
        </span>
      ) : (
        <span className="muted">{t('none')}</span>
      ),
    rating: (p) =>
      p.status === 'published' || p.status === 'failed' || p.rating ? (
        <Stars
          value={p.rating}
          label={t('columns.rating')}
          onChange={canWrite ? (rating) => void onPatch(p, { rating }) : undefined}
        />
      ) : (
        <span className="muted">{t('afterPublishing')}</span>
      ),
    views: (p) => num(p.views),
    engagement: (p) => num(p.engagement),
  };

  return (
    <div
      className="cp-sheet cp-plan"
      tabIndex={0}
      role="region"
      aria-label={t('tableLabel')}
      data-testid="plan-table"
    >
      <table className="cp-t">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className={cx(`c-${c}`, c === 'date' && 'pin')}>
                {t(`columns.${c}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {posts.map((p) => (
            <tr
              key={p.id}
              className={cx(p.late && 'late')}
              data-testid="plan-row"
              data-id={p.id}
              onClick={(e) => {
                // Controls act for themselves; selecting text to copy it is not a click on the row either.
                if ((e.target as Element).closest('a,button,textarea,[role="menu"]')) return;
                if (!e.currentTarget.contains(e.target as Node)) return;
                if (window.getSelection()?.toString()) return;
                onOpen(p);
              }}
            >
              {columns.map((c) => (
                <td key={c} className={cx(`c-${c}`, c === 'date' && 'pin')}>
                  {c === 'date' ? (
                    <button type="button" className="cp-open" onClick={() => onOpen(p)}>
                      {cell.date(p)}
                      <span className="sr-only">
                        {' '}
                        {t('openPost', { heading: p.heading || t('noHeading') })}
                      </span>
                    </button>
                  ) : (
                    cell[c](p)
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The same posts as cards: on a phone a table of sixteen columns cannot be read. */
export function PlanCards({ posts, onOpen }: Pick<PostListProps, 'posts' | 'onOpen'>) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  return (
    <ul className="cp-cards" data-testid="plan-cards">
      {posts.map((p) => (
        <li key={p.id}>
          <button
            type="button"
            className={cx('cp-card', p.late && 'late')}
            onClick={() => onOpen(p)}
          >
            <span className="row between">
              <span className="muted">
                {f.date(p.plannedDate, { weekday: 'long', day: 'numeric', month: 'long' })}
                {p.plannedTime
                  ? `${t('comma')} ${f.time(`${p.plannedDate}T${p.plannedTime}:00Z`)}`
                  : ''}
              </span>
              <StatusPill status={p.status} label={t('columns.status')} />
            </span>
            <strong dir="auto">{p.heading || t('noHeading')}</strong>
            <Platforms channels={p.channels} />
            <StatusNote channels={p.channels} late={p.late} />
          </button>
        </li>
      ))}
    </ul>
  );
}
