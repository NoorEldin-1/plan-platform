'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button, Field, Icon, Menu, Textarea, useToast, type MenuEntry } from '@plan/ui';
import { bulkUpdateTasksAction } from '../../app/(shell)/tasks/actions';
import type {
  BulkTaskBody,
  BulkTasksResponse,
  TaskPriority,
  TaskStatus,
} from '../../lib/api/tasks';
import { useFormat } from '../../lib/use-format';
import { FormModal } from '../organization/form-modal';
import { BulkEditModal } from './bulk-edit-modal';
import './bulk.css';

export interface BulkTarget {
  id: string;
  version: number;
}
export interface BulkMember {
  membershipId: string;
  displayName: string;
}

/** The moves the bar offers (reference): the state machine decides for each task whether it may go there. */
const STATUSES: TaskStatus[] = ['todo', 'in_progress', 'submitted', 'completed'];
const PRIORITIES: TaskPriority[] = ['urgent', 'high', 'normal', 'low'];

/** Why a task was skipped, in words that say what to do about it. */
function whySkipped(error: { code: string; status: number }, to: TaskStatus | undefined): string {
  switch (error.code) {
    case 'STALE_VERSION':
      return 'stale';
    case 'PROJECT_ARCHIVED':
      return 'archived';
    case 'TASK_SELF_REVIEW':
      return 'ownWork';
    case 'TASK_ACCEPTANCE_INCOMPLETE':
      return 'criteria';
    case 'TASK_APPROVAL_REQUIRED':
      return 'approval';
    case 'TASK_REASON_REQUIRED':
      return 'reason';
    case 'TASK_TRANSITION_ILLEGAL':
      return to === 'submitted' ? 'startFirst' : to === 'completed' ? 'submitFirst' : 'rule';
  }
  if (error.status === 403) return 'forbidden';
  return error.status === 404 ? 'missing' : 'rule';
}

/**
 * The bar above the list and the backlog while tasks are selected (reference `.hm-bulk`): status, priority and
 * "more" (assignees, dates, labels). One request names the tasks with the version each was read at; the answer says
 * which went through, and the screen then shows how many were skipped and why.
 */
export function BulkBar({
  projectId,
  targets,
  members,
  onClear,
}: {
  projectId: string;
  targets: BulkTarget[];
  members: BulkMember[];
  onClear: () => void;
}) {
  const t = useTranslations('taskBulk');
  const ts = useTranslations('tasks.status');
  const tp = useTranslations('tasks.priority');
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [handIn, setHandIn] = useState(false);
  const [note, setNote] = useState('');

  /** Applies the changes; returns an error text for the dialog, or null when the request itself went through. */
  async function apply(changes: BulkTaskBody['changes']): Promise<string | null> {
    setBusy(true);
    const res = await bulkUpdateTasksAction(projectId, {
      items: targets.map((x) => ({ id: x.id, expectedVersion: x.version })),
      changes,
    });
    setBusy(false);
    if (!res.ok) {
      const text = res.error.status === 403 ? t('why.forbidden') : t('failed');
      toast(text, { tone: 'red', icon: 'alert' });
      return text;
    }
    report(res.data, changes.status);
    onClear();
    router.refresh();
    return null;
  }

  function report(data: BulkTasksResponse, to: TaskStatus | undefined) {
    if (data.failed === 0) {
      toast(t('updated', { count: f.num(data.succeeded) }), { tone: 'green', icon: 'check' });
      return;
    }
    const why = new Map<string, number>();
    for (const r of data.results) {
      if (r.ok || !r.error) continue;
      const key = whySkipped(r.error, to);
      why.set(key, (why.get(key) ?? 0) + 1);
    }
    const top = [...why.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'rule';
    toast(
      t('updatedSome', {
        ok: f.num(data.succeeded),
        skipped: f.num(data.failed),
        why: t(`why.${top}`),
      }),
      { tone: 'amber', icon: 'alert' },
    );
  }

  const statusItems: MenuEntry[] = STATUSES.map((s) => ({
    id: s,
    label: ts(s),
    // Handing work in needs a word about what was done, one note for all of them.
    onSelect: () => (s === 'submitted' ? setHandIn(true) : void apply({ status: s })),
  }));
  const priorityItems: MenuEntry[] = PRIORITIES.map((p) => ({
    id: p,
    label: tp(p),
    onSelect: () => void apply({ priority: p }),
  }));

  return (
    <div className="hm-bulk" role="region" aria-label={t('label')} data-testid="bulk-bar">
      <b role="status" aria-live="polite">
        {t('selected', { count: f.num(targets.length) })}
      </b>
      <div className="row wrap" style={{ gap: 6 }}>
        <Menu
          label={t('changeStatus')}
          items={statusItems}
          trigger={
            <Button size="sm" disabled={busy} data-testid="bulk-status">
              {t('changeStatus')}
              <Icon name="chevDown" size={13} />
            </Button>
          }
        />
        <Menu
          label={t('setPriority')}
          items={priorityItems}
          trigger={
            <Button size="sm" disabled={busy} data-testid="bulk-priority">
              {t('setPriority')}
              <Icon name="chevDown" size={13} />
            </Button>
          }
        />
        <Button
          size="sm"
          icon="edit"
          disabled={busy}
          onClick={() => setMore(true)}
          data-testid="bulk-more"
        >
          {t('more')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClear} data-testid="bulk-clear">
          {t('clear')}
        </Button>
      </div>
      {handIn ? (
        <FormModal
          title={t('submit.title', { count: f.num(targets.length) })}
          submitLabel={t('submit.confirm')}
          valid={note.trim().length > 0}
          onClose={() => setHandIn(false)}
          onSubmit={() => apply({ status: 'submitted', reason: note.trim() })}
        >
          <Field label={t('submit.note')} hint={t('submit.hint')} required>
            <Textarea
              rows={3}
              maxLength={2000}
              value={note}
              data-testid="bulk-note"
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
        </FormModal>
      ) : null}
      {more ? (
        <BulkEditModal
          count={targets.length}
          members={members}
          onClose={() => setMore(false)}
          onApply={apply}
        />
      ) : null}
    </div>
  );
}
