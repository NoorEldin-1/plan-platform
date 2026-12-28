'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Button, Checkbox, Icon, Input, Popover, Segmented } from '@plan/ui';
import { PLAN_CHANNELS, PLAN_STATUSES, PLAN_TYPES } from '@plan/validation';
import { useFormat } from '../../lib/use-format';
import { Select } from '../controls';
import type { PlanPeople } from './post-drawer';
import {
  CHANNEL_INFO,
  COLUMNS,
  FIXED_COLUMNS,
  shiftMonthKey,
  SORTS,
  type Column,
  type PlanView,
} from './plan-logic';

export function PlanToolbar({
  view,
  projects,
  canWrite,
  hidden,
  onView,
  onHide,
  onNew,
  onExport,
  onSend,
}: {
  view: PlanView;
  projects: PlanPeople[];
  canWrite: boolean;
  hidden: readonly Column[];
  onView: (patch: Partial<PlanView>) => void;
  onHide: (hidden: Column[]) => void;
  onNew: () => void;
  onExport: () => void;
  /** Only when One OS is connected and this person may send. */
  onSend?: () => void;
}) {
  const t = useTranslations('contentPlan');
  const f = useFormat();
  const [q, setQ] = useState(view.q);
  const [sent, setSent] = useState(view.q);
  // The address changed by something else than typing here ("Clear filters", a link): follow it.
  if (view.q !== sent) {
    setSent(view.q);
    if (view.q !== q.trim()) setQ(view.q);
  }
  useEffect(() => {
    const next = q.trim();
    if (next === view.q) return;
    const timer = setTimeout(() => {
      setSent(next);
      onView({ q: next });
    }, 250);
    return () => clearTimeout(timer);
    // Only typing starts the wait.
  }, [q]);

  return (
    <>
      <div className="cp-tools">
        <Select
          className="cp-sel is-wide"
          aria-label={t('scope')}
          testId="plan-scope"
          value={view.scope}
          onChange={(scope) => onView({ scope })}
          options={[
            { value: 'all', label: t('allPlans') },
            { value: 'company', label: t('companyPlan') },
            ...projects.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
        {view.late ? (
          <strong>{t('allMonths')}</strong>
        ) : (
          <span className="cp-month">
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              aria-label={t('previousMonth')}
              data-testid="plan-prev"
              onClick={() => onView({ month: shiftMonthKey(view.month, -1) })}
            >
              <Icon name="chevLeft" size={16} flip />
            </Button>
            <strong aria-live="polite" data-testid="plan-month">
              {f.date(`${view.month}-01`, { month: 'long', year: 'numeric' })}
            </strong>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              aria-label={t('nextMonth')}
              data-testid="plan-next"
              onClick={() => onView({ month: shiftMonthKey(view.month, 1) })}
            >
              <Icon name="chevRight" size={16} flip />
            </Button>
          </span>
        )}
        {view.late ? null : (
          <Segmented
            aria-label={t('viewLabel')}
            value={view.view}
            onChange={(v) => onView({ view: v as PlanView['view'] })}
            items={[
              { value: 'table', label: t('table') },
              { value: 'calendar', label: t('calendar') },
            ]}
          />
        )}
        <span className="cp-acts">
          {canWrite ? (
            <Link href="/studio/plan/import" className="btn" data-testid="plan-import">
              <Icon name="upload" size={16} />
              <span>{t('import')}</span>
            </Link>
          ) : null}
          <Button icon="download" onClick={onExport} data-testid="plan-export">
            {t('export')}
          </Button>
          {onSend ? (
            <Button icon="send" onClick={onSend} data-testid="plan-send">
              {t('oneOs.button')}
            </Button>
          ) : null}
          {canWrite ? (
            <Button variant="dark" icon="plus" onClick={onNew} data-testid="plan-new">
              {t('newPost')}
            </Button>
          ) : null}
        </span>
      </div>
      <div className="cp-tools">
        <Input
          type="search"
          className="cp-search"
          dir="auto"
          maxLength={120}
          placeholder={t('search')}
          aria-label={t('search')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Select
          className="cp-sel"
          aria-label={t('columns.status')}
          testId="plan-filter-status"
          emptyOption={t('allStatuses')}
          value={view.status ?? ''}
          options={PLAN_STATUSES.map((v) => ({ value: v, label: t(`status.${v}`) }))}
          onChange={(v) => onView({ status: PLAN_STATUSES.find((s) => s === v) })}
        />
        <Select
          className="cp-sel"
          aria-label={t('columns.channels')}
          testId="plan-filter-channel"
          emptyOption={t('allPlatforms')}
          value={view.channel ?? ''}
          options={PLAN_CHANNELS.map((v) => ({ value: v, label: CHANNEL_INFO[v].name }))}
          onChange={(v) => onView({ channel: PLAN_CHANNELS.find((c) => c === v) })}
        />
        <Select
          className="cp-sel"
          aria-label={t('columns.type')}
          testId="plan-filter-type"
          emptyOption={t('allTypes')}
          value={view.type ?? ''}
          options={PLAN_TYPES.map((v) => ({ value: v, label: t(`type.${v}`) }))}
          onChange={(v) => onView({ type: PLAN_TYPES.find((x) => x === v) })}
        />
        <span className="cp-grow" />
        {view.view === 'table' ? (
          <>
            <Select
              className="cp-sel"
              aria-label={t('sortLabel')}
              testId="plan-sort"
              value={view.sort}
              options={SORTS.map((v) => ({ value: v, label: t(`sort.${v}`) }))}
              onChange={(v) => onView({ sort: SORTS.find((s) => s === v) ?? 'date' })}
            />
            <span className="cp-colmenu">
              <Popover
                label={t('columnsMenu')}
                width={230}
                trigger={
                  <Button icon="list" data-testid="plan-columns">
                    {t('columnsMenu')}
                  </Button>
                }
              >
                <div className="cp-cols">
                  {COLUMNS.map((c) => (
                    <Checkbox
                      key={c}
                      label={t(`columns.${c}`)}
                      checked={!hidden.includes(c)}
                      disabled={FIXED_COLUMNS.includes(c)}
                      onChange={(e) =>
                        onHide(e.target.checked ? hidden.filter((x) => x !== c) : [...hidden, c])
                      }
                    />
                  ))}
                </div>
              </Popover>
            </span>
          </>
        ) : null}
      </div>
    </>
  );
}
