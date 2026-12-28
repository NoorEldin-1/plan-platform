'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, cx, EmptyState, Icon, Modal } from '@plan/ui';
import type { PlanPost } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { monthGrid, monthOfDay } from '../project-views/view-logic';

const SHOWN = 3;

/** A month of the plan. On phones the grid becomes a list by day: seven columns do not fit there. */
export function PlanCalendar({
  posts,
  month,
  today,
  canWrite,
  onOpen,
  onNew,
}: {
  posts: PlanPost[];
  month: string;
  today: string;
  canWrite: boolean;
  onOpen: (post: PlanPost) => void;
  onNew: (day: string) => void;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const [day, setDay] = useState<string | null>(null);
  const grid = monthGrid(monthOfDay(`${month}-01`), useLocale() === 'ar' ? 6 : 0);
  const byDay = new Map<string, PlanPost[]>();
  for (const p of posts) byDay.set(p.plannedDate, [...(byDay.get(p.plannedDate) ?? []), p]);
  const full = (d: string) => f.date(d, { weekday: 'long', day: 'numeric', month: 'long' });
  const event = (p: PlanPost, close?: () => void) => (
    <button
      key={p.id}
      type="button"
      className={cx('cp-ev', `st-${p.status}`)}
      data-testid="plan-event"
      title={p.heading || t('noHeading')}
      onClick={() => {
        close?.();
        onOpen(p);
      }}
    >
      {p.plannedTime ? (
        <span className="num">{f.time(`${p.plannedDate}T${p.plannedTime}:00Z`)} </span>
      ) : null}
      <span dir="auto">{p.heading || t('noHeading')}</span>
      <span className="sr-only">, {t(`status.${p.status}`)}</span>
    </button>
  );

  return (
    <>
      <div
        className="cp-cal"
        role="group"
        aria-label={t('calendarLabel')}
        data-testid="plan-calendar"
      >
        {grid[0]!.map((d) => (
          <div key={d.date} className="dow" aria-hidden="true">
            {f.date(d.date, { weekday: 'short' })}
          </div>
        ))}
        {grid.flat().map((d) => {
          const list = d.inMonth ? (byDay.get(d.date) ?? []) : [];
          return (
            <div
              key={d.date}
              role="group"
              aria-label={full(d.date)}
              aria-hidden={d.inMonth ? undefined : true}
              data-date={d.date}
              className={cx('cp-d', !d.inMonth && 'out', d.date === today && 'today')}
            >
              <span className="cp-d-head">
                <span className="n">{f.num(Number(d.date.slice(8)))}</span>
                {canWrite && d.inMonth ? (
                  <button
                    type="button"
                    className="cp-add"
                    aria-label={t('newOn', { date: full(d.date) })}
                    title={t('newPost')}
                    onClick={() => onNew(d.date)}
                  >
                    <Icon name="plus" size={14} />
                  </button>
                ) : null}
              </span>
              {list.slice(0, SHOWN).map((p) => event(p))}
              {list.length > SHOWN ? (
                <button type="button" className="cp-more" onClick={() => setDay(d.date)}>
                  {t('more', { count: f.num(list.length - SHOWN) })}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="cp-agenda" data-testid="plan-agenda">
        {byDay.size === 0 ? (
          <EmptyState
            icon="calendar"
            title={t('emptyTitle')}
            action={
              canWrite ? (
                <Button
                  icon="plus"
                  onClick={() => onNew(month === today.slice(0, 7) ? today : `${month}-01`)}
                >
                  {t('newPost')}
                </Button>
              ) : null
            }
          />
        ) : (
          [...byDay].map(([d, list]) => (
            <section key={d} aria-label={full(d)}>
              <h3 className={cx('cp-agenda-day', d === today && 'today')}>{full(d)}</h3>
              {list.map((p) => event(p))}
            </section>
          ))
        )}
      </div>
      <Modal
        open={day !== null}
        onClose={() => setDay(null)}
        title={day ? full(day) : ''}
        closeLabel={t('close')}
        width="460px"
      >
        <div className="cp-daylist">
          {(day ? (byDay.get(day) ?? []) : []).map((p) => event(p, () => setDay(null)))}
        </div>
      </Modal>
    </>
  );
}
