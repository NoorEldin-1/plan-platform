'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, useTransition } from 'react';
import { Button, Checkbox, Field, Icon, Input, useConfirm, useToast } from '@plan/ui';
import {
  createSavedViewAction,
  deleteSavedViewAction,
} from '../../app/(shell)/projects/[id]/views-actions';
import type { SavedView, ViewFilters, ViewKind } from '../../lib/api/saved-views';
import { TASK_PRIORITIES, TASK_STATUSES } from '@plan/validation';
import { FormModal } from '../organization/form-modal';
import { activeCount, sameFilters, toQuery } from './view-logic';

export interface MemberOption {
  membershipId: string;
  displayName: string;
}

/**
 * Filters (assignee / status / priority / label / due range / search) and saved views for the three task views.
 * The URL is the state: every change replaces the query string, so a filtered view can be bookmarked, shared and
 * survives a reload; the server page then renders exactly what the URL says.
 */
export function ViewToolbar({
  projectId,
  kind,
  filters,
  extra,
  labels,
  members,
  savedViews: serverViews,
  canShare,
  shown,
  total,
}: {
  projectId: string;
  kind: ViewKind;
  filters: ViewFilters;
  /** Other query keys of the current view (`group`, `month`) kept when the filters change. */
  extra: Record<string, string | undefined>;
  labels: string[];
  members: MemberOption[];
  savedViews: SavedView[];
  canShare: boolean;
  shown: number;
  total: number;
}) {
  const t = useTranslations('projectViews');
  const ts = useTranslations('tasks.status');
  const tp = useTranslations('tasks.priority');
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [q, setQ] = useState(filters.q ?? '');
  const [saving, setSaving] = useState(false);
  // Saving or deleting a view changes only this list: update it here instead of re-rendering the whole task page
  // (board and list load every task of the project) with router.refresh(). A server render still wins on navigation.
  const [savedViews, setSavedViews] = useState(serverViews);
  useEffect(() => setSavedViews(serverViews), [serverViews]);
  const searchRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The URL is the source of truth: follow it unless the person is typing in the search box right now.
  useEffect(() => {
    if (document.activeElement !== searchRef.current) setQ(filters.q ?? '');
  }, [filters.q]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const errorText = (code: string) =>
    t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');

  function go(next: ViewFilters) {
    const query = toQuery(next, extra);
    start(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  }
  const set = (key: keyof ViewFilters, value: string) => {
    const next: Record<string, string> = { ...filters };
    if (value) next[key] = value;
    else delete next[key];
    go(next as ViewFilters);
  };
  function onSearch(value: string) {
    setQ(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => set('q', value.trim()), 300);
  }

  const n = activeCount(filters);
  const base = `/projects/${encodeURIComponent(projectId)}`;
  const canSave = n > 0;

  async function removeView(v: SavedView) {
    const ok = await confirm({
      title: t('saved.deleteTitle'),
      text: t('saved.deleteText', { name: v.name }),
      confirmLabel: t('saved.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await deleteSavedViewAction(v.id, v.version);
    if (res.ok) {
      toast(t('saved.deleted', { name: v.name }), { tone: 'green', icon: 'check' });
      setSavedViews((cur) => cur.filter((x) => x.id !== v.id));
    } else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
  }

  return (
    <div className="pj-toolbar" data-testid="view-toolbar" aria-busy={pending || undefined}>
      <div className="pj-filters" role="search" aria-label={t('filters.group')}>
        <label className="pj-search">
          <Icon name="search" size={15} />
          <input
            ref={searchRef}
            className="pj-q"
            type="search"
            value={q}
            placeholder={t('filters.searchPlaceholder')}
            aria-label={t('filters.search')}
            data-testid="filter-q"
            onChange={(e) => onSearch(e.target.value)}
          />
        </label>
        <select
          className="select pj-select"
          aria-label={t('filters.assignee')}
          data-testid="filter-assignee"
          value={filters.assignee ?? ''}
          onChange={(e) => set('assignee', e.target.value)}
        >
          <option value="">{t('filters.assignee')}</option>
          <option value="me">{t('filters.me')}</option>
          <option value="none">{t('unassigned')}</option>
          {members.map((m) => (
            <option key={m.membershipId} value={m.membershipId}>
              {m.displayName}
            </option>
          ))}
        </select>
        <select
          className="select pj-select"
          aria-label={t('filters.status')}
          data-testid="filter-status"
          value={filters.status ?? ''}
          onChange={(e) => set('status', e.target.value)}
        >
          <option value="">{t('filters.status')}</option>
          {TASK_STATUSES.map((s) => (
            <option key={s} value={s}>
              {ts(s)}
            </option>
          ))}
        </select>
        <select
          className="select pj-select"
          aria-label={t('filters.priority')}
          data-testid="filter-priority"
          value={filters.priority ?? ''}
          onChange={(e) => set('priority', e.target.value)}
        >
          <option value="">{t('filters.priority')}</option>
          {TASK_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {tp(p)}
            </option>
          ))}
        </select>
        <select
          className="select pj-select"
          aria-label={t('filters.label')}
          data-testid="filter-label"
          value={filters.label ?? ''}
          onChange={(e) => set('label', e.target.value)}
        >
          <option value="">{t('filters.label')}</option>
          {[...new Set([...labels, ...(filters.label ? [filters.label] : [])])].map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <span className="pj-date-f">
          <span className="muted" aria-hidden="true">
            {t('filters.due')}
          </span>
          <input
            type="date"
            className="input pj-mini"
            value={filters.from ?? ''}
            aria-label={t('filters.dueFrom')}
            data-testid="filter-from"
            onChange={(e) => set('from', e.target.value)}
          />
          <span className="muted" aria-hidden="true">
            –
          </span>
          <input
            type="date"
            className="input pj-mini"
            value={filters.to ?? ''}
            aria-label={t('filters.dueTo')}
            data-testid="filter-to"
            onChange={(e) => set('to', e.target.value)}
          />
        </span>
        <button
          type="button"
          className="chip"
          aria-pressed={filters.overdue === '1'}
          data-testid="filter-overdue"
          onClick={() => set('overdue', filters.overdue === '1' ? '' : '1')}
        >
          <Icon name="alert" size={13} />
          {t('filters.overdueOnly')}
        </button>
        {n > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            icon="x"
            data-testid="filter-clear"
            onClick={() => go({})}
          >
            {t('filters.clear', { count: n })}
          </Button>
        ) : null}
        <span className="muted pv-count" role="status" data-testid="filter-count">
          {t('filters.showing', { shown, total })}
        </span>
      </div>

      <div
        className="pj-views2"
        role="group"
        aria-label={t('saved.title')}
        data-testid="saved-views"
      >
        <span className="muted pj-sub">{t('saved.title')}</span>
        {savedViews.length === 0 ? <span className="muted pj-sub">{t('saved.none')}</span> : null}
        {savedViews.map((v) => {
          const active = v.kind === kind && sameFilters(v.filters, filters);
          const query = toQuery(v.filters, v.kind === 'list' ? { group: extra.group } : {});
          return (
            <span key={v.id} className="pj-vchip" data-testid="saved-view">
              <Link
                href={`${base}/${v.kind}${query ? `?${query}` : ''}`}
                className="chip"
                aria-current={active ? 'true' : undefined}
                aria-pressed={undefined}
                data-active={active || undefined}
              >
                {v.shared ? <Icon name="users" size={13} /> : null}
                {v.name}
                {v.shared && !v.mine ? (
                  <span className="muted pv-by"> · {v.owner.displayName}</span>
                ) : null}
              </Link>
              {v.canEdit ? (
                <button
                  type="button"
                  className="pj-vx"
                  aria-label={t('saved.deleteLabel', { name: v.name })}
                  data-testid="saved-view-delete"
                  onClick={() => void removeView(v)}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : null}
            </span>
          );
        })}
        <Button
          size="sm"
          icon="plus"
          disabled={!canSave}
          title={canSave ? undefined : t('saved.needFilters')}
          data-testid="save-view"
          onClick={() => setSaving(true)}
        >
          {t('saved.save')}
        </Button>
      </div>

      {saving ? (
        <SaveViewDialog
          projectId={projectId}
          kind={kind}
          filters={filters}
          canShare={canShare}
          errorText={errorText}
          onClose={() => setSaving(false)}
          onSaved={(view) => {
            toast(t('saved.created', { name: view.name }), { tone: 'green', icon: 'check' });
            setSavedViews((cur) => [...cur.filter((x) => x.id !== view.id), view]);
          }}
        />
      ) : null}
    </div>
  );
}

function SaveViewDialog({
  projectId,
  kind,
  filters,
  canShare,
  errorText,
  onClose,
  onSaved,
}: {
  projectId: string;
  kind: ViewKind;
  filters: ViewFilters;
  canShare: boolean;
  errorText: (code: string) => string;
  onClose: () => void;
  onSaved: (view: SavedView) => void;
}) {
  const t = useTranslations('projectViews');
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  return (
    <FormModal
      title={t('saved.dialogTitle')}
      submitLabel={t('saved.create')}
      valid={name.trim().length > 0}
      onClose={onClose}
      onSubmit={async () => {
        const res = await createSavedViewAction(projectId, {
          name: name.trim(),
          kind,
          filters,
          shared: canShare && shared,
        });
        if (!res.ok) return errorText(res.error.code);
        onSaved(res.data);
        return null;
      }}
    >
      <div className="stack">
        <Field label={t('saved.nameLabel')} required>
          <Input
            value={name}
            maxLength={80}
            data-testid="saved-view-name"
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {canShare ? (
          <Checkbox
            label={t('saved.shareLabel')}
            checked={shared}
            data-testid="saved-view-shared"
            onChange={(e) => setShared(e.target.checked)}
          />
        ) : null}
        <p className="muted pj-sub">{t('saved.dialogHint', { kind: t(`kinds.${kind}`) })}</p>
      </div>
    </FormModal>
  );
}
